#!/usr/bin/env node
// The dispatcher (Level 7): runs tasks as unattended workers in isolated git worktrees, checks their work itself,
// records every run, and (only with --publish) opens a draft pull request. See docs/background-agents.md.
//   node scripts/dispatch.mjs run <id>... | --all  [--parallel N] [--publish]
//   node scripts/dispatch.mjs status | clean [<id>] | publish <id>
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ConfigError, loadConfigOrExit as loadProjectConfigOrExit } from "./lib/config.mjs";
import { authorityEnv, forbiddenWorkerEnv, stashCredentials } from "./lib/env.mjs";
import { commonDir, diffSnapshots, git, gitDir, mainState, restoreShared, sharedSnapshot, withGitTools } from "./lib/git.mjs";
import { append, latest, readAll, removeForged, trustExisting } from "./lib/ledger.mjs";
import { registrations, removeTaskHomes, verifyTaskOwner } from "./lib/worktree-owner.mjs";
import { acquire, release } from "./lib/lock.mjs";
import { Interrupted, runTask } from "./lib/loop.mjs";
import { killAll } from "./lib/proc.mjs";
import { Usage, authorityGit, blobText, treeEntry, committedDefinitions, readAuthorityInputs, requireClean, runAuthority, taskNames } from "./lib/authority.mjs";
import { hookEnrollment } from "./lib/pre-push.mjs";
import { beginPublicationRun, bindPublisher, forgetTaskOwner, rememberTaskOwner, revokeTaskPublication, taskOwner, policyDestination, forgetEvidence, policyAt, rememberEvidence, rememberLegacyBase, reviewedEvidence } from "./lib/publication-authority.mjs";
import { publish } from "./lib/publish.mjs";
import { ID_RE, definedRequirements, listTaskIds, loadTask } from "./lib/task.mjs";
import { clean, secretValues } from "./lib/text.mjs";

const SATISFIED = new Set(["ready", "published", "publish-failed"]);
const NEEDS_PERSON = new Set(["needs-input", "blocked", "incomplete", "failed", "publish-failed"]);
const out = (s) => process.stdout.write(`${s}\n`);
const err = (s) => process.stderr.write(`${s}\n`);



function die(message, code = 2) {
  err(`dispatch: ${message}`);
  process.exit(code);
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd, ids: [], all: false, publish: false, parallel: 1 };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--all") opts.all = true;
    else if (a === "--publish") opts.publish = true;
    else if (a === "--parallel" || a.startsWith("--parallel=")) {
      const v = a === "--parallel" ? rest[++i] : a.slice("--parallel=".length);
      if (!/^[1-4]$/.test(v ?? "")) throw new Usage(`--parallel must be an integer from 1 to 4 (got "${v ?? ""}")`);
      opts.parallel = Number(v);
    } else if (a.startsWith("-")) throw new Usage(`unknown option ${a}`);
    else opts.ids.push(a);
  }
  return opts;
}

const isArgv = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x !== "");

function loadConfig(repo, committedText) {
  let config;
  try {
    config = JSON.parse(committedText === undefined ? readFileSync(join(repo, "dispatch.config.json"), "utf8") : committedText);
  } catch (e) {
    throw new Usage(`dispatch.config.json cannot be read (${e.code ?? e.message})`);
  }
  const bad = (m) => new Usage(`dispatch.config.json: ${m}`);
  if (!config || typeof config !== "object" || Array.isArray(config)) throw bad("expected a configuration object");
  if (!isArgv(config.worker?.command)) throw bad("worker.command must be a non-empty array of strings");
  if (typeof config.worker?.model !== "string" || config.worker.model === "") throw bad("worker.model (a label naming the worker's model) is required");
  if (typeof config.review?.model !== "string" || config.review.model === "") throw bad("review.model (a label naming the reviewer's model) is required");
  if (config.review.model === config.worker.model) throw bad("review.model must differ from worker.model: the implementer must not grade its own work");
  if (!isArgv(config.review.command)) throw bad("review.command must be a non-empty array of strings");
  if (config.review.prepare !== undefined && !isArgv(config.review.prepare)) throw bad("review.prepare must be a non-empty array of strings");
  if (config.gh !== undefined && !isArgv(config.gh)) throw bad("gh must be a non-empty array of strings");
  if (config.setup !== undefined && !isArgv(Array.isArray(config.setup) ? config.setup : config.setup?.command)) throw bad("setup must be an array of strings or { command, timeoutMinutes }");
  if (config.workerEnv !== undefined && !(Array.isArray(config.workerEnv) && config.workerEnv.every((n) => typeof n === "string" && n !== ""))) throw bad("workerEnv must be an array of variable names");
  const leaked = (config.workerEnv ?? []).filter(forbiddenWorkerEnv);
  if (leaked.length) throw bad(`workerEnv must not name publishing or git variables (${leaked.join(", ")}); the worker must not hold them`);
  if (typeof config.worktreeRoot !== "string" || config.worktreeRoot === "") throw bad("worktreeRoot is required");
  return config;
}

