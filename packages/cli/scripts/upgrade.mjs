// Apply a published release to an installed consumer in the current directory.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { supportedPresets } from "./lib/config.mjs";
import { managedBlock, mergeSettings, recordFor, retireShared } from "./scaffold.mjs";

import { claimStage, finishStage, hash, journalPath, packageWrites, read, recordUpgrade, replay, safeParent, stage, stat } from "./upgrade-recovery.mjs";

import { currentAttempt, rememberResult, upgradePr } from "./upgrade-pr.mjs";

const settingsPath = ".claude/settings.json";
const manifestPath = ".factory/manifest.json";
const npmStage = join(stage, "npm");
const factory = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const installed = join("node_modules", factory.name);
const pair = ["package.json", "package-lock.json"];
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const json = value => JSON.stringify(value, null, 2) + "\n";
const entry = (path, action, reason) => ({ path, action, reason });

function report(status, level, entries, code) {
  return { status, level, entries, code };
}

// Only canonical consumer paths may become write or removal destinations.
function projectPath(path) {
  if (typeof path !== "string" || /[\\:\x00]/.test(path)) return false;
  const parts = path.toLowerCase().split("/");
  if (parts.some(part => ["", ".", "..", ".git", "node_modules"].includes(part))) return false;
  return parts[0] !== ".factory" || (parts.length > 1 && !["manifest.json", "upgrade.tmp"].includes(parts[1]));
}

async function releaseInventory(root, release, { level, preset }) {
  const renderer = pathToFileURL(resolve(root, "scripts/scaffold.mjs"));
  const { scaffold } = await import(renderer.href);
  const inventory = scaffold(release, level, undefined, preset);
  if (!(inventory instanceof Map) || !inventory.has("package.json") || ![...inventory.keys()].every(projectPath)) {
    throw new Error("Invalid target scaffold inventory.");
  }
  if (JSON.parse(inventory.get("factory.config.json"))?.preset !== preset) {
    throw new Error(`Release ${release.version} did not produce the installed ${preset} preset.`);
  }
  return inventory;
}

function loadManifest(bytes) {
  const m = JSON.parse(bytes);
  const stamp = s => stable.test(s?.version) && /^[a-f0-9]{64}$/.test(s?.hash);
  if (m?.schemaVersion !== 1 || ![3, 4, 5, 6, 7].includes(m.level) || !supportedPresets.includes(m.preset) ||
      !stable.test(m.factoryVersion) || !m.files || typeof m.files !== "object" || Array.isArray(m.files) ||
      !Object.keys(m.files).every(projectPath) || !Object.values(m.files).every(r => stamp(r?.baseline) && (r.pending === undefined || stamp(r.pending))) ||
      (m.skippedPaths !== undefined && !Array.isArray(m.skippedPaths))) throw new Error("Invalid version 1 installation manifest.");
  return m;
}

function npm(args, cwd = ".") {
  const result = spawnSync("npm", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    const code = result.stderr?.match(/\b(?:E401|E403|E404|EAI_AGAIN|ECONNREFUSED|ENOTFOUND|ETIMEDOUT)\b/i)?.[0];
    throw new Error(`npm registry request failed (${code ?? result.error?.code ?? result.status}).`);
  }
  return result.stdout;
}

function latest(current) {
  const versions = JSON.parse(npm(["view", factory.name, "versions", "--json", "--prefer-online"]));
  return [current, ...[versions].flat().filter(v => stable.test(v))].sort((a, b) => {
    const right = b.split(".").map(BigInt);
    for (const [i, n] of a.split(".").map(BigInt).entries()) {
      if (n !== right[i]) return n > right[i] ? 1 : -1;
    }
    return 0;
  }).at(-1);
}

// Stage the exact dependency with npm using the consumer's existing lock and registry configuration.
function prepare(target, pairBytes) {
  // No consumer writes take place before the journal exists. Restart interrupted npm preparation.
  rmSync(npmStage, { recursive: true, force: true });
  mkdirSync(npmStage);
  for (const [i, path] of pair.entries()) writeFileSync(join(npmStage, path), pairBytes[i]);
  if (stat(".npmrc")) symlinkSync(resolve(".npmrc"), join(npmStage, ".npmrc"));
  npm(["install", "--save-dev", "--save-exact", "--include=dev", "--ignore-scripts", "--workspaces=false",
    "--no-audit", "--no-fund", factory.name + "@" + target], npmStage);
  const release = JSON.parse(readFileSync(join(npmStage, installed, "package.json")));
  const lock = JSON.parse(readFileSync(join(npmStage, "package-lock.json")));
  if (release.name !== factory.name || release.version !== target || lock.packages?.[installed]?.version !== target) {
    throw new Error("Staged factory package and lockfile differ from the requested release.");
  }
  return release;
}

