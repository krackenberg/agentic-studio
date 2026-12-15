import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_FILE, parseProjectConfig, policyFromConfigText } from "./config.mjs";
import { git, matchesCheckoutBytes } from "./git.mjs";
import { addDefinedRequirements, parseProtectedEntries, protectedEntries } from "./task.mjs";

export class Usage extends Error {}

export function authorityGit(repo, args, path, options) {
  const result = git(["--no-replace-objects", ...args], { ...options, cwd: repo, encoding: "buffer" });
  if (!result.ok) throw new Usage(`${path}: cannot verify committed authority (${result.stderr.toString().trim() || "git failed"})`);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
  } catch {
    throw new Usage(`${path}: invalid UTF-8 in committed authority`);
  }
}

export function treeEntry(repo, commit, path, options) {
  const line = authorityGit(repo, ["--literal-pathspecs", "ls-tree", "-z", commit, "--", path], path, options);
  if (!line) return null;
  const [mode, type, oid] = line.split("\t", 1)[0].split(" ");
  if (type !== "blob" || !["100644", "100755"].includes(mode)) throw new Usage(`${path}: expected a regular file at ${commit}`);
  return { mode, oid };
}

export function blobText(repo, entry, path) {
  return entry ? authorityGit(repo, ["cat-file", "blob", entry.oid], path) : null;
}

export function readAuthorityInputs(repo, base, path) {
  const committed = treeEntry(repo, base, path);
  const index = authorityGit(repo, ["ls-files", "--stage", "-z", "--", path], path);
  const [mode, oid, stage] = index.split("\t", 1)[0].split(" ");
  if (index && (stage !== "0" || !["100644", "100755"].includes(mode))) throw new Usage(`${path}: invalid index entry`);
  let working = null;
  let workingMode = null;
  try {
    const file = join(repo, path);
    const stat = lstatSync(file);
    if (!stat.isFile()) throw new Error("expected a regular file");
    working = readFileSync(file);
    workingMode = stat.mode & 0o100 ? "100755" : "100644";
  } catch (e) {
    if (e.code !== "ENOENT") throw new Usage(`${path}: ${e.message}`);
  }
  const text = blobText(repo, committed, path);
  const indexDirty = (oid ?? null) !== (committed?.oid ?? null) || (mode || null) !== (committed?.mode ?? null);
  let workDirty = workingMode !== (committed?.mode ?? null);
  if (!workDirty && working !== null) {
    try {
      workDirty = !matchesCheckoutBytes(repo, path, Buffer.from(text), working);
    } catch (e) {
      throw new Usage(`${path}: cannot verify checkout bytes (${e.message})`);
    }
  }
  const staged = indexDirty ? blobText(repo, oid ? { oid } : null, path) : text;
  return { text, indexDirty, workDirty, working, staged };
}

export function requireClean(inputs, path) {
  if (inputs.indexDirty || inputs.workDirty) throw new Usage(`${path}: staged or unstaged change to committed authority`);
  return inputs.text;
}

export function verifyLegacyHistory(repo, base) {
  const key = "factory.config.json: policy";
  // A shallow first-parent boundary looks like a root to log, but its commit still names its parent.
  if (authorityGit(repo, ["rev-parse", "--is-shallow-repository"], key).trim() === "true") {
    const root = authorityGit(repo, ["rev-list", "--first-parent", base], key).trim().split("\n").at(-1);
    const headers = authorityGit(repo, ["cat-file", "commit", root], key).split("\n\n", 1)[0];
    if (/^parent /m.test(headers)) throw new Usage(`${key}: incomplete first-parent history`);
  }
  const changes = authorityGit(repo, ["log", "--first-parent", "--format=%H", base, "--", CONFIG_FILE], key);
  for (const commit of changes.trim().split("\n").filter(Boolean)) {
    const text = blobText(repo, treeEntry(repo, commit, CONFIG_FILE), key);
    if (policyFromConfigText(text)) throw new Usage(`${key}: previously committed policy was removed`);
  }
}

export function runAuthority(repo, base) {
  const inputs = readAuthorityInputs(repo, base, CONFIG_FILE);
  const { policy } = parseProjectConfig(inputs.text);
  if (!policy) {
    if ((inputs.indexDirty && parseProjectConfig(inputs.staged).policy) ||
        (inputs.workDirty && parseProjectConfig(inputs.working?.toString("utf8") ?? null).policy)) {
      throw new Usage("factory.config.json: policy must be committed before dispatch");
    }
    verifyLegacyHistory(repo, base);
    return { protectedList: protectedEntries(repo) };
  }
  requireClean(inputs, CONFIG_FILE);
  const dispatcherText = requireClean(readAuthorityInputs(repo, base, "dispatch.config.json"), "dispatch.config.json");
  const settings = ".claude/settings.json";
  const text = requireClean(readAuthorityInputs(repo, base, settings), settings);
  try {
    return { policy, dispatcherText, protectedList: parseProtectedEntries(text) };
  } catch (e) {
    throw new Usage(`${settings}: ${e.message}`);
  }
}

export function taskNames(paths) {
  return paths.split("\0").filter(path => /^tasks\/[^/]+\.md$/.test(path)).map(path => path.slice(6, -3));
}

export function committedDefinitions(repo, base) {
  const ids = new Set();
  const files = authorityGit(repo, ["ls-tree", "-r", "-z", "--name-only", base, "--", "specs/"], "specs");
  for (const path of files.split("\0").filter(path => path.endsWith("/REQUIREMENTS.md"))) {
    addDefinedRequirements(ids, blobText(repo, treeEntry(repo, base, path), path));
  }
  return ids;
}
