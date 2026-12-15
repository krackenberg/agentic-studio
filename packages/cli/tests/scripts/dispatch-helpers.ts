import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { ROOT, cleanEnv, git, put, scratch } from "./harness-helpers";

// Exercise the real executable snapshot against a known fixture toolchain.
// Scanning all of /usr/bin for each scratch dispatcher includes hundreds of
// unrelated programs and makes the full suite depend on the host installation.
const fixtureBin = scratch();
symlinkSync(process.execPath, join(fixtureBin, "node"));
// Apple's /usr/bin/git launches the selected developer tool on every call.
const gitProgram = process.platform === "darwin"
  ? spawnSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).stdout.trim()
  : "/usr/bin/git";
symlinkSync(gitProgram || "/usr/bin/git", join(fixtureBin, "git"));
for (const name of ["git-upload-pack", "git-receive-pack", "sh", "env", "python3",
  "cat", "chmod", "cp", "dirname", "grep", "ln", "mkdir", "mv", "rm", "sed", "sleep", "touch", "true", "false"]) {
  const file = ["/usr/bin", "/bin"].map(dir => join(dir, name)).find(existsSync);
  if (file) symlinkSync(file, join(fixtureBin, name));
}

export function dispatchEnv(extra: Record<string, string> = {}) {
  const base = fixtureBin;
  const hostPath = process.env.PATH;
  const path = extra.PATH && hostPath ? extra.PATH.replace(hostPath, base) : extra.PATH ?? base;
  return cleanEnv({ ...extra, PATH: path });
}

/** One attempt of the fake worker. Every field is optional; the worker does them in the order listed here. */
export interface Attempt {
  /** Files to write, relative to the worktree. */
  write?: Record<string, string>;
  /** Files to write by absolute path (used to simulate escapes). */
  writeAbs?: Record<string, string>;
  /** Files to delete, relative to the worktree. */
  remove?: string[];
  /** Symlinks to create: path -> target. */
  symlink?: Record<string, string>;
  /** git commands to run in the worktree, each an argument list. */
  git?: string[][];
  /** Content of .agent/result.md; null or absent means no result file. */
  result?: string | null;
  /** Writes the environment (JSON) to this absolute path. */
  printEnvTo?: string;
  /** Starts a child (same process group) that writes this marker after afterMs. */
  child?: { marker: string; afterMs: number; started?: string };
  /** Records a start and end marker with timestamps for overlap checks. With awaitStarts, the worker then waits (up to
   *  waitMs, default 60 s) until that many workers have started, so an overlap test does not depend on machine load. */
  span?: { dir: string; awaitStarts?: number; waitMs?: number };
  sleepMs?: number;
  exit?: number;
}

/** The fake worker: reads plans/<basename of cwd>.json, counts attempts, saves each prompt, and acts out the attempt. */
const WORKER = `
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const dir = process.argv[2];
const task = basename(process.cwd());
const planFile = join(dir, "plans", task + ".json");
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const countFile = join(dir, "plans", task + ".count");
const n = existsSync(countFile) ? Number(readFileSync(countFile, "utf8")) + 1 : 1;
writeFileSync(countFile, String(n));
const prompt = readFileSync(0, "utf8");
writeFileSync(join(dir, "plans", task + ".prompt" + n), prompt);
const a = plan[Math.min(n, plan.length) - 1] ?? {};
const put = (p, t) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, t); };
if (a.span) {
  mkdirSync(a.span.dir, { recursive: true });
  put(join(a.span.dir, task + ".start"), String(Date.now()));
  if (a.span.awaitStarts) {
    const { readdirSync } = await import("node:fs");
    const deadline = Date.now() + (a.span.waitMs ?? 60000);
    while (readdirSync(a.span.dir).filter((f) => f.endsWith(".start")).length < a.span.awaitStarts && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
if (a.printEnvTo) put(a.printEnvTo, JSON.stringify(process.env));
for (const [p, t] of Object.entries(a.write ?? {})) put(p, t);
for (const [p, t] of Object.entries(a.writeAbs ?? {})) put(p, t);
for (const p of a.remove ?? []) rmSync(p, { force: true });
for (const [p, t] of Object.entries(a.symlink ?? {})) { mkdirSync(dirname(p), { recursive: true }); symlinkSync(t, p); }
for (const g of a.git ?? []) spawnSync("git", g, { stdio: "ignore" });
if (a.child) {
  const child = "const fs = require('node:fs'); const [marker, delay, started] = process.argv.slice(1);" +
    "setTimeout(() => fs.writeFileSync(marker, ''), Number(delay)); if (started) fs.writeFileSync(started, '');";
  spawn(process.execPath, ["-e", child, a.child.marker, String(a.child.afterMs), a.child.started ?? ""], { stdio: "ignore" }).unref();
}
if (a.sleepMs) await new Promise((r) => setTimeout(r, a.sleepMs));
if (typeof a.result === "string") put(join(".agent", "result.md"), a.result);
if (a.span) put(join(a.span.dir, task + ".end"), String(Date.now()));
process.exitCode = a.exit ?? 0;
`;