function sharedUpdate(path, live, proposed, record) {
  const text = live.toString();
  if (path === settingsPath) return mergeSettings(text, proposed, record);
  const block = managedBlock(text);
  if (!block) return { conflict: "Managed Markdown block is missing or ambiguous." };
  const replacement = managedBlock(proposed);
  const bytes = text.slice(0, block.index) + replacement[0] + text.slice(block.index + block[0].length);
  return hash(block[2]) === record.owned?.["factory:begin"] || block[0] === replacement[0]
    ? { bytes } : { conflict: "Managed instructions were edited locally.", candidate: bytes };
}

function needsReconciliation(path, manifest) {
  const record = manifest.files[path];
  if (path === settingsPath && record?.baseline.version !== manifest.factoryVersion) return true;
  return record ? Boolean(record.pending) : !manifest.skippedPaths?.includes(path);
}

function planFile(path, proposed, manifest, target, writes, entries) {
  const record = manifest.files[path];
  const add = (action, reason) => entries.push(entry(path, action, reason));
  const skipped = manifest.skippedPaths?.includes(path);
  const adoptedSettings = skipped && path === settingsPath;
  if (skipped && !adoptedSettings) return add("skipped", "Preserved project ownership.");
  if (!record && (!safeParent(path) || (stat(path) && !(adoptedSettings && stat(path).isFile())))) {
    return add("conflict", "A project file occupies the release path.");
  }
  const live = read(path);
  const liveHash = live && hash(live);
  const sidecar = path + ".factory-new";
  if (record?.pending && liveHash === record.pending.hash) {
    const existing = read(sidecar);
    if (existing && hash(existing) === record.pending.hash) writes.push({ path: sidecar, old: existing, bytes: null });
    else if (existing) entries.push(entry(sidecar, "skipped", "Preserved edited candidate."));
    const accepted = recordFor(path, live, record.pending.version);
    if (record.owned && path === settingsPath) accepted.owned = { ...record.owned, ...record.pendingOwned };
    Object.assign(record, accepted);
    delete record.pending;
    delete record.pendingOwned;
    add("updated", "Accepted the pending candidate.");
  }

  let canInstall = !record || liveHash === record.baseline.hash;
  let owned;
  if (live && (adoptedSettings || (record && (path === "AGENTS.md" || path === settingsPath)))) {
    const merged = sharedUpdate(path, live, proposed, record);
    if (merged.conflict && merged.candidate === undefined) {
      const { conflict, ...details } = merged;
      entries.push({ ...entry(path, "conflict", conflict), ...details });
      return;
    }
    proposed = merged.candidate ?? merged.bytes;
    canInstall = !merged.conflict && !record?.pending;
    owned = merged.owned;
  }
  const bytes = Buffer.from(proposed);
  const digest = hash(bytes);
  if (canInstall && !record?.pending) {
    if (liveHash !== digest) {
      writes.push({ path, old: live, bytes });
      add(live ? "updated" : "installed", "Installed release content.");
    }
    // Unchanged project-owned surroundings do not advance the installed whole-file baseline.
    if (liveHash === digest && record?.owned && liveHash !== record.baseline.hash) return;
    manifest.files[path] = recordFor(path, bytes, target);
    if (owned) manifest.files[path].owned = owned;
    if (adoptedSettings) {
      manifest.skippedPaths = manifest.skippedPaths.filter(skippedPath => skippedPath !== path);
      if (!manifest.skippedPaths.length) delete manifest.skippedPaths;
    }
    return;
  }

  const existing = read(sidecar);
  if (existing && (!record.pending || hash(existing) !== record.pending.hash || record.pending.hash !== digest)) {
    return add("conflict", `Preserved the existing candidate at ${sidecar}.`);
  }
  if (!existing) writes.push({ path: sidecar, old: null, bytes });
  record.pending = { version: target, hash: digest };
  if (owned) record.pendingOwned = owned;
  add("pending", `Preserved the live file and its baseline; review ${sidecar}.`);
}

function planRetirements(manifest, inventory, writes, entries) {
  for (const [path, record] of Object.entries(manifest.files)) {
    if (inventory.has(path) || pair.includes(path)) continue;
    const regular = safeParent(path) && stat(path)?.isFile();
    const live = regular ? read(path) : null;
    let action = "retired";
    let reason = "Preserved the current project path and relinquished factory ownership.";
    if (live && (record.owned || path === "AGENTS.md" || path === settingsPath)) {
      const remainder = retireShared(path, live.toString(), record.owned ?? {});
      if (remainder !== null) writes.push({ path, old: live, bytes: Buffer.from(remainder) });
    } else if (live && hash(live) === record.baseline.hash && !manifest.skippedPaths?.includes(path)) {
      writes.push({ path, old: live, bytes: null });
      action = "removed";
      reason = "Removed the unchanged factory-owned file.";
    }
    delete manifest.files[path];
    entries.push(entry(path, action, reason));
  }
}

