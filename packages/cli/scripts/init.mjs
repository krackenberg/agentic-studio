#!/usr/bin/env node
// Bootstrap a factory consumer in the current Git worktree.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, readdirSync, statSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { languagePresets, supportedPresets } from "./lib/config.mjs";
import { executablePaths, scaffold, recordFor, managedBlock, mergeSettings } from "./scaffold.mjs";

const supportedLevels = [3, 4, 5, 6, 7];
const manifestPath = ".factory/manifest.json";
const stage = ".factory-init.tmp";
const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

function report(status, level, code, entries) {
  console.log(JSON.stringify({ status, level, entries }));
  process.exitCode = code;
}
function problem(path, reason, level = null, code = 2) {
  report("error", level, code, [{ path, action: "error", reason }]);
}

// Refuse an occupied destination or a non-directory ancestor (including a symlink).
function collision(path) {
  const parent = dirname(path);
  if (parent !== ".") {
    const blocked = directoryConflict(parent);
    if (blocked) return blocked;
  }
  return stat(path) ? path : null;
}
function directoryConflict(path) {
  if (path === ".") return null;
  const ancestor = directoryConflict(dirname(path));
  if (ancestor) return ancestor;
  const info = stat(path);
  return info && !info.isDirectory() ? path : null;
}

function existingInstall(pkg, requestedLevel, adopt, requestedPreset) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { /* reported below */ }
  if (manifest?.schemaVersion !== 1 || !supportedLevels.includes(manifest.level) || !supportedPresets.includes(manifest.preset) ||
      typeof manifest.factoryVersion !== "string") {
    return problem(manifestPath, "Expected a version 1 installation manifest for Levels 3 through 7.");
  }
  const level = manifest.level;
  if (requestedPreset && requestedPreset !== manifest.preset) {
    return problem("--preset", `Installation already uses the ${manifest.preset} preset.`, level);
  }
  if (requestedLevel < level) {
    return problem("--level", `Already installed at Level ${level}. A lower level cannot be selected.`, level);
  }
  const originLevel = manifest.promotionFrom ?? level;
  if (!supportedLevels.includes(originLevel) || originLevel > level) return problem(manifestPath, "Invalid promotion source level.", level);
  const promoting = requestedLevel > level || manifest.promotionFrom !== undefined;
  // Promotion uses the installed release's inventory and dependency versions, even when invoked by a newer npx.
  const packageRoot = join("node_modules", pkg.name);
  const installedSource = path => readFileSync(join(packageRoot, path), "utf8");
  let installedPkg = pkg;
  if (promoting) {
    if (!stat(join(packageRoot, "package.json"))?.isFile()) return problem(packageRoot, "Restore the installed package before promotion.", level, 1);
    installedPkg = JSON.parse(installedSource("package.json"));
    if (installedPkg.version !== manifest.factoryVersion) return problem(manifestPath, "Installed package and manifest versions differ.", level);
  }
  const inventory = scaffold(installedPkg, originLevel, promoting ? installedSource : source, manifest.preset);
  const paths = [...inventory.keys(), "package-lock.json"];
  const skipped = manifest.skippedPaths ?? [];
  if (!Array.isArray(skipped) || !paths.every(path => skipped.includes(path) || typeof manifest.files?.[path]?.baseline?.hash === "string")) {
    return problem(manifestPath, "Missing installed file baseline.", level);
  }
  if (!promoting && (adopt || manifest.adopted)) {
    if (pkg.version !== manifest.factoryVersion) {
      if (!stat(join(packageRoot, "package.json"))?.isFile()) return problem(manifestPath, "Restore the recorded factory version before repeating adoption.", level);
      const recorded = JSON.parse(installedSource("package.json"));
      if (recorded.version !== manifest.factoryVersion) return problem(manifestPath, "Installed package and manifest versions differ.", level);
      const files = scaffold(recorded, level, installedSource, manifest.preset);
      return adoptProject(files, recorded, level, manifest.preset, manifest);
    }
    return adoptProject(inventory, pkg, level, manifest.preset, manifest);
  }
  if (promoting) {
    const targetLevel = requestedLevel ?? level;
    const target = scaffold(installedPkg, targetLevel, installedSource, manifest.preset);
    return promote(manifest, inventory, target, targetLevel, pkg.name);
  }
  const missing = paths.filter(path => directoryConflict(dirname(path)) || !stat(path)?.isFile());
  if (!stat("node_modules")?.isDirectory()) missing.push("node_modules");
  const entries = missing.map(path => ({ path, action: "conflict", reason: "Installed path is missing or has the wrong type." }));
  if (entries.length) return report("incomplete", level, 1, entries);
  reportLevel(level, entries, pkg.name, skipped.length > 0);
}