/** The fake reviewer: plans/review-<task>.json = { exit, write?: {path: text}, git?: [[...]] }; default exit 0. */
const REVIEW = `
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
const dir = process.argv[2];
const task = process.env.DISPATCH_TASK;
const file = join(dir, "plans", "review-" + task + ".json");
const plan = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
writeFileSync(join(dir, "plans", "review-" + task + ".env"), JSON.stringify({ base: process.env.DISPATCH_BASE, args: process.argv.slice(3) }));
for (const [p, t] of Object.entries(plan.write ?? {})) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, t); }
for (const g of plan.git ?? []) spawnSync("git", g, { stdio: "ignore" });
if (plan.print) console.error(plan.print);
process.exitCode = plan.exit ?? 0;
`;

/** The stub gh: records argv, stdin and environment as one JSON line, prints a PR URL, fails when fakes/gh-fail exists. */
const GH = (directory: string) => `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = ${JSON.stringify(directory)};
const args = process.argv.slice(process.argv[2] === dir ? 3 : 2);
const stdin = readFileSync(0, "utf8");
if (args[0] === "pr" && args[1] === "view") {
  appendFileSync(join(dir, "gh-views.jsonl"), JSON.stringify(args) + "\\n");
  const calls = readFileSync(join(dir, "gh-calls.jsonl"), "utf8").trim().split("\\n");
  const create = JSON.parse(calls.at(-1)).argv;
  const { execFileSync } = await import("node:child_process");
  const sha = flag => execFileSync("git", ["--git-dir", process.env.FIXTURE_PR_REPO ?? join(dir, "../origin.git"), "rev-parse",
    "refs/heads/" + create[create.indexOf(flag) + 1].split(":").at(-1)], { encoding: "utf8" }).trim();
  const details = { state: "OPEN", isDraft: true, headRefOid: sha("--head"), baseRefOid: sha("--base") };
  console.log(JSON.stringify({ ...details, ...JSON.parse(process.env.FIXTURE_PR_FIELDS ?? "{}") }));
  process.exit(0);
}
if (args[0] === "api") {
  const [hostFlag, host, endpoint, filterFlag, filter] = args.slice(1);
  if (endpoint === "repos/team/fixture/git/ref/heads/main" && filter === ".object.sha") {
    const { execFileSync } = await import("node:child_process");
    console.log(process.env.FIXTURE_API_BASE ?? execFileSync("git", ["--git-dir", join(dir, "../origin.git"), "rev-parse", "refs/heads/main"], { encoding: "utf8" }).trim());
    process.exit(0);
  }
  const match = /^repos\\/team\\/fixture\\/compare\\/([0-9a-f]{40})\\.\\.\\.(agent\\/[a-z0-9-]+)$/.exec(decodeURIComponent(endpoint));
  if (hostFlag !== "--hostname" || !["forge.example", "github.com"].includes(host) || !match || filterFlag !== "--jq" ||
      filter !== 'select(.status == "identical") | .merge_base_commit.sha') process.exit(1);
  const { execFileSync } = await import("node:child_process");
  const observed = process.env.FIXTURE_API_TIP ?? execFileSync("git", ["--git-dir", join(dir, "../origin.git"), "rev-parse", "refs/heads/" + match[2]], { encoding: "utf8" }).trim();
  if (observed === match[1]) console.log(observed);
  process.exit(0);
}
appendFileSync(join(dir, "gh-calls.jsonl"), JSON.stringify({ argv: args, stdin, env: process.env, cwd: process.cwd() }) + "\\n");
if (existsSync(join(dir, "gh-fail"))) { console.error("gh: simulated failure"); process.exit(1); }
const repoIndex = process.argv.indexOf("--repo");
const repository = (repoIndex > 0 ? process.argv[repoIndex + 1] : process.env.GH_REPO) || "forge.example/team/fixture";
console.log("https://" + (repository.split("/").length === 2 ? "github.com/" : "") + repository + "/pull/1");
`;