function realish(p) {
  const parts = [];
  let cur = resolve(p);
  while (!existsSync(cur) && dirname(cur) !== cur) {
    parts.unshift(basename(cur));
    cur = dirname(cur);
  }
  return join(realpathSync(cur), ...parts);
}

function repoRoot() {
  const top = git(["rev-parse", "--show-toplevel"], { cwd: process.cwd() });
  if (!top.ok) throw new Usage("this is not a git repository");
  const cwd = process.cwd();
  return realpathSync(cwd) === realpathSync(top.stdout.trim()) ? cwd : top.stdout.trim();
}

function worktreeRootOf(repo, config) {
  const root = resolve(repo, config.worktreeRoot);
  const rel = relative(realpathSync(repo), realish(root));
  if (rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))) throw new Usage(`worktreeRoot "${config.worktreeRoot}" resolves inside the repository; use a directory outside it so tests and typechecks never see worktrees`);
  return realish(root);
}

function excludeAgentDir(repo) {
  const file = join(commonDir(repo), "info", "exclude");
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    mkdirSync(dirname(file), { recursive: true });
  }
  // Anchored, so only the root .agent folder is excluded: a .agent folder deeper in the tree stays visible to the checks.
  if (!text.split("\n").some((l) => l.trim() === "/.agent/")) appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}/.agent/\n`);
}

/** Kills running children and exits when interrupted outside a run (publish, clean); the lock is released on the way out. */
function exitOnSignal(repo) {
  const handler = () => {
    killAll();
    release(repo);
    process.exit(130);
  };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, handler);
}

class Semaphore {
  constructor(n) {
    this.free = n;
    this.queue = [];
  }
  async acquire() {
    if (this.free > 0) {
      this.free--;
      return;
    }
    await new Promise((r) => this.queue.push(r));
  }
  release() {
    const next = this.queue.shift();
    if (next) next();
    else this.free++;
  }
}

function findCycle(tasks) {
  const deps = new Map(tasks.map((t) => [t.id, t.dependsOn.filter((d) => tasks.some((x) => x.id === d))]));
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id];
    state.set(id, 1);
    for (const d of deps.get(id) ?? []) {
      const c = visit(d, [...path, id]);
      if (c) return c;
    }
    state.set(id, 2);
    return null;
  };
  for (const t of tasks) {
    const c = visit(t.id, []);
    if (c) return c;
  }
  return null;
}

function recoveryMarker(repo) {
  const path = join(commonDir(repo), "factory-recovery-pending");
  if (lstatSync(path, { throwIfNoEntry: false }))
    throw new Usage("shared Git state recovery is incomplete; inspect " + path + " before running or publishing");
  return path;
}

function markRecoveryPending(path) {
  writeFileSync(path, "Verify and restore shared Git state and discard unverified publication receipts before removing this marker.\n", { flag: "wx", mode: 0o600 });
}

async function cmdRun(opts) {
  const repo = repoRoot();
  stashCredentials();
  if (!opts.all && opts.ids.length === 0) throw new Usage("run needs one or more task ids, or --all");
  if (opts.all && opts.ids.length > 0) throw new Usage("use either task ids or --all, not both");
  acquire(repo);
  try {
    recoveryMarker(repo);
    const selected = new Set(opts.all ? listTaskIds(repo) : opts.ids);
    const generation = beginPublicationRun(repo, selected);
    if (opts.publish && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
      throw new Usage("unset NODE_TLS_REJECT_UNAUTHORIZED before starting run --publish");
    if (opts.publish && process.env.GIT_SSL_NO_VERIFY !== undefined)
      throw new Usage("unset GIT_SSL_NO_VERIFY before starting run --publish");
    return await runSelected(repo, opts, selected, generation);
  } finally {
    release(repo);
  }
}

async function runSelected(repo, opts, ids, generation) {
  const head = git(["rev-parse", "--verify", "-q", "HEAD^{commit}"], { cwd: repo });
  if (!head.ok) throw new Usage("the repository has no commit yet; commit something first");
  if (git(["ls-files", "-u"], { cwd: repo }).stdout.trim() !== "") throw new Usage("the repository has unmerged paths; finish the merge first");
  const base = head.stdout.trim();
  const authority = runAuthority(repo, base);
  const config = loadConfig(repo, authority.dispatcherText);
  const worktreeRoot = worktreeRootOf(repo, config);
  const baseBranch = config.baseBranch ?? (git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: repo }).stdout.trim() || undefined);

  const secrets = secretValues(config);
  const ctx = {
    owners: new Map(),
    repo,
    config,
    base,
    baseBranch,
    secrets,
    worktreeRoot,
    ...authority,
    gitEnv: authorityEnv(),
    interrupted: false,
    exclusive: (() => {
      let chain = Promise.resolve();
      return (fn) => {
        const next = chain.then(fn, fn);
        chain = next.catch(() => {});
        return next;
      };
    })(),
  };
  const onSignal = () => {
    ctx.interrupted = true;
    killAll();
  };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, onSignal);

  const results = new Map();
  let pending;
  try {
    if (git(["status", "--porcelain"], { cwd: repo }).stdout.split("\n").some((l) => l && !/^\?\? \.harness\//.test(l))) {
      err(`dispatch: warning: the main working tree has uncommitted changes; tasks start from the run base ${base.slice(0, 12)}, not from them`);
    }
    excludeAgentDir(repo);
    trustExisting(repo);
    let committedTasks;
    if (authority.policy) {
      const names = authorityGit(repo, ["ls-tree", "-r", "-z", "--name-only", base, "--", "tasks/"], "tasks");
      committedTasks = new Set(taskNames(names));
      if (opts.all) {
        for (const id of committedTasks) ids.add(id);
        const indexed = authorityGit(repo, ["ls-files", "-z", "--", "tasks/"], "tasks");
        for (const id of taskNames(indexed)) ids.add(id);
      }
    }
    if (!ids.size) throw new Usage("there are no tasks in tasks/");
    const destination = policyDestination(repo, config, baseBranch, Boolean(authority.policy));
    await bindPublisher(repo, ids, generation, config.gh ?? ["gh"], destination, base);
    const hook = await hookEnrollment(repo, base);
    const defined = authority.policy ? committedDefinitions(repo, base) : definedRequirements(repo);
    const readTask = authority.policy
      ? path => requireClean(readAuthorityInputs(repo, base, path), path)
      : undefined;
    const loaded = [...ids].map((id) => ({ id, ...loadTask(repo, id, ctx.protectedList, defined, readTask) }));
    const valid = loaded.filter((l) => l.task).map((l) => l.task);
    for (const t of valid) {
      for (const d of t.dependsOn) {
        const exists = committedTasks ? committedTasks.has(d) : existsSync(join(repo, "tasks", `${d}.md`));
        if (!exists) throw new Usage(`tasks/${t.id}.md: dependsOn names "${d}", which has no task file`);
      }
    }
    const cycle = findCycle(valid);
    if (cycle) throw new Usage(`dependency cycle: ${cycle.join(" -> ")}`);

    // Taken before any worker runs: publishing compares against it, because a worker could have planted hooks or config.
    const runCommon = commonDir(repo);
    const runGitDir = gitDir(repo);
    ctx.mainBaseline = mainState(repo);
    const runStartShared = sharedSnapshot(runCommon, runGitDir, repo);

    for (const [path, state] of Object.entries(runStartShared)) {
      if (state.hash === "other:large") throw new Usage("cannot snapshot oversized protected Git file: " + path);
      if (path.startsWith("info/factory-reviewed/") && state.links !== 1) throw new Usage("cannot snapshot unsafe publication evidence: " + path);
    }
    const prior = latest(readAll(repo));
    const sem = new Semaphore(opts.parallel);
    const settle = (rec) => {
      results.set(rec.task, rec);
      append(repo, rec, secrets);
      out(`${rec.outcome.padEnd(13)} ${rec.task}${rec.reason ? `  ${clean(rec.reason, secrets, 200).split("\n")[0]}` : ""}${rec.question ? `  ${clean(rec.question, secrets, 200).split("\n")[0]}` : ""}`);
      return rec;
    };

    pending = recoveryMarker(repo);
    markRecoveryPending(pending);
    const promises = new Map();
    for (const l of loaded) {
      if (l.error) {
        err(`dispatch: refused: ${l.error}`);
        promises.set(l.id, Promise.resolve(settle({ task: l.id, outcome: "refused", reason: l.error, base })));
      }
    }
    for (const t of valid) {
      promises.set(
        t.id,
        Promise.resolve().then(async () => {
          for (const d of t.dependsOn) {
            if (ctx.interrupted) return settle({ task: t.id, outcome: "skipped", reason: "interrupted", base });
            const outcome = promises.has(d) ? (await promises.get(d)).outcome : prior.get(d)?.outcome;
            if (ctx.interrupted) return settle({ task: t.id, outcome: "skipped", reason: "interrupted", base });
            if (!SATISFIED.has(outcome ?? "")) return settle({ task: t.id, outcome: "skipped", reason: `dependency ${d} is ${outcome ?? "not run"}`, base });
          }
          await sem.acquire();
          try {
            if (ctx.interrupted) return settle({ task: t.id, outcome: "skipped", reason: "interrupted", base });
            return settle({ ...await runTask(ctx, t), generation });
          } finally {
            sem.release();
          }
        }),
      );
    }
    await Promise.all(promises.values());

    // Publishing happens only after every task has finished: until then a worker may still be running next to the
    // credentials publishing needs. The shared git state must also be what it was when the run started.
    const after = sharedSnapshot(runCommon, runGitDir, repo);
    const changed = diffSnapshots(runStartShared, after);
    if (changed.length) {
      restoreShared(runStartShared, after, changed);
      const remaining = diffSnapshots(runStartShared, sharedSnapshot(runCommon, runGitDir, repo));
      if (remaining.length) throw new Usage("incomplete shared Git state recovery: " + remaining.join(", "));
    }
    if (ctx.interrupted) removeForged(repo);
    for (const [id, owner] of ctx.owners) rememberTaskOwner(repo, id, owner);
    rmSync(pending, { force: true });
    pending = undefined;
    if (!ctx.interrupted) {
      const ready = [...results.values()].filter((r) => r.outcome === "ready");
      if (ready.length && JSON.stringify(mainState(repo)) !== JSON.stringify(ctx.mainBaseline)) {
        for (const rec of ready) settle({ ...rec, outcome: "failed", reason: "the main checkout was modified during the run" });
        return 1;
      }
      if (!changed.length && ready.length) {
        const live = loadConfig(repo);
        const branch = live.baseBranch ?? (git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd: repo }).stdout.trim() || undefined);
        const current = policyDestination(repo, live, branch, Boolean(authority.policy));
        const confirmed = JSON.stringify(current) === JSON.stringify(destination) ? destination : null;
        for (const rec of ready) {
          if (authority.policy) rememberEvidence(repo, config, rec, hook, destination, current);
          else rememberLegacyBase(repo, rec, hook, confirmed);
        }
      }
      for (const rec of opts.publish ? ready : []) {
        if (ctx.interrupted) break;
        if (changed.length) {
          settle({ ...rec, outcome: "publish-failed", reason: `shared git state changed during the run (${changed.join(", ")}); nothing was pushed` });
          continue;
        }
        const p = await publish({ repo, config, entry: rec, secrets });
        settle(p.ok ? { ...rec, outcome: "published", ...p.audit, pr: p.pr } : { ...rec, outcome: p.blocked ? "blocked" : "publish-failed", ...p.audit, reason: p.reason });
      }
    }
  } finally {
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(s, onSignal);
    killAll();
    if (pending && !lstatSync(pending, { throwIfNoEntry: false })) markRecoveryPending(pending);
  }
  const bad = [...results.values()].filter((r) => r.outcome !== "ready" && r.outcome !== "published");
  if (ctx.interrupted) return 130;
  return bad.length === 0 ? 0 : 1;
}

function cmdStatus() {
  const repo = repoRoot();
  let secrets = [];
  try {
    secrets = secretValues(JSON.parse(readFileSync(join(repo, "dispatch.config.json"), "utf8")));
  } catch {
    secrets = secretValues({});
  }
  const entries = [...latest(readAll(repo)).values()];
  if (entries.length === 0) {
    out("no runs recorded yet");
    return 0;
  }
  const show = (e) => {
    const text = clean(e.question ?? e.reason ?? e.pr ?? "", secrets, 2000).replace(/\n/g, "\n      ");
    const lines = [`${e.task}  ${e.outcome}${text ? `  ${text}` : ""}`];
    if (["eligible", "escalate"].includes(e.routing)) lines.push(`      question class: ${clean(e.questionClass, secrets, 200)} (${e.routing})`);
    if (["A0", "A1", "A2", "A3"].includes(e.policyLevel) && ["A0", "A1"].includes(e.executionCeiling)) {
      if ([e.policyKind, e.policyPath, e.policyClass].every(field => typeof field === "string")) {
        const detail = clean(`${e.policyKind} ${e.policyPath} (${e.policyClass})`, secrets, 2000).replace(/\n/g, "\n      ");
        lines.push(`      policy: ${e.policyLevel}, execution ceiling ${e.executionCeiling}; ${detail}`);
      } else {
        lines.push(`      policy: ${e.policyLevel}, execution ceiling ${e.executionCeiling}`);
      }
    }
    if (NEEDS_PERSON.has(e.outcome) && e.worktree) lines.push(`      worktree: ${clean(e.worktree, secrets, 500)}`);
    return lines.join("\n");
  };
  const first = entries.filter((e) => NEEDS_PERSON.has(e.outcome));
  const rest = entries.filter((e) => !NEEDS_PERSON.has(e.outcome));
  if (first.length) out(`Needs a person (${first.length}):\n${first.map(show).join("\n")}\n`);
  if (rest.length) out(`Other (${rest.length}):\n${rest.map(show).join("\n")}`);
  return 0;
}

async function cmdClean(opts) {
  const repo = repoRoot();
  const config = loadConfig(repo);
  const root = worktreeRootOf(repo, config);
  if (opts.ids.some((i) => !ID_RE.test(i))) throw new Usage("clean takes task ids (lower-case letters, digits and hyphens)");
  acquire(repo);
  exitOnSignal(repo);
  try {
    recoveryMarker(repo);
    const listed = registrations(repo);
    const mine = listed.filter(r => dirname(r.path) === root && ID_RE.test(basename(r.path)) && r.branch === "refs/heads/agent/" + basename(r.path));
    const targets = opts.ids.length ? [...new Set(opts.ids)] : mine.map(r => basename(r.path));
    for (const id of targets) {
      const wt = join(root, id);
      if (!mine.some(r => r.path === wt)) throw new Usage("no owned task worktree at " + wt);
      const owner = taskOwner(repo, id);
      if (!owner) {
        if (!opts.ids.length) continue;
        throw new Usage("no dispatcher ownership record for " + id);
      }
      verifyTaskOwner(root, id, owner);
      const tip = git(["rev-parse", "--verify", "refs/heads/agent/" + id], { cwd: repo });
      if (!tip.ok) throw new Usage("cannot verify task branch for cleanup");
      revokeTaskPublication(repo, id);
      const removed = git(["worktree", "remove", "--force", wt], { cwd: repo });
      if (!removed.ok) throw new Usage("git worktree remove failed: " + removed.stderr.trim());
      removeTaskHomes(root, id, owner);
      const deleted = git(["update-ref", "-d", "refs/heads/agent/" + id, tip.stdout.trim()], { cwd: repo });
      if (!deleted.ok) throw new Usage("task branch changed during cleanup");
      forgetTaskOwner(repo, id);
      out(`cleaned ${id}`);
    }
  } finally {
    release(repo);
  }
  return 0;
}

async function cmdPublish(opts) {
  const repo = repoRoot();
  loadProjectConfigOrExit(repo);
  stashCredentials();
  if (opts.ids.length !== 1) throw new Usage("publish takes exactly one task id");
  const id = opts.ids[0];
  if (!ID_RE.test(id)) throw new Usage(`"${id}" is not a valid task id`);
  let secrets = secretValues({});
  acquire(repo);
  exitOnSignal(repo);
  try {
    recoveryMarker(repo);
    const entry = latest(readAll(repo)).get(id);
    if (!entry || !["ready", "publish-failed"].includes(entry.outcome)) {
      throw new Usage(`task "${id}" has no ready run to publish (latest outcome: ${entry?.outcome ?? "none"})`);
    }
    let committedText;
    try {
      const head = authorityGit(repo, ["rev-parse", "--verify", "HEAD"], "HEAD").trim();
      if (reviewedEvidence(repo, id) || policyAt(repo, head)) {
        committedText = blobText(repo, treeEntry(repo, head, "dispatch.config.json"), "dispatch.config.json");
      }
    } catch (e) {
      if (e instanceof ConfigError) throw new ConfigError(clean(e.message, secrets));
      const reason = "cannot verify committed publication authority or reviewed evidence";
      // Recover the registered worktree from Git. Only copy bounded display enums
      // from the prior ledger entry while command configuration is unverified.
      const trees = git(["worktree", "list", "--porcelain", "-z"], { cwd: repo });
      const tree = trees.ok && trees.stdout.split("\0\0").map(rec => rec.split("\0"))
        .find(fields => fields.includes("branch refs/heads/agent/" + id));
      const worktree = tree && tree[0]?.startsWith("worktree ") ? tree[0].slice("worktree ".length) : undefined;
      const policyLevel = ["A0", "A1", "A2", "A3"].includes(entry.policyLevel) ? entry.policyLevel : undefined;
      const executionCeiling = ["A0", "A1"].includes(entry.executionCeiling) ? entry.executionCeiling : undefined;
      append(repo, { task: id, outcome: "blocked", reason, worktree, policyLevel, executionCeiling }, secrets);
      forgetEvidence(repo, id);
      err(clean(reason, secrets));
      return 1;
    }
    const config = loadConfig(repo, committedText);
    secrets = secretValues(config);
    const p = await publish({ repo, config, entry, secrets });
    const { ts, pr, ...keep } = entry;
    void ts;
    void pr;
    append(repo, p.ok ? { ...keep, outcome: "published", ...p.audit, pr: p.pr, reason: undefined } : { ...keep, outcome: p.blocked ? "blocked" : "publish-failed", ...p.audit, reason: p.reason }, secrets);
    if (!p.ok) {
      err(`dispatch: publish failed: ${p.reason}`);
      return 1;
    }
    out(`published ${id}  ${p.pr}`);
    return 0;
  } finally {
    release(repo);
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    switch (opts.cmd) {
      case "run":
        return await cmdRun(opts);
      case "status":
        return cmdStatus();
      case "clean":
        return await cmdClean(opts);
      case "publish":
        // Locate private evidence independently of all retry PATH entries.
        return await withGitTools({ trustedGit: "/usr/bin/git", transportPath: "/usr/bin:/bin" }, () => cmdPublish(opts));
      default:
        throw new Usage("usage: dispatch run <id>... | --all [--parallel N] [--publish] | status | clean [<id>] | publish <id>");
    }
  } catch (e) {
    if (e instanceof Usage || e instanceof Interrupted || e?.message) {
      err(`dispatch: ${e.message}`);
      return e instanceof Usage || e instanceof ConfigError ? 2 : 1;
    }
    throw e;
  }
}

process.exitCode = await main();