// Changing the repository's hooks path would displace active hooks in another directory.
function hookConflict() {
  const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
  const prefix = git("rev-parse", "--show-prefix");
  if (prefix.status !== 0 || prefix.stdout.trim()) return "Initialize the gate at the Git worktree root.";
  const configured = git("config", "--get", "core.hooksPath");
  if (configured.status === 0) {
    return resolve(configured.stdout.trim()) === resolve(".githooks") ? null : "Git already uses a different hooks directory.";
  }
  if (configured.status !== 1) throw new Error("Could not read Git hook configuration.");
  const result = git("rev-parse", "--git-path", "hooks");
  if (result.status !== 0) throw new Error("Could not locate Git hooks.");
  const dir = result.stdout.trim();
  if (!stat(dir)) return null;
  for (const file of readdirSync(dir)) {
    if (file.endsWith(".sample")) continue;
    const info = statSync(join(dir, file), { throwIfNoEntry: false });
    if (info?.isFile() && (info.mode & 0o111)) return `Existing executable hook: ${file}`;
  }
  return null;
}

function ensureDirectory(dir, created) {
  if (dir === ".") return;
  ensureDirectory(dirname(dir), created);
  if (stat(dir)?.isDirectory()) return;
  mkdirSync(dir);
  created.push(dir);
}

// A preserved project file can satisfy a new requirement. Let the installed checker decide.
function reportLevel(level, entries, packageName, verify) {
  if (verify) {
    const bin = join("node_modules", packageName, "bin/factory.mjs");
    const check = spawnSync(process.execPath, [bin, "check", "--level", String(level)], { encoding: "utf8" });
    if (check.status !== 0) {
      const reason = check.stdout.split("\n").filter(line => line.includes("FAIL")).join("\n") || check.stderr || "Level check failed.";
      return report("incomplete", level, 1, [...entries, { path: "--level", action: "conflict", reason }]);
    }
  }
  report("ok", level, 0, entries);
}

