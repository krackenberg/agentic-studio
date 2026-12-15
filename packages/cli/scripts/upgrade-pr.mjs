// Keep draft publication separate from the working-tree upgrade and its recovery journal.
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { claimStage, finishStage } from "./upgrade-recovery.mjs";

const prefix = "factory/upgrade-v";
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const branchFor = target => prefix + target;
const manifestPath = ".factory/manifest.json";

function fail(path, message, status = "error") {
  throw Object.assign(new Error(message), { path, status });
}

function run(program, args, path) {
  const result = spawnSync(program, args, { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } });
  if (result.status !== 0) fail(path, result.error?.message ?? (result.stderr.trim() || `${program} exited ${result.status}.`));
  return result.stdout.trimEnd();
}
const git = (...args) => run("git", args, "git");
const head = () => git("rev-parse", "HEAD");
const currentBranch = () => git("branch", "--show-current");
const metadata = target => git("rev-parse", "--git-path", "factory-upgrades/" + target + ".json");

function save(attempt, create = false) {
  const path = metadata(attempt.target);
  mkdirSync(dirname(path), { recursive: true });
  const bytes = JSON.stringify(attempt) + "\n";
  if (create) return writeFileSync(path, bytes, { flag: "wx", mode: 0o600, flush: true });
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, bytes, { flag: "wx", mode: 0o600, flush: true });
  renameSync(tmp, path);
}

export function currentAttempt() {
  const branch = currentBranch();
  if (!branch.startsWith(prefix)) return null;
  const target = branch.slice(prefix.length);
  if (!version.test(target) || !existsSync(metadata(target))) return null;
  const attempt = JSON.parse(readFileSync(metadata(target)));
  if (attempt.branch !== branch || attempt.target !== target || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(attempt.start)) {
    fail(branch, "Invalid upgrade attempt in Git metadata.");
  }
  return attempt;
}

export function rememberResult(attempt, result) {
  if (attempt.ready === (result.status === "ok")) return;
  attempt.ready = result.status === "ok";
  save(attempt);
}

function requireClean() {
  if (git("status", "--porcelain=v1", "--untracked-files=all")) fail("worktree", "Commit or move worktree changes before running upgrade --pr.");
}

function originInfo() {
  const query = (...args) => run("git", args, "origin");
  const url = query("remote", "get-url", "origin");
  const pushUrl = query("remote", "get-url", "--push", "--all", "origin");
  // Bind gh to the repository named by origin, including on hosts other than github.com.
  function repository(remote) {
    if (/^[\w+.-]+:\/\//.test(remote)) {
      const address = new URL(remote);
      if (address.host) return address.host + address.pathname.replace(/\.git\/?$/, "");
    }
    const ssh = /^(?:[^/@]+@)?([^/:]+):([^/].*)$/.exec(remote);
    return ssh ? ssh[1] + "/" + ssh[2].replace(/\.git$/, "") : remote;
  }
  const repo = repository(url);
  if (repo !== repository(pushUrl)) fail("origin", "Origin fetch and push destinations must identify the same repository.");
  const ref = query("ls-remote", "--symref", "origin", "HEAD").match(/^ref: refs\/heads\/(.+)\tHEAD$/m);
  if (!ref) fail("origin", "Origin has no default branch.");
  return { base: ref[1], repo, identity: createHash("sha256").update(url + "\n" + pushUrl).digest("hex") };
}

function remoteHead(branch) {
  return run("git", ["ls-remote", "--refs", "origin", "refs/heads/" + branch], "origin").split("\t")[0];
}

function existingDraft(attempt, repo) {
  const prs = JSON.parse(run("gh", ["pr", "list", "--repo", repo, "--state", "all", "--head", attempt.branch,
    "--json", "number,headRefName,baseRefName,isDraft,isCrossRepository,state"], "draft"));
  const matches = prs.filter(pr => !pr.isCrossRepository && pr.headRefName === attempt.branch);
  if (matches.length && !(matches.length === 1 && matches[0].state === "OPEN" && matches[0].isDraft && matches[0].baseRefName === attempt.base)) {
    fail("draft", "An incompatible pull request already uses the upgrade branch.", "incomplete");
  }
  return matches.length > 0;
}

function pendingEntries(manifest) {
  return Object.entries(manifest.files).filter(([, file]) => file.pending)
    .map(([path]) => ({ path, action: "pending", reason: "Resolve the candidate before publication." }));
}