export const GATE_STEPS = [
  {
    name: "flagcheck",
    command: [
      "node",
      "-e",
      "const fs=require('fs');if(fs.existsSync('src/bad.txt')){console.error('bad.txt: '+fs.readFileSync('src/bad.txt','utf8'));process.exitCode=1}",
    ],
    timeoutSeconds: 20,
  },
];

export interface FixtureOptions {
  config?: Record<string, unknown>;
  gateSteps?: unknown;
  /** Skip creating the bare origin. */
  noOrigin?: boolean;
}

export const read = (p: string) => readFileSync(p, "utf8");

/** Task front matter as text. `fm` entries become `key: value` lines (non-strings are JSON). */
export function taskText(fm: Record<string, unknown>, body = "Do the thing."): string {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  return `---\n${lines.join("\n")}\n---\n${body}\n`;
}

export function fixture(opts: FixtureOptions = {}) {
  const root = scratch();
  const repo = join(root, "repo");
  const origin = join(root, "origin.git");
  const fakes = join(root, "fakes");
  const worktrees = join(root, "worktrees");
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(fakes, "plans"), { recursive: true });

  put(fakes, "worker.mjs", WORKER);
  put(fakes, "review.mjs", REVIEW);
  put(fakes, "gh.mjs", GH(fakes));

  // Dispatcher under test, copied from the real tree (missing files simply make the dispatcher fail to start).
  const copyDir = (rel: string) => {
    const src = join(ROOT, rel);
    if (!existsSync(src)) return;
    for (const f of readdirSync(src)) {
      mkdirSync(join(repo, rel), { recursive: true });
      copyFileSync(join(src, f), join(repo, rel, f));
    }
  };
  for (const rel of ["scripts/dispatch.mjs", "scripts/gate.mjs"]) {
    if (existsSync(join(ROOT, rel))) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      copyFileSync(join(ROOT, rel), join(repo, rel));
    }
  }
  copyDir("scripts/lib");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  copyFileSync(join(ROOT, ".claude/settings.json"), join(repo, ".claude/settings.json"));

  put(repo, "gate.steps.json", JSON.stringify(opts.gateSteps ?? GATE_STEPS));
  put(repo, ".gitignore", ".harness/\n/.agent/\n");
  put(repo, "AGENTS.md", "# AGENTS\nRead docs/.\n");
  put(repo, "src/keep.txt", "keep\n");
  put(repo, "specs/demo/REQUIREMENTS.md", "# Demo\n\n## REQ-DEMO-001 first   [confirmed]\nx\n\n## REQ-DEMO-002 second   [confirmed]\ny\n");

  const config = {
    worktreeRoot: "../worktrees",
    remote: "origin",
    worker: { model: "model-a", command: ["node", join(fakes, "worker.mjs"), fakes] },
    workerEnv: ["ANTHROPIC_API_KEY"],
    gate: { timeoutMinutes: 30 },
    review: { model: "model-b", command: ["node", join(fakes, "review.mjs"), fakes, "{base}", "{task}"], timeoutMinutes: 30 },
    gh: ["node", join(fakes, "gh.mjs")],
    commit: { trailers: ["Co-Authored-By: Test <test@example.test>"], author: { name: "Dispatcher", email: "dispatch@example.test" } },
    ...(opts.config ?? {}),
  };
  put(repo, "dispatch.config.json", JSON.stringify(config, null, 2));

  git(repo, "init", "-q", "-b", "main");
  // Keep automatic maintenance from rewriting info/refs during a shared-state assertion.
  git(repo, "config", "maintenance.auto", "false");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "initial");
  if (!opts.noOrigin) {
    spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: cleanEnv() });
    // Exercise host/owner/repo selection with real Git transport and a private local bare repository.
    const ssh = join(fakes, "local-ssh");
    put(fakes, "local-ssh", `#!/bin/sh
for command; do :; done
case "$command" in
  "git-upload-pack '/team/fixture.git'") exec git-upload-pack "${origin}" ;;
  "git-receive-pack '/team/fixture.git'") exec git-receive-pack "${origin}" ;;
  *) exit 1 ;;
esac
`, 0o755);
    git(repo, "config", "core.sshCommand", ssh);
    git(repo, "config", "ssh.variant", "ssh");
    git(repo, "remote", "add", "origin", "ssh://git@forge.example/team/fixture.git");
    git(repo, "push", "-q", "origin", "main");
  }

  const f = {
    root,
    repo,
    origin,
    fakes,
    worktrees,
    wt: (id: string) => join(worktrees, id),
    /** Writes tasks/<id>.md and commits it, so the task exists in the base. */
    task(id: string, fm: Record<string, unknown> = {}, body?: string) {
      const full = { id, requirements: ["REQ-DEMO-001"], allowedPaths: ["src/**"], ...fm };
      put(repo, `tasks/${id}.md`, taskText(full, body));
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", `task ${id}`);
    },
    /** Raw task text, committed. */
    rawTask(id: string, text: string) {
      put(repo, `tasks/${id}.md`, text);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", `task ${id}`);
    },
    plan(id: string, attempts: Attempt[]) {
      put(fakes, `plans/${id}.json`, JSON.stringify(attempts));
    },
    reviewPlan(id: string, plan: Record<string, unknown>) {
      put(fakes, `plans/review-${id}.json`, JSON.stringify(plan));
    },
    attempts: (id: string) => (existsSync(join(fakes, "plans", `${id}.count`)) ? Number(read(join(fakes, "plans", `${id}.count`))) : 0),
    prompt: (id: string, n: number) => read(join(fakes, "plans", `${id}.prompt${n}`)),
    ghCalls: () =>
      existsSync(join(fakes, "gh-calls.jsonl"))
        ? read(join(fakes, "gh-calls.jsonl")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [],
    ledger(): Array<Record<string, any>> {
      const p = join(repo, ".harness", "runs.jsonl");
      return existsSync(p) ? read(p).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    },
    outcome: (id: string) => [...f.ledger()].reverse().find((l) => l.task === id)?.outcome as string | undefined,
    run(args: string[], env: Record<string, string> = {}, input?: string) {
      const r = spawnSync("node", ["scripts/dispatch.mjs", ...args], {
        cwd: repo,
        encoding: "utf8",
        env: dispatchEnv({ DISPATCH_TIMEOUT_UNIT_MS: "1000", ...env }),
        input,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 120_000,
      });
      return { code: r.status, signal: r.signal, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? ""), out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
    /** Starts the dispatcher without waiting (for signal and lock tests). */
    start(args: string[], env: Record<string, string> = {}) {
      return spawn("node", ["scripts/dispatch.mjs", ...args], {
        cwd: repo,
        env: dispatchEnv({ DISPATCH_TIMEOUT_UNIT_MS: "1000", ...env }),
        stdio: ["ignore", "pipe", "pipe"],
      });
    },
    git: (...args: string[]) => git(repo, ...args),
    head: () => git(repo, "rev-parse", "HEAD").stdout.trim(),
    worktreeList: () => git(repo, "worktree", "list", "--porcelain").stdout,
    branches: () => git(repo, "branch", "--list", "agent/*").stdout.trim(),
    remoteRefs: () => spawnSync("git", ["ls-remote", "--heads", origin], { encoding: "utf8", env: cleanEnv() }).stdout,
    setConfig(patch: Record<string, unknown>) {
      const cur = JSON.parse(read(join(repo, "dispatch.config.json")));
      put(repo, "dispatch.config.json", JSON.stringify({ ...cur, ...patch }, null, 2));
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "config");
    },
  };
  return f;
}

/** Resolves when a started dispatcher has exited (also when it already had). */
export const waitExit = (p: { exitCode: number | null; once: (e: "exit", cb: () => void) => unknown }) =>
  new Promise<void>((res) => {
    if (p.exitCode !== null) res();
    else p.once("exit", () => res());
  });

export const done = (summary = "did it") => `STATUS: done\nSUMMARY: ${summary}\n`;
export const mainStatus = (f: ReturnType<typeof fixture>) => f.git("status", "--porcelain").stdout;
export const chmodX = (p: string) => chmodSync(p, 0o755);
export { dirname, writeFileSync };