function promote(manifest, previous, target, level, packageName) {
  const from = manifest.promotionFrom ?? manifest.level;
  const entries = [];
  const writes = [];
  const skipped = new Set(manifest.skippedPaths ?? []);
  const pending = [];
  const conflict = (path, reason, candidate) => {
    entries.push({ path, reason, action: "conflict" });
    if (candidate !== undefined) pending.push({ path, candidate });
  };
  const stageWrite = (path, bytes, old, owned) => {
    writes.push({ path, bytes, old });
    const record = recordFor(path, bytes, manifest.factoryVersion);
    if (owned) record.owned = owned;
    next.files[path] = record;
    skipped.delete(path);
    entries.push({ path, action: old === undefined ? "installed" : "updated", reason: `Required for Level ${level}.` });
  };
  const next = structuredClone(manifest);
  next.level = level;

  mkdirSync(stage);
  const published = [];
  const directories = [];
  try {
    const originalManifest = readFileSync(manifestPath, "utf8");
    if (JSON.stringify(JSON.parse(originalManifest)) !== JSON.stringify(manifest)) {
      return problem(manifestPath, "Installation changed during promotion. Retry init.", level, 1);
    }
    const lock = "package-lock.json";
    const lockOk = stat(lock)?.isFile() && hash(readFileSync(lock)) === manifest.files[lock]?.baseline.hash;
    if (!lockOk) conflict(lock, "The package lock must match its installed baseline before updating package.json.");

    for (const [path, targetBytes] of target) {
      const record = manifest.files[path];
      const before = previous.get(path);
      const blocked = directoryConflict(dirname(path));
      if (blocked) { conflict(path, `Destination parent ${blocked} is not a directory.`); continue; }
      const info = stat(path);
      if (info && !info.isFile()) { conflict(path, "Destination is not a regular file."); continue; }
      if (!info) {
        if (record) conflict(path, "Previously installed file is missing.");
        else stageWrite(path, targetBytes);
        continue;
      }
      // The codify log is historical; only its initial addition belongs to promotion.
      if (before !== undefined && (path === "docs/codify-log.md" || Buffer.from(targetBytes).equals(Buffer.from(before)))) continue;
      const live = readFileSync(path);
      if (record && hash(live) === record.baseline.hash && path !== ".claude/settings.json" && path !== "AGENTS.md") {
        stageWrite(path, targetBytes, live);
      } else if (path === "AGENTS.md") {
        const local = live.toString();
        const block = managedBlock(local);
        const newBlock = managedBlock(targetBytes);
        if (!block) { conflict(path, "Factory block markers are missing or ambiguous."); continue; }
        const merged = local.slice(0, block.index) + newBlock[0] + local.slice(block.index + block[0].length);
        if (hash(block[2]) === record?.owned?.["factory:begin"] || block[0] === newBlock[0]) stageWrite(path, merged, live);
        else conflict(path, "The factory instructions were edited locally.", merged);
      } else if (path === ".claude/settings.json") {
        const merged = mergeSettings(live.toString(), targetBytes, record);
        if (merged.conflict) conflict(path, merged.conflict, merged.candidate);
        else stageWrite(path, merged.bytes, live, merged.owned);
      } else if (record) {
        if (live.equals(Buffer.from(targetBytes))) stageWrite(path, targetBytes, live);
        else conflict(path, "The required file was edited locally.", targetBytes);
      } else {
        skipped.add(path);
        entries.push({ path, action: "skipped", reason: "Existing project file retains its ownership." });
      }
    }
    const enableHook = from < 6 && level >= 6;
    if (enableHook) {
      const reason = hookConflict();
      if (reason) conflict("core.hooksPath", reason);
      if (skipped.has("package.json")) conflict("package.json", "Hook setup requires the factory setup script.");
      if (skipped.has(".githooks/pre-commit")) conflict(".githooks/pre-commit", "Preserve the existing project hook; resolve before activation.");
    }

    const incomplete = entries.some(e => e.action === "conflict");
    if (incomplete) {
      const unresolved = entries.filter(e => e.action === "conflict");
      const deferred = structuredClone(manifest);
      deferred.level = level;
      deferred.promotionFrom = from;
      for (const { path, candidate } of pending) {
        const sidecar = path + ".factory-new";
        const info = stat(sidecar);
        if (!info) writeFileSync(sidecar, candidate, { flag: "wx" });
        if (!info && deferred.files[path]) deferred.files[path].pending = { version: manifest.factoryVersion, hash: hash(candidate) };
        if (info && (!info.isFile() || !readFileSync(sidecar).equals(Buffer.from(candidate)))) {
          unresolved.push({ path: sidecar, action: "conflict", reason: "Existing candidate differs and was preserved." });
        }
      }
      writeFileSync(join(stage, "manifest"), json(deferred));
      renameSync(join(stage, "manifest"), manifestPath);
      return report("incomplete", level, 1, unresolved);
    }

    // Only scripts change in package.json. Dependencies, node_modules and the npm lockfile carry forward.
    delete next.promotionFrom;
    if (skipped.size) next.skippedPaths = [...skipped];
    else delete next.skippedPaths;
    writes.push({ path: manifestPath, bytes: json(next), old: Buffer.from(originalManifest) });
    publishWrites(writes, published, directories);
    for (const { path } of writes) {
      const digest = manifest.files[path]?.pending?.hash;
      if (!digest) continue;
      const sidecar = path + ".factory-new";
      if (!stat(sidecar)) continue;
      if (stat(sidecar).isFile() && hash(readFileSync(sidecar)) === digest) {
        const backup = join(stage, "candidate-" + published.length);
        renameSync(sidecar, backup);
        published.push({ path: sidecar, backup });
      } else {
        entries.push({ path: sidecar, action: "skipped", reason: "Preserved locally changed candidate." });
      }
    }
    if (enableHook) activateHook();
    reportLevel(level, entries, packageName, skipped.size > 0);
  } catch (error) {
    undoWrites(published, directories);
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function publishWrites(writes, published, directories) {
  for (const [i, write] of writes.entries()) {
    const tmp = join(stage, String(i));
    const { path, old, bytes } = write;
    ensureDirectory(dirname(path), directories);
    writeFileSync(tmp, bytes);
    if (old !== undefined) {
      if (!stat(path)?.isFile() || !readFileSync(path).equals(old)) throw new Error(`Concurrent change to ${path}; retry init.`);
      chmodSync(tmp, stat(path).mode & 0o777);
      linkSync(path, tmp + ".old");
      renameSync(tmp, path);
    } else {
      if (executablePaths.has(path)) chmodSync(tmp, 0o755);
      linkSync(tmp, path);
    }
    published.push({ path, backup: old === undefined ? null : tmp + ".old" });
  }
}

function undoWrites(published, directories) {
  for (const { path, backup } of published.reverse()) {
    if (backup) renameSync(backup, path);
    else rmSync(path);
  }
  for (const dir of directories.reverse()) {
    try { rmdirSync(dir); } catch (e) { if (e.code !== "ENOTEMPTY") throw e; }
  }
}

function activateHook() {
  const setup = spawnSync("npm", ["run", "-s", "setup"], { stdio: ["ignore", 2, 2] });
  if (setup.status !== 0) throw new Error(setup.error?.message ?? "Could not activate the generated pre-commit hook.");
}

function installDependencies() {
  if (stat(".npmrc")) symlinkSync(resolve(".npmrc"), join(stage, ".npmrc"));
  return spawnSync("npm", ["install", "--include=dev", "--package-lock=true", "--workspaces=false", "--no-audit", "--no-fund"],
    { cwd: stage, stdio: ["ignore", 2, 2] });
}

function install(files, pkg, level, preset) {
  const paths = [...files.keys(), "package-lock.json"];
  const destinations = [...paths, "node_modules", manifestPath];
  const conflicts = [...new Set(destinations.map(collision).filter(Boolean))];
  if (conflicts.length) {
    return report("incomplete", level, 1, conflicts.map(path => ({ path, action: "conflict", reason: "Destination already exists." })));
  }

  if (level >= 6) {
    const reason = hookConflict();
    if (reason) return report("incomplete", level, 1, [{ path: "core.hooksPath", action: "conflict", reason }]);
  }

  // npm runs in an isolated directory on the same filesystem. A failed install leaves the consumer available for retry.
  mkdirSync(stage);
  const installed = [];
  const directories = [];

  try {
    for (const [path, bytes] of files) {
      mkdirSync(join(stage, dirname(path)), { recursive: true });
      writeFileSync(join(stage, path), bytes);
      if (executablePaths.has(path)) chmodSync(join(stage, path), 0o755);
    }
    const npm = installDependencies();
    if (npm.status !== 0) return problem("npm", npm.error?.message ?? "Dependency installation failed.", level, 1);

    const records = {};
    for (const path of paths) {
      records[path] = recordFor(path, readFileSync(join(stage, path)), pkg.version);
    }
    writeFileSync(join(stage, manifestPath), json({ schemaVersion: 1, factoryVersion: pkg.version, level,
      preset, files: records }));

    for (const path of destinations) {
      ensureDirectory(dirname(path), directories);
      if (path === "node_modules") {
        if (stat(path)) throw new Error("node_modules appeared during installation.");
        renameSync(join(stage, path), path);
      } else {
        linkSync(join(stage, path), path); // exclusive publication; preserve any file created during npm install
      }
      installed.push(path);
    }
    if (level >= 6) activateHook();
  } catch (error) {
    for (const path of installed.reverse()) rmSync(path, { recursive: path === "node_modules", force: true });
    for (const dir of directories.reverse()) {
      try { rmdirSync(dir); } catch (e) { if (e.code !== "ENOTEMPTY") throw e; }
    }
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  report("ok", level, 0, [...paths, manifestPath].map(path => ({ path, action: "installed", reason: "Created by factory init." })));
}

function adoptInstructions(live, target, record) {
  const block = managedBlock(live);
  if (block) {
    if (block[2] === managedBlock(target)[2]) return { bytes: live };
    return { conflict: "The existing factory block differs from the selected level." };
  }
  if (record || live.includes("<!-- factory:begin -->") || live.includes("<!-- factory:end -->")) {
    return { conflict: "Factory block markers are missing or ambiguous." };
  }
  const separator = !live || live.endsWith("\n\n") ? "" : live.endsWith("\n") ? "\n" : "\n\n";
  return { bytes: live + separator + managedBlock(target)[0] + "\n" };
}

function checkProjectRequirements(files, add) {
  if (stat("package.json")?.isFile()) {
    let project;
    try { project = JSON.parse(readFileSync("package.json")); } catch { /* reported as missing requirements */ }
    const expected = JSON.parse(files.get("package.json"));
    const missing = Object.keys(expected.scripts).filter(name => !project?.scripts?.[name]);
    const deps = Object.keys(expected.devDependencies).filter(name => !project?.devDependencies?.[name] && !project?.dependencies?.[name]);
    if (missing.length || deps.length) add("package.json", "conflict", `Missing scripts [${missing.join(", ")}] or dependencies [${deps.join(", ")}].`);
  }
  if (stat(".gitignore")?.isFile()) {
    for (const dir of files.get(".gitignore").trim().split("\n")) {
      const ignored = spawnSync("git", ["check-ignore", "--no-index", "-q", dir.replace(/^\//, "") + "factory-check"]);
      if (ignored.status !== 0) add(".gitignore", "conflict", `Missing ignore rule for ${dir}.`);
    }
  }
}

function adoptProject(files, pkg, level, preset, previous) {
  if (directoryConflict(".factory") || (!previous && stat(manifestPath))) {
    return report("incomplete", level, 1, [{ path: manifestPath, action: "conflict", reason: "Manifest destination is occupied." }]);
  }
  const manifest = previous ? structuredClone(previous) : { schemaVersion: 1, factoryVersion: pkg.version, level, preset, files: {} };
  manifest.adopted = true;
  const entries = [];
  const writes = [];
  const add = (path, action, reason, detail) => entries.push({ path, action, reason, ...detail });
  const stageFile = (path, bytes, old, owned) => {
    if (!old || !old.equals(Buffer.from(bytes))) {
      writes.push({ path, bytes, old });
      add(path, old ? "updated" : "installed", "Installed factory content.");
    } else if (manifest.files[path] && (!owned || JSON.stringify(owned) === JSON.stringify(manifest.files[path].owned))) {
      return;
    }
    const record = recordFor(path, bytes, pkg.version);
    if (owned) record.owned = owned;
    manifest.files[path] = record;
  };

  mkdirSync(stage);
  const published = [];
  const directories = [];
  let installedModules = false;
  try {
    const oldManifest = previous && readFileSync(manifestPath);
    if (previous && JSON.stringify(JSON.parse(oldManifest)) !== JSON.stringify(previous)) throw new Error("Manifest changed. Retry adoption.");
    for (const [path, target] of files) {
      const record = manifest.files[path];
      if (directoryConflict(dirname(path)) || (stat(path) && !stat(path).isFile())) {
        add(path, "conflict", "Destination or parent has the wrong file type.");
        continue;
      }
      if (!stat(path)) {
        if (record) add(path, "conflict", "Previously installed file is missing.");
        else stageFile(path, target);
        continue;
      }
      if (path === "AGENTS.md" || path === ".claude/settings.json") {
        const old = readFileSync(path);
        const merged = path === "AGENTS.md" ? adoptInstructions(old.toString(), target, record) : mergeSettings(old.toString(), target, record);
        const { conflict, key, existing, required } = merged;
        if (conflict) add(path, "conflict", conflict, { key, existing, required });
        else stageFile(path, merged.bytes, old, merged.owned);
      } else if (!record) {
        add(path, "skipped", "Preserved project-owned file.");
      }
    }

    const lock = "package-lock.json";
    const pkgBytes = files.get("package.json");
    if (!stat(lock) && !stat("node_modules") && !manifest.files[lock] &&
        manifest.files["package.json"] && (!stat("package.json") || (stat("package.json").isFile() && readFileSync("package.json", "utf8") === pkgBytes))) {
      writeFileSync(join(stage, "package.json"), pkgBytes);
      const npm = installDependencies();
      if (npm.status !== 0) return problem("npm", npm.error?.message ?? "Dependency installation failed.", level, 1);
      stageFile(lock, readFileSync(join(stage, lock)));
    } else {
      if (!stat(lock)?.isFile()) add(lock, "conflict", "A compatible project lockfile is required.");
      else if (!manifest.files[lock]) add(lock, "skipped", "Preserved project-owned lockfile.");
      if (!stat(join("node_modules", pkg.name, "bin/factory.mjs"))?.isFile()) add("node_modules", "conflict", "Install the project dependencies and retry.");
    }
    checkProjectRequirements(files, add);

    let activate = false;
    if (level >= 6) {
      const reason = hookConflict();
      const hook = ".githooks/pre-commit";
      const active = spawnSync("git", ["config", "--get", "core.hooksPath"], { encoding: "utf8" });
      const alreadyActive = active.status === 0 && resolve(active.stdout.trim()) === resolve(".githooks");
      if (reason) add("core.hooksPath", "conflict", reason);
      else if (stat(hook) && (!stat(hook).isFile() || !(stat(hook).mode & 0o111) || !readFileSync(hook, "utf8").includes("gate.mjs"))) {
        add(hook, "conflict", "The project hook must be executable and run the gate.");
      } else if (!alreadyActive) {
        if (manifest.files[hook]) activate = true;
        else add("core.hooksPath", "conflict", "Activate the existing project hook before retrying.");
      }
    }
    manifest.skippedPaths = [...files.keys(), lock].filter(path => !manifest.files[path]);
    if (!manifest.skippedPaths.length) delete manifest.skippedPaths;
    if (!oldManifest || !oldManifest.equals(Buffer.from(json(manifest)))) writes.push({ path: manifestPath, bytes: json(manifest), old: oldManifest });
    publishWrites(writes, published, directories);
    if (stat(join(stage, "node_modules"))) {
      if (stat("node_modules")) throw new Error("node_modules appeared during adoption.");
      renameSync(join(stage, "node_modules"), "node_modules");
      installedModules = true;
    }
    if (activate && !entries.some(e => e.action === "conflict")) {
      const result = spawnSync("git", ["config", "--local", "core.hooksPath", ".githooks"]);
      if (result.status !== 0) throw new Error("Could not activate the generated hook.");
    }
  } catch (error) {
    if (installedModules) renameSync("node_modules", join(stage, "node_modules"));
    undoWrites(published, directories);
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  if (entries.some(e => e.action === "conflict")) return report("incomplete", level, 1, entries);
  reportLevel(level, entries, pkg.name, true);
}

function main(args) {
  let requestedLevel;
  let requestedPreset;
  let adopt = false;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === "--adopt") { adopt = true; continue; }
    if (option !== "--preset" && option !== "--level") return problem(option, "Unknown init option.");
    if (option === "--preset") {
      const value = args[i + 1];
      const choices = ["ts", "python", ...languagePresets];
      if (!choices.includes(value)) return problem(option, `Expected one of ${choices.join(", ")}.`);
      requestedPreset = value === "ts" ? "typescript" : value;
    }
    if (option === "--level") {
      if (!supportedLevels.some(level => String(level) === args[i + 1])) return problem(option, "Fresh init supports Levels 3 through 7.");
      requestedLevel = Number(args[i + 1]);
    }
    i++;
  }
  const git = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { encoding: "utf8" });
  if (git.status !== 0 || git.stdout.trim() !== "true") return problem("git", "Run init in a Git worktree.");
  const pkg = JSON.parse(source("package.json"));
  if (!directoryConflict(".factory") && stat(manifestPath)?.isFile()) return existingInstall(pkg, requestedLevel, adopt, requestedPreset);
  const level = requestedLevel ?? 3;
  const preset = requestedPreset ?? "typescript";
  try {
    const files = scaffold(pkg, level, source, preset);
    if (adopt) adoptProject(files, pkg, level, preset);
    else install(files, pkg, level, preset);
  } catch (error) {
    problem(error.path ?? "init", error.message, level, 1);
  }
}

try { main(process.argv.slice(2)); } catch (error) {
  problem(error.path ?? "init", error.message, null, 1);
}
