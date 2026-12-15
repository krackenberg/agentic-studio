// Git helpers: the dispatcher's own calls, change detection and the integrity checks of REQ-BG-012.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { authorityEnv } from "./env.mjs";

import { dispatcherHelpers, fileDigest } from "./helper-path.mjs";

const gitContext = new AsyncLocalStorage();
export function withGitTools(tools, action) { return gitContext.run(tools, action); }

export function git(args, { cwd, input, encoding = "utf8", env = authorityEnv({ operatorConfig: args[0] === "config" || args[0] === "remote" }), executable } = {}) {
  // fsmonitor and hook paths come from repo config a worker could have changed; never run helpers from it.
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null"];
  if (!executable) {
    const helpers = gitContext.getStore() ?? dispatcherHelpers();
    executable = helpers.trustedGit;
    env = { ...env, PATH: helpers.transportPath };
    delete env.GIT_EXEC_PATH;
  }
  const r = spawnSync(executable, [...safe, ...args], { cwd, input, env, encoding, maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
}

export const commonDir = (cwd) => resolve(cwd, git(["rev-parse", "--git-common-dir"], { cwd }).stdout.trim());
export const gitDir = (cwd) => resolve(cwd, git(["rev-parse", "--git-dir"], { cwd }).stdout.trim());
export const tipOf = (cwd) => git(["rev-parse", "HEAD"], { cwd }).stdout.trim();
export const statusOf = (cwd) => git(["status", "--porcelain", "--untracked-files=all"], { cwd }).stdout;

/** Tip, status and the content of every file the status lists: detects a step that rewrites a file that was already changed. */
export function treeState(cwd) {
  const status = statusOf(cwd);
  const h = createHash("sha256");
  // -z gives unquoted paths, so files with spaces or non-ASCII names are hashed by content like any other.
  const parts = git(["status", "--porcelain", "-z", "--untracked-files=all"], { cwd }).stdout.split("\0").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i];
    const path = line.slice(3);
    if (line[0] === "R" || line[0] === "C") i++; // the original path of a rename follows
    h.update(`${line}\0`);
    try {
      h.update(lstatSync(join(cwd, path)).isFile() ? readFileSync(join(cwd, path)) : "non-file");
    } catch {
      h.update("gone");
    }
    h.update("\0");
  }
  return `${tipOf(cwd)}\n${status}\n${h.digest("hex")}`;
}
export const branchExists = (cwd, name) => git(["show-ref", "--verify", "-q", `refs/heads/${name}`], { cwd }).ok;

const digest = (buf) => createHash("sha256").update(buf).digest("hex");
export const MAX_SNAPSHOT_FILE = 4 * 1024 * 1024;

/** Records one path: regular files by content (kept so a change can be undone), everything else by type only. */
function record(out, file, key) {
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    out[key] = { hash: "absent", file };
    return;
  }
  if (st.isSymbolicLink()) {
    const link = readlinkSync(file);
    out[key] = { hash: "link:" + link, file, link };
  } else if (st.isDirectory()) out[key] = { hash: "directory", file, directory: true };
  else if (st.isFile() && st.size <= MAX_SNAPSHOT_FILE) {
    const content = readFileSync(file);
    out[key] = { hash: st.mode + ":" + st.nlink + ":" + digest(content), links: st.nlink, content, mode: st.mode & 0o777, file };
  } else out[key] = { file, hash: `other:${st.isFile() ? "large" : "special"}` };
}

function addTree(out, dir, prefix) {
  record(out, dir, prefix);
  if (!out[prefix].directory) return;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    const key = `${prefix}/${e.name}`;
    if (e.isDirectory()) addTree(out, p, key);
    else record(out, p, key);
  }
}

/** Hash of every ref except the dispatcher's own agent/* branches (parallel tasks create those at any time). */
function refsHash(cwd) {
  const refs = git(["for-each-ref", "--format=%(refname) %(objectname)"], { cwd })
    .stdout.split("\n")
    .filter((l) => l && !l.startsWith("refs/heads/agent/"))
    .join("\n");
  return { hash: digest(refs) };
}