function finishRecordedUpgrade() {
  const record = JSON.parse(read(journalPath));
  if (!stable.test(record.target) || ![3, 4, 5, 6, 7].includes(record.level)) throw new Error("Invalid recovery target.");
  const allowed = path => typeof path === "string" && (path === manifestPath || projectPath(path) ||
    (path.startsWith(installed + "/") && projectPath(path.slice(installed.length + 1))));
  const conflict = replay(record, allowed, manifestPath);
  if (conflict) return report("incomplete", record.level, [conflict], 1);
  const incomplete = record.entries.some(e => ["pending", "conflict"].includes(e.action));
  return { ...report(incomplete ? "incomplete" : "ok", record.level, record.entries, incomplete ? 1 : 0), replayed: true };
}

async function upgrade() {
  const args = process.argv.slice(2);
  const pr = args.length === 1 && args[0] === "--pr";
  if (args.length && !pr) return report("error", null, [entry(args.at(-1), "error", "Expected upgrade or upgrade --pr.")], 2);
  let original, manifest;
  try {
    original = read(manifestPath);
    manifest = loadManifest(original);
  } catch (error) {
    return report("error", null, [entry(manifestPath, "error", error.message)], 2);
  }
  const apply = target => applyUpgrade(original, manifest, target);
  if (pr) return upgradePr(manifest, latest, apply);
  const attempt = currentAttempt();
  const result = await apply(attempt?.target);
  if (attempt) rememberResult(attempt, result);
  return result;
}

async function applyUpgrade(original, manifest, target) {
  claimStage();
  let result;
  try {
    if (stat(journalPath)) {
      result = finishRecordedUpgrade();
    } else {
      if (!read(manifestPath).equals(original)) throw new Error("Installation changed during upgrade. Retry.");
      result = await planUpgrade(original, manifest, target ?? latest(manifest.factoryVersion));
    }
    return result;
  } finally {
    if (result?.replayed || !stat(journalPath)) finishStage();
  }
}

async function planUpgrade(original, manifest, target) {
  const { level, factoryVersion } = manifest;
  const advancing = target !== factoryVersion;
  let inventory;
  if (!advancing) {
    inventory = await releaseInventory(installed, JSON.parse(readFileSync(join(installed, "package.json"))), manifest);
    if (![...inventory.keys()].some(path => needsReconciliation(path, manifest))) return report("ok", level, [], 0);
  }
  const pairBytes = pair.map(read);
  const conflicts = pair.filter((path, i) => !pairBytes[i] || hash(pairBytes[i]) !== manifest.files[path]?.baseline.hash);
  if (conflicts.length) return report("incomplete", level, conflicts.map(path => entry(path, "conflict", "Package and lockfile must both match their installed baselines.")), 1);
  if (!safeParent(installed) || !stat(installed)?.isDirectory()) throw new Error("Expected a local installation of the factory package.");

  if (advancing) inventory = await releaseInventory(join(npmStage, installed), prepare(target, pairBytes), manifest);
  const writes = [];
  const entries = [];
  for (const [path, bytes] of inventory) {
    if (pair.includes(path) || (path === "docs/codify-log.md" && manifest.files[path])) continue;
    if (advancing || needsReconciliation(path, manifest)) planFile(path, bytes, manifest, target, writes, entries);
  }
  if (advancing) {
    writes.unshift(...packageWrites(join(npmStage, installed), installed));
    planRetirements(manifest, inventory, writes, entries);
    for (const [i, path] of pair.entries()) {
      const bytes = readFileSync(join(npmStage, path));
      writes.push({ path, old: pairBytes[i], bytes });
      manifest.files[path] = recordFor(path, bytes, target);
      entries.push(entry(path, "updated", "Advanced the factory dependency and its lockfile."));
    }
    manifest.factoryVersion = target;
  }
  const updated = Buffer.from(json(manifest));
  if (!updated.equals(original)) writes.push({ path: manifestPath, old: original, bytes: updated });
  recordUpgrade(target, level, entries, writes, original);
  return finishRecordedUpgrade();
}

let outcome;
try { outcome = await upgrade(); } catch (error) {
  outcome = report(error.status ?? "error", error.level ?? null, [entry(error.path ?? "upgrade", error.status === "incomplete" ? "conflict" : "error", error.message)], 1);
}
const { status, level, entries, code } = outcome;
console.log(JSON.stringify({ status, level, entries }));
process.exitCode = code;