function publish(attempt, origin, manifest) {
  requireClean();
  if (currentBranch() !== attempt.branch || origin.identity !== attempt.origin || origin.base !== attempt.base) {
    fail("origin", "The branch, origin, or default branch differs from the recorded attempt.", "incomplete");
  }
  const pending = pendingEntries(manifest);
  if (pending.length) return { status: "incomplete", code: 1, level: manifest.level, entries: pending };
  const commit = head();
  if (!attempt.ready || manifest.factoryVersion !== attempt.target || commit === attempt.start ||
      (attempt.commit && attempt.commit !== commit) ||
      spawnSync("git", ["merge-base", "--is-ancestor", attempt.start, commit]).status !== 0) {
    fail(attempt.branch, "The checked-out commit does not contain the recorded, resolved upgrade.", "incomplete");
  }
  if (git("show", commit + ":" + manifestPath) !== readFileSync(manifestPath, "utf8").trimEnd()) {
    fail("worktree", "The committed manifest must match the resolved working copy.", "incomplete");
  }
  const remote = remoteHead(attempt.branch);
  if (remote && (!attempt.commit || remote !== commit)) fail(attempt.branch, "Origin already has a conflicting upgrade ref.", "incomplete");
  const draft = existingDraft(attempt, origin.repo);
  if (!attempt.commit) {
    attempt.commit = commit;
    save(attempt);
  }
  if (!remote) {
    const ref = "refs/heads/" + attempt.branch;
    // An empty expected ref allows creation only, even if another publisher races this push.
    run("git", ["push", "--no-follow-tags", "--force-with-lease=" + ref + ":", "origin", commit + ":" + ref], "push");
  }
  if (!draft) run("gh", ["pr", "create", "--repo", origin.repo, "--draft", "--base", attempt.base, "--head", attempt.branch,
    "--title", "Upgrade factory to " + attempt.target, "--body", "Applies factory release " + attempt.target + " to this project."], "draft");
  return { status: "ok", level: manifest.level, entries: [], code: 0 };
}

export async function upgradePr(manifest, latest, apply) {
  const { level } = manifest;
  const lock = git("rev-parse", "--git-path", "factory-upgrade-pr.lock");
  claimStage(lock);
  try {
    requireClean();
    const origin = originInfo();
    let attempt = currentAttempt();
    if (attempt) {
      if (attempt.origin !== origin.identity || attempt.base !== origin.base) fail("origin", "The recorded origin has changed.", "incomplete");
      if (manifest.factoryVersion === attempt.target || head() !== attempt.start) return publish(attempt, origin, manifest);
    } else {
      const target = latest(manifest.factoryVersion);
      if (target === manifest.factoryVersion) {
        const entries = pendingEntries(manifest);
        return { status: entries.length ? "incomplete" : "ok", level, entries, code: entries.length ? 1 : 0 };
      }
      const branch = branchFor(target);
      attempt = { target, branch, base: origin.base, origin: origin.identity, start: head(), ready: false };
      if (branch === origin.base || git("branch", "--list", branch) || existsSync(metadata(target)) || remoteHead(branch)) {
        fail(branch, "An upgrade branch or attempt already exists for this release.", "incomplete");
      }
      if (existingDraft(attempt, origin.repo)) fail("draft", "An unrelated draft already uses the upgrade branch.", "incomplete");
      save(attempt, true);
      try { git("switch", "-c", branch, attempt.start); } catch (error) { unlinkSync(metadata(target)); throw error; }
    }
    const result = await apply(attempt.target);
    rememberResult(attempt, result);
    if (result.status !== "ok") return result;
    if (currentBranch() !== attempt.branch || head() !== attempt.start) fail("worktree", "The upgrade branch changed before commit.");
    const allowed = new Set([manifestPath, ...result.entries.flatMap(e => [e.path, e.path + ".factory-new"])]);
    const changes = git("diff", "--name-only", "--no-renames", "-z", "HEAD") + git("ls-files", "--others", "--exclude-standard", "-z");
    const paths = changes.split("\0").filter(Boolean);
    if (!paths.length || paths.some(path => !allowed.has(path))) fail("worktree", "Unexpected worktree changes before the upgrade commit.");
    git("--literal-pathspecs", "add", "-A", "--", ...paths);
    git("--literal-pathspecs", "commit", "--only", "-m", "Upgrade factory to " + attempt.target, "--", ...paths);
    const published = publish(attempt, origin, JSON.parse(readFileSync(manifestPath)));
    return { ...published, entries: result.entries };
  } catch (error) {
    error.level = level;
    throw error;
  } finally {
    finishStage(lock);
  }
}