/** The shared git state a step must not change: config, hooks, info, alternates, refs (agent/* excluded; packed or loose)  and config.worktree. */
export function sharedSnapshot(common, worktreeGitDir, repoCwd) {
  const out = Object.create(null);
  record(out, join(common, "config"), "config");
  record(out, join(common, "shallow"), "shallow");
  record(out, join(worktreeGitDir, "config.worktree"), "config.worktree");
  record(out, join(common, "objects", "info", "alternates"), "objects/info/alternates");
  addTree(out, join(common, "hooks"), "hooks");
  addTree(out, join(common, "info"), "info");
  if (repoCwd) out.refs = refsHash(repoCwd);
  return out;
}

export function diffSnapshots(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => (a[k]?.hash ?? "absent") !== (b[k]?.hash ?? "absent")).sort();
}

/** Puts back the files named in keys that were changed, added or removed; refs cannot be restored and are only reported. */
export function restoreShared(before, after, keys) {
  // Remove extra descendants first. Restore original parents before their
  // children. Never descend through a replacement directory link.
  const extra = keys.filter(k => !before[k] || before[k].hash === "absent").reverse();
  const original = keys.filter(k => before[k] && before[k].hash !== "absent");
  for (const k of [...extra, ...original]) {
    const was = before[k];
    const file = was?.file ?? after[k]?.file;
    if (!file) continue;
    try {
      const parent = dirname(file);
      if (realpathSync(parent) !== parent) continue;
      const current = lstatSync(file, { throwIfNoEntry: false });
      if (!was || was.hash === "absent") {
        if (current?.isDirectory()) rmdirSync(file);
        else if (current) unlinkSync(file);
      } else if (was.directory) {
        if (current && !current.isDirectory()) unlinkSync(file);
        mkdirSync(file, { recursive: true });
      } else if (was.content !== undefined || was.link !== undefined) {
        const temporary = join(parent, ".factory-restore-" + randomUUID());
        if (was.link !== undefined) symlinkSync(was.link, temporary);
        else {
          const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
          try { writeFileSync(fd, was.content); fchmodSync(fd, was.mode); }
          finally { closeSync(fd); }
        }
        try {
          if (current?.isDirectory()) rmdirSync(file);
          renameSync(temporary, file);
        } finally { rmSync(temporary, { force: true }); }
      }
    } catch {
      // Best effort for shared Git state. Each affected task fails independently.
    }
  }
}

/** Include index object IDs, worktree bytes and modes even when porcelain
 * status letters do not change. Use NUL framing for arbitrary pathnames. */
export function mainState(repo) {
  const head = policyGit(repo, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  const hash = createHash("sha256").update(policyGit(repo, ["ls-files", "--stage", "-v", "-z"]));
  const rows = nulFields(policyGit(repo, ["status", "--porcelain=v2", "--branch", "--no-renames", "-z", "--untracked-files=all", "--ignore-submodules=none"]));
  for (const row of rows) {
    if (row.startsWith("# ")) {
      if (row.startsWith("# branch.head ")) hash.update(row + "\0");
      continue;
    }
    if (row === "? .harness/dispatch.lock" || row === "? .harness/runs.jsonl") continue;
    const path = row.startsWith("? ") ? row.slice(2) : /^1 (?:[^ ]+ ){7}([\s\S]+)$/.exec(row)?.[1];
    if (!path) throw Error("cannot verify main checkout status entry");
    const file = join(repo, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    hash.update(row + "\0" + (stat?.mode ?? "absent") + "\0");
    if (stat?.isFile()) hash.update(fileDigest(file));
    else if (stat?.isSymbolicLink()) hash.update(readlinkSync(file, { encoding: "buffer" }));
    else if (stat?.isDirectory() && existsSync(join(file, ".git"))) hash.update(JSON.stringify(mainState(file)));
    else if (stat) throw Error("cannot verify dirty main checkout path " + path);
    hash.update("\0");
  }
  return { head, status: hash.digest("hex") };
}

function parseRaw(out) {
  const parts = nulFields(out);
  const res = [];
  for (let i = 0; i < parts.length; ) {
    const header = parts[i++];
    const m = /^:([0-7]{6}) ([0-7]{6}) [0-9a-f]{40} [0-9a-f]{40} ([ACDMRTUXB])\d*$/.exec(header);
    if (!m) throw Error("malformed Git diff header");
    const status = m[3];
    const first = parts[i++];
    if (!first) throw Error("missing Git diff path");
    if (status === "R" || status === "C") {
      const second = parts[i++];
      if (!second) throw Error("missing Git destination path");
      res.push({ status, mode: m[2], paths: status === "R" ? [first, second] : [second], path: second });
    } else res.push({ status, mode: m[2], paths: [first], path: first });
  }
  return res;
}

export function ignoredSetupPaths(wt) {
  return new Set(nulFields(policyGit(wt, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z", "--"])));
}

export function worktreeStatus(wt) {
  return nulFields(policyGit(wt, ["status", "--porcelain=v1", "--no-renames", "--untracked-files=all", "-z"]));
}

// Compare every reachable new commit, including the individual parents of merges.
// A merge that introduces an unrelated root must also account for that root's tree.
export function committedEntries(wt, base, tip) {
  const entries = [];
  const commits = policyGit(wt, ["rev-list", "--parents", base + ".." + tip]).trim();
  for (const line of commits ? commits.split("\n") : []) {
    const [commit, ...parents] = line.split(" ");
    const object = git(["--no-replace-objects", "cat-file", "commit", commit], { cwd: wt, encoding: "buffer" });
    if (!object.ok) throw Error("cannot read task commit " + commit);
    const headers = object.stdout.toString("latin1").split("\n\n", 1)[0];
    const actual = [...headers.matchAll(/^parent ([0-9a-f]+)$/gm)].map(match => match[1]);
    if (actual.join(" ") !== parents.join(" ")) throw Error("incomplete task commit history at " + commit);
    const delta = ["diff-tree", "--root", "-r", "--no-commit-id", "--raw", "--no-renames", "--no-abbrev", "-z"];
    for (const parent of parents.length ? parents : [null]) {
      entries.push(...parseRaw(policyGit(wt, [...delta, ...(parent ? [parent] : []), commit, "--"])));
    }
  }
  return entries;
}

/** Every path the worktree changes against the run base: committed, staged, unstaged and untracked (ignored files excluded). */
export function changedEntries(wt, base) {
  const raw = (args) => parseRaw(policyGit(wt, ["diff", "--raw", "-M", "--no-abbrev", "--no-ext-diff", "-z", ...args, "--"]));
  const entries = [...raw([base, "HEAD"]), ...raw(["HEAD"])];
  const untracked = nulFields(policyGit(wt, ["ls-files", "--others", "--exclude-standard", "-z", "--"]));
  if (untracked.includes("")) throw Error("empty untracked Git path");
  for (const p of untracked) entries.push({ status: "A", mode: "", paths: [p], path: p, untracked: true });
  return entries;
}

// A policy decision requires complete Git output and byte-exact, unambiguously decoded paths.
function policyGit(wt, args) {
  const r = git(["--no-replace-objects", "-c", "core.filemode=true", ...args], { cwd: wt, encoding: "buffer" });
  if (!r.ok) throw new Error(`cannot enumerate Git changes (${args[0]}): ${String(r.stderr).trim() || r.error?.message || r.code}`);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(r.stdout);
  } catch {
    throw new Error(`cannot decode Git changes (${args[0]}): invalid UTF-8`);
  }
}

function nulFields(text) {
  if (!text) return [];
  if (!text.endsWith("\0")) throw new Error("truncated Git change evidence");
  return text.slice(0, -1).split("\0");
}

// Only permit newline conversion that Git would apply on checkout. Evaluate
// attributes and settings as data; no configured content filters are executed.
function checksOutCRLF(repo, path) {
  const output = policyGit(repo, ["check-attr", "-z", "text", "eol", "crlf", "filter", "working-tree-encoding", "--", path]);
  const fields = output.split("\0");
  const attrs = {};
  for (let i = 0; i + 2 < fields.length; i += 3) attrs[fields[i + 1]] = fields[i + 2];
  const absent = value => value === "unspecified" || value === "unset";
  if (!absent(attrs.filter) || !absent(attrs["working-tree-encoding"])) return false;
  const text = attrs.text === "unspecified" ? attrs.crlf : attrs.text;
  if (text === "unset" || text === "input" || attrs.eol === "lf") return false;
  if (attrs.eol === "crlf") return true;
  function setting(key) {
    const r = git(["config", "--get", key], { cwd: repo });
    if (r.code === 1) return "";
    if (!r.ok) throw new Error(`${path}: cannot read ${key}`);
    return r.stdout.trim().toLowerCase();
  }
  const auto = setting("core.autocrlf");
  if (["true", "yes", "on", "1"].includes(auto)) return true;
  if (auto === "input" || text === "unspecified") return false;
  const eol = setting("core.eol");
  return eol === "crlf" || ((!eol || eol === "native") && process.platform === "win32");
}

// Compare bytes directly. Only a full CRLF checkout of plain LF text may differ.
export function matchesCheckoutBytes(repo, path, blob, working) {
  if (blob.equals(working)) return true;
  if (!working.includes("\r\n") || blob.includes(13) || blob.includes(0)) return false;
  const text = blob.toString("latin1");
  if (/[\x00-\x08\x0e-\x1f\x7f]/.test(text)) return false;
  return working.equals(Buffer.from(text.replaceAll("\n", "\r\n"), "latin1")) && checksOutCRLF(repo, path);
}

// Capture candidate bytes before staging can apply repository clean filters.
export function gatedFiles(repo, paths, base) {
  const candidates = new Set(paths);
  const inputs = new Set(candidates);
  // A clean filter can hide a changed working file even from a successful diff.
  // Examine tracked regular inputs as well as the observed candidate paths.
  for (const row of nulFields(policyGit(repo, ["ls-files", "-v", "--stage", "-z"]))) {
    const tab = row.indexOf("\t");
    const match = /^H ([0-7]{6}) [0-9a-f]+ 0$/.exec(row.slice(0, tab));
    if (tab < 0 || !match) throw Error("index prevents worktree verification at " + row.slice(tab + 1));
    if (match[1] === "100644" || match[1] === "100755") inputs.add(row.slice(tab + 1));
  }
  const snapshot = new Map();
  const algorithm = base.length === 64 ? "sha256" : "sha1";
  const blobId = bytes => createHash(algorithm).update("blob " + bytes.length + "\0").update(bytes).digest("hex");
  for (const path of inputs) {
    const file = join(repo, path);
    let stat;
    try { stat = lstatSync(file); } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
    }
    if (!stat || stat.isDirectory()) { snapshot.set(path, null); continue; }
    if (!stat.isFile()) throw Error("cannot verify gated path " + path);
    const bytes = readFileSync(file);
    const ids = [];
    function record(content) {
      ids.push(blobId(content));
      if (!content.includes("$Id: ") || content.includes("$Id$")) return;
      const expanded = /\$Id: ([0-9a-f]{40,64}) \$/g;
      const text = content.toString("latin1");
      const matches = [...text.matchAll(expanded)];
      if (!matches.length) return;
      const original = blobId(Buffer.from(text.replace(expanded, "$Id$"), "latin1"));
      if (matches.every(match => match[1] === original) &&
          nulFields(policyGit(repo, ["check-attr", "-z", "ident", "--", path]))[2] === "set") ids.push(original);
    }
    record(bytes);
    if (bytes.includes("\r\n")) {
      const lf = Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
      if (matchesCheckoutBytes(repo, path, lf, bytes)) record(lf);
    }
    snapshot.set(path, { mode: stat.mode & 0o100 ? "100755" : "100644", ids });
  }
  return { candidates, snapshot };
}

export function committedGatedFiles(repo, { candidates, snapshot }, base) {
  const changes = nulFields(policyGit(repo, ["diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", base, "HEAD", "--"]));
  if (changes.some(path => !candidates.has(path))) return false;
  const files = new Map();
  for (const row of nulFields(policyGit(repo, ["ls-tree", "-rz", "HEAD"]))) {
    const tab = row.indexOf("\t");
    if (tab < 0) throw Error("malformed committed tree entry");
    const [mode, , oid] = row.slice(0, tab).split(" ");
    files.set(row.slice(tab + 1), { mode, oid });
  }
  for (const [path, expected] of snapshot) {
    const file = files.get(path);
    if (expected ? !file || expected.mode !== file.mode || !expected.ids.includes(file.oid) : file) return false;
  }
  return true;
}

/** REQ-SO-005: compare each boundary separately so later changes cannot cancel evidence. */
export function policyChangedEntries(wt, base, committedTip, mergeBase) {
  const entries = [];
  const regularModes = { A: ["000000", "100644"], D: ["100644", "000000"], M: ["100644", "100644"] };
  function addDelta(...revisions) {
    // Disabling similarity detection yields source deletes and destination adds for any move.
    const fields = nulFields(policyGit(wt, ["diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff",
      "--ignore-submodules=none", "-z", ...revisions, "--"]));
    for (let i = 0; i < fields.length; i += 2) {
      const header = /^:([0-7]{6}) ([0-7]{6}) [a-f0-9]+ [a-f0-9]+ ([A-Z])$/.exec(fields[i]);
      const path = fields[i + 1];
      if (!header || !path) throw new Error("malformed Git diff entry");
      const [, before, after, status] = header;
      const modes = regularModes[status];
      if (!modes || before !== modes[0] || after !== modes[1]) {
        throw new Error(`unsupported Git change at ${path}: ${status} ${before} -> ${after}`);
      }
      entries.push({ status, mode: after, path, paths: [path] });
    }
  }

  const tip = committedTip ?? policyGit(wt, ["rev-parse", "--verify", "HEAD^{commit}"]).trim();
  const history = policyGit(wt, ["rev-list", "--reverse", "--parents", `${base}..${tip}`]).trim();
  let parent = base;
  for (const line of history ? history.split("\n") : []) {
    const parts = line.split(" ");
    if (parts.length !== 2 || parts[1] !== parent) throw new Error("cannot verify a linear task history from the run base");
    addDelta(parent, parts[0]);
    parent = parts[0];
  }
  if (parent !== tip) throw new Error("task history does not reach the observed tip");
  if (tip !== base) addDelta(base, tip);
  if (committedTip) {
    if (mergeBase !== base) addDelta(mergeBase, tip);
    return entries;
  }
  // An ordinary reset leaves its displaced tips in the worktree and branch reflogs.
  const branch = policyGit(wt, ["symbolic-ref", "HEAD"]).trim();
  for (const ref of ["HEAD", branch]) {
    const tips = policyGit(wt, ["reflog", "show", "--format=%H", ref]).trim().split("\n");
    if (!tips.includes(base)) throw Error("incomplete task reflog");
    let next = tip;
    for (const observed of tips) {
      if (observed !== next && !git(["--no-replace-objects", "merge-base", "--is-ancestor", observed, next], { cwd: wt }).ok)
        throw Error("task history rewound or displaced");
      next = observed;
    }
  }
  // Git can omit worktree deltas for assume-unchanged or skip-worktree entries.
  for (const entry of nulFields(policyGit(wt, ["ls-files", "-v", "-z"]))) {
    if (entry.startsWith("M ")) throw new Error(`unmerged index entry at ${entry.slice(2)}`);
    if (/^[a-zS] /.test(entry)) throw new Error(`index prevents worktree verification at ${entry.slice(2)}`);
  }
  if (tip !== base) addDelta("--cached", base);
  const netStart = entries.length;
  addDelta(base);
  const missingFromWorktreeDiff = new Set(entries.slice(netStart).filter(e => e.status === "D").map(e => e.path));
  addDelta("--cached", tip);
  addDelta();
  for (const path of nulFields(policyGit(wt, ["ls-files", "--others", "--exclude-standard", "-z", "--"]))) {
    const st = lstatSync(join(wt, path));
    if (!st.isFile() || (st.mode & 0o111)) throw new Error(`unsupported untracked file mode at ${path}`);
    entries.push({ status: "A", mode: "100644", path, paths: [path], untracked: true });
  }
  // Git reports only the deletion once a base path leaves the index. Its live
  // replacement can also be ignored, so inspect deleted paths independently.
  for (const path of missingFromWorktreeDiff) {
    const file = join(wt, path);
    let stat;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
      throw error;
    }
    if (realpathSync(file) !== join(realpathSync(wt), path)) throw new Error(`unsupported replacement file mode at ${path}`);
    // Git tracks the deleted file and the individual added descendants.
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || (stat.mode & 0o111)) throw new Error(`unsupported replacement file mode at ${path}`);
    const prior = policyGit(wt, ["--literal-pathspecs", "ls-tree", "-z", base, "--", path]);
    const oid = prior.split("\t", 1)[0].split(" ")[2];
    // Raw Git hashing never invokes a path filter and streams the comparison.
    if (policyGit(wt, ["hash-object", "--no-filters", "--", path]).trim() === oid) continue;
    const attrs = nulFields(policyGit(wt, ["check-attr", "-z", "--all", "--", path]));
    if (attrs.some((name, i) => i % 3 === 1 && name === "filter" && attrs[i + 1] !== "unset")) throw new Error(`cannot verify filtered replacement at ${path}`);
    const blob = git(["--no-replace-objects", "cat-file", "blob", oid], { cwd: wt, encoding: "buffer" });
    if (!blob.ok) throw new Error(`cannot read base blob at ${path}`);
    if (stat.size <= blob.stdout.length || stat.size > 2 * blob.stdout.length ||
        !matchesCheckoutBytes(wt, path, blob.stdout, readFileSync(file))) {
      entries.push({ status: "M", mode: "100644", path, paths: [path] });
    }
  }
  return entries;
}

export const changedPaths = (entries) => [...new Set(entries.flatMap((e) => e.paths))];

/** Reason if a changed path is a symlink, a gitlink or not a regular file; otherwise null. */
export function kindViolation(wt, entries) {
  for (const e of entries) {
    if (e.mode === "160000") return `gitlink (submodule) at ${e.path}`;
    if (e.mode === "120000") return `symlink at ${e.path}`;
    if (e.mode && !["100644", "100755", "000000"].includes(e.mode)) return `non-regular file at ${e.path}`;
    for (const p of e.paths) {
      let st;
      try {
        st = lstatSync(join(wt, p));
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) return `symlink at ${p}`;
      if (!st.isFile()) return `non-regular file at ${p}`;
    }
  }
  return null;
}

/** Ancestry and branch check: the run base must still be an ancestor of the task branch, and the worktree still on it. */
export function historyViolation(wt, base, branch) {
  const head = git(["symbolic-ref", "-q", "HEAD"], { cwd: wt }).stdout.trim();
  if (head !== `refs/heads/${branch}`) return `worktree is no longer on ${branch}`;
  if (!git(["merge-base", "--is-ancestor", base, "HEAD"], { cwd: wt }).ok) return `run base is not an ancestor of ${branch} (history was rewritten)`;
  return null;
}
