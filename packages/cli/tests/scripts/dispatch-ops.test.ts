import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { done, fixture, GATE_STEPS, waitExit } from "./dispatch-helpers";
import { ROOT } from "./harness-helpers";

const T = { timeout: 120_000 };
const ok = { write: { "src/new.txt": "x\n" } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("gate, setup and commit side effects", () => {
  it("@req REQ-BG-005 fails when the gate rewrites an allowed file or adds one outside allowedPaths", T, () => {
    for (const code of ["require('fs').writeFileSync('src/new.txt','changed by gate')", "require('fs').writeFileSync('outside.txt','x')"]) {
      const f = fixture({ gateSteps: [{ name: "writer", command: ["node", "-e", code], timeoutSeconds: 20 }] });
      f.task("t1");
      f.plan("t1", [{ ...ok, result: done() }]);
      f.run(["run", "t1"]);
      expect(f.outcome("t1")).toBe("failed");
      expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/gate modified worktree/);
    }
  });

  it("@req REQ-BG-002 fails a task whose setup rewrites a tracked file", T, () => {
    const f = fixture({ config: { setup: ["node", "-e", "require('fs').writeFileSync('src/keep.txt','rewritten')"] } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/setup changed files/);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-005 fails with reason commit when a pre-commit hook rejects the dispatcher's commit", T, () => {
    const f = fixture();
    const hooks = join(f.root, "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho hook says no >&2\nexit 1\n");
    chmodSync(join(hooks, "pre-commit"), 0o755);
    f.task("t1"); // commit the task before the hook exists, so the hook runs only for the dispatcher's commit
    f.git("config", "core.hooksPath", hooks);
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/commit/);
  });

  it("@req REQ-BG-012 fails when the commit's pre-commit hook writes into the shared hooks directory", T, () => {
    const f = fixture();
    const hooks = join(f.root, "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh\necho x > ${JSON.stringify(join(f.repo, ".git/hooks/x"))}\nexit 0\n`);
    chmodSync(join(hooks, "pre-commit"), 0o755);
    f.task("t1"); // commit the task before the hook exists, so the hook runs only for the dispatcher's commit
    f.git("config", "core.hooksPath", hooks);
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/hooks|git/i);
  });
});

describe("concurrency", () => {
  // awaitStarts: a worker waits until that many workers have started (60 s at most), so with --parallel N the first N are
  // provably alive at the same time however slowly the dispatcher creates worktrees under load. A dispatcher that ran them
  // one at a time would still show an overlap of 1 (each waits out the deadline alone), so the cap tests keep their teeth.
  const spanFor = (f: ReturnType<typeof fixture>, id: string, dir: string, awaitStarts?: number) => ({
    write: { [`src/${id}.txt`]: "x\n" },
    span: { dir, ...(awaitStarts ? { awaitStarts, waitMs: 20000 } : {}) },
    sleepMs: 1200,
    result: done(),
  });
  const times = (dir: string, id: string) => ({
    start: Number(readFileSync(join(dir, `${id}.start`), "utf8")),
    end: Number(readFileSync(join(dir, `${id}.end`), "utf8")),
  });
  const maxOverlap = (dir: string, ids: string[]) => {
    const ev: Array<[number, number]> = [];
    for (const id of ids) {
      const t = times(dir, id);
      ev.push([t.start, 1], [t.end, -1]);
    }
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = 0;
    let max = 0;
    for (const [, d] of ev) {
      cur += d;
      max = Math.max(max, cur);
    }
    return max;
  };

  it("@req REQ-BG-008 runs one task at a time by default", T, () => {
    const f = fixture();
    const dir = join(f.root, "spans");
    const ids = ["c1", "c2", "c3"];
    for (const id of ids) {
      f.task(id);
      f.plan(id, [spanFor(f, id, dir)]);
    }
    expect(f.run(["run", ...ids]).code).toBe(0);
    expect(maxOverlap(dir, ids)).toBe(1);
  });

  it("@req REQ-BG-008 runs at most N tasks at once with --parallel N and finishes them all", T, () => {
    const f = fixture();
    const dir = join(f.root, "spans");
    const ids = ["c1", "c2", "c3"];
    for (const id of ids) {
      f.task(id);
      f.plan(id, [spanFor(f, id, dir, 2)]);
    }
    const r = f.run(["run", ...ids, "--parallel", "2"]);
    expect(r.code, r.out).toBe(0);
    expect(maxOverlap(dir, ids)).toBe(2);
    for (const id of ids) expect(f.outcome(id)).toBe("ready");
  });

  it("@req REQ-BG-008 reports no git lock failure with --parallel 4 and four tasks", T, () => {
    const f = fixture();
    const ids = ["d1", "d2", "d3", "d4"];
    for (const id of ids) {
      f.task(id);
      f.plan(id, [{ write: { [`src/${id}.txt`]: "x\n" }, result: done() }]);
    }
    const r = f.run(["run", ...ids, "--parallel", "4"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/\.lock|index\.lock|Unable to create/i);
    for (const id of ids) expect(f.outcome(id)).toBe("ready");
  });

  for (const bad of ["0", "5", "x", "-1", "2.5"]) {
    it(`@req REQ-BG-008 treats --parallel ${bad} as a usage error`, T, () => {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [{ ...ok, result: done() }]);
      const r = f.run(["run", "t1", "--parallel", bad]);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/parallel/i);
      expect(f.attempts("t1")).toBe(0);
    });
  }

  it("@req REQ-BG-008 skips a task whose dependency failed, and runs one whose dependency is ready", T, () => {
    const f = fixture();
    f.task("bad", {});
    f.task("good", {});
    f.task("after-bad", { dependsOn: ["bad"] });
    f.task("after-good", { dependsOn: ["good"] });
    f.plan("bad", [{ ...ok, result: "STATUS: failed\nSUMMARY: no\n" }]);
    f.plan("good", [{ write: { "src/good.txt": "1" }, result: done() }]);
    f.plan("after-bad", [{ write: { "src/ab.txt": "1" }, result: done() }]);
    f.plan("after-good", [{ write: { "src/ag.txt": "1" }, result: done() }]);
    const r = f.run(["run", "--all"]);
    expect(r.code).not.toBe(0);
    expect(f.outcome("after-bad")).toBe("skipped");
    expect(f.ledger().find((l) => l.task === "after-bad")?.reason).toContain("bad");
    expect(f.attempts("after-bad")).toBe(0);
    expect(f.outcome("after-good")).toBe("ready");
    expect(f.outcome("good")).toBe("ready");
  });

  it("@req REQ-BG-008 orders dependencies first in run --all and lets a failure leave a sibling ready", T, () => {
    const f = fixture();
    f.task("aaa", { dependsOn: ["zzz"] });
    f.task("zzz");
    f.task("sib");
    f.plan("aaa", [{ write: { "src/aaa.txt": "1" }, result: done() }]);
    f.plan("zzz", [{ write: { "src/zzz.txt": "1" }, result: done() }]);
    f.plan("sib", [{ result: "STATUS: failed\nSUMMARY: no\n" }]);
    f.run(["run", "--all"]);
    const order = f.ledger().map((l) => l.task);
    expect(order.indexOf("zzz")).toBeLessThan(order.indexOf("aaa"));
    expect(f.outcome("aaa")).toBe("ready");
    expect(f.outcome("sib")).toBe("failed");
  });

  it("@req REQ-BG-008 does not skip a task whose dependency is publish-failed", T, () => {
    const f = fixture();
    f.task("a1");
    f.task("b1", { dependsOn: ["a1"] });
    f.plan("a1", [{ write: { "src/a1.txt": "1" }, result: done() }]);
    f.plan("b1", [{ write: { "src/b1.txt": "1" }, result: done() }]);
    f.git("push", "-q", "origin", "main");
    writeFileSync(join(f.fakes, "gh-fail"), "");
    f.run(["run", "a1", "--publish"]);
    expect(f.outcome("a1")).toBe("publish-failed");
    f.run(["run", "b1"]);
    expect(f.outcome("b1")).toBe("ready");
  });

  it("@req REQ-BG-008 refuses a dependency cycle and an unknown dependency", T, () => {
    const f = fixture();
    f.task("c1", { dependsOn: ["c2"] });
    f.task("c2", { dependsOn: ["c1"] });
    f.plan("c1", [{ ...ok, result: done() }]);
    f.plan("c2", [{ ...ok, result: done() }]);
    const r = f.run(["run", "--all"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/cycle/i);
    expect(f.attempts("c1") + f.attempts("c2")).toBe(0);

    const g = fixture();
    g.task("u1", { dependsOn: ["ghost"] });
    g.plan("u1", [{ ...ok, result: done() }]);
    const r2 = g.run(["run", "--all"]);
    expect(r2.code).not.toBe(0);
    expect(r2.out).toMatch(/ghost/);
    expect(g.attempts("u1")).toBe(0);
  });
});

describe("ledger and status", () => {
  it("@req REQ-BG-009 records one structured line per task with its outcome and the run base", T, () => {
    const f = fixture();
    f.task("t-ok");
    f.task("t-ask");
    f.task("t-fail");
    f.plan("t-ok", [{ write: { "src/a.txt": "1" }, result: done("all good") }]);
    f.plan("t-ask", [{ write: { "src/b.txt": "1" }, result: "STATUS: needs-input\nQUESTION: which one?\n" }]);
    f.plan("t-fail", [{ write: { "src/c.txt": "1" }, result: "STATUS: failed\nSUMMARY: nope\n" }]);
    const base = f.head();
    f.run(["run", "--all"]);
    const lines = f.ledger();
    expect(lines).toHaveLength(3);
    const by = Object.fromEntries(lines.map((l) => [l.task, l]));
    expect(by["t-ok"].outcome).toBe("ready");
    expect(by["t-ask"].outcome).toBe("needs-input");
    expect(by["t-ask"].question).toBe("which one?");
    expect(by["t-fail"].outcome).toBe("failed");
    for (const l of lines) {
      expect(Number.isNaN(Date.parse(l.ts))).toBe(false);
      expect(typeof l.durationMs).toBe("number");
      expect(l.iterations).toBe(1);
      expect(l.base).toBe(base);
      expect(l.branch).toBe(`agent/${l.task}`);
    }
    expect(by["t-ok"].summary).toBe("all good");
    expect(by["t-ok"].tip).toMatch(/^[0-9a-f]{40}$/);
    expect(by["t-ok"].requirements).toEqual(["REQ-DEMO-001"]);
    expect(by["t-ok"].gate).toBe("pass");
    expect(by["t-ok"].review).toBe("pass");
  });

  it("@req REQ-BG-009 writes four parseable lines for a parallel run of four tasks", T, () => {
    const f = fixture();
    const ids = ["p1", "p2", "p3", "p4"];
    for (const id of ids) {
      f.task(id);
      f.plan(id, [{ write: { [`src/${id}.txt`]: "x" }, result: done() }]);
    }
    f.run(["run", ...ids, "--parallel", "4"]);
    const raw = readFileSync(join(f.repo, ".harness/runs.jsonl"), "utf8").trim().split("\n");
    expect(raw).toHaveLength(4);
    for (const l of raw) expect(() => JSON.parse(l)).not.toThrow();
  });

  it("@req REQ-BG-009 lists tasks that need a person before the rest, with the question and worktree path", T, () => {
    const f = fixture();
    f.task("a-ready");
    f.task("b-ask");
    f.plan("a-ready", [{ write: { "src/a.txt": "1" }, result: done() }]);
    f.plan("b-ask", [{ write: { "src/b.txt": "1" }, result: "STATUS: needs-input\nQUESTION: which one?\n" }]);
    f.run(["run", "a-ready", "b-ask"]);
    const s = f.run(["status"]);
    expect(s.code).toBe(0);
    expect(s.stdout.indexOf("b-ask")).toBeGreaterThanOrEqual(0);
    expect(s.stdout.indexOf("b-ask")).toBeLessThan(s.stdout.indexOf("a-ready"));
    expect(s.stdout).toContain("which one?");
    expect(s.stdout).toContain(f.wt("b-ask"));
  });

  it("@req REQ-BG-009 shows the latest line per task and skips corrupted lines", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: "STATUS: failed\nSUMMARY: first\n" }]);
    f.run(["run", "t1"]);
    const p = join(f.repo, ".harness/runs.jsonl");
    writeFileSync(p, `${readFileSync(p, "utf8")}{not json\n`);
    f.run(["clean", "t1"]);
    f.plan("t1", [{ write: { "src/new.txt": "x" }, result: done() }]);
    rmSync(join(f.fakes, "plans/t1.count"));
    f.run(["run", "t1"]);
    const s = f.run(["status"]);
    expect(s.code).toBe(0);
    expect(s.stdout).toMatch(/t1[^\n]*ready/);
    expect(s.stdout).not.toMatch(/t1[^\n]*failed/);
  });

  it("@req REQ-BG-009 does not change the exit code when the ledger cannot be written", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    mkdirSync(join(f.repo, ".harness/runs.jsonl"), { recursive: true }); // a directory where the file should be
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
  });

  it("@req REQ-BG-009 redacts secrets of 8 or more characters and leaves short values alone", T, () => {
    const f = fixture({
      gateSteps: [
        {
          name: "leaky",
          command: ["node", "-e", "if(require('fs').existsSync('src/bad.txt')){console.error('key is '+process.env.ANTHROPIC_API_KEY);process.exitCode=1}"],
          timeoutSeconds: 20,
        },
      ],
    });
    f.task("t1", { maxIterations: 1 });
    f.task("t2");
    f.plan("t1", [{ write: { "src/bad.txt": "x", "src/a.txt": "1" }, result: "STATUS: failed\nSUMMARY: leaked sk-live-123456789 here\n" }]);
    f.plan("t2", [{ write: { "src/b.txt": "1" }, result: "STATUS: failed\nSUMMARY: short abc kept\n" }]);
    f.run(["run", "t1"], { ANTHROPIC_API_KEY: "sk-live-123456789" });
    const raw = readFileSync(join(f.repo, ".harness/runs.jsonl"), "utf8");
    expect(raw).not.toContain("sk-live-123456789");
    expect(raw).toContain("[redacted]");
    expect(f.run(["status"], { ANTHROPIC_API_KEY: "sk-live-123456789" }).stdout).not.toContain("sk-live-123456789");
    f.run(["run", "t2"], { ANTHROPIC_API_KEY: "abc" });
    expect(readFileSync(join(f.repo, ".harness/runs.jsonl"), "utf8")).toContain("abc kept");
  });

  it("@req REQ-BG-009 removes ANSI and control characters but keeps newlines from status output", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: "STATUS: needs-input\nQUESTION: \u001b[31mred\u001b[0m question\u0007 here\n" }]);
    f.run(["run", "t1"]);
    const s = f.run(["status"]);
    expect(s.stdout).not.toContain("\u001b");
    expect(s.stdout).not.toContain("\u0007");
    expect(s.stdout).toContain("question");
  });

  it("@req REQ-BG-009 caps free-text fields at 2000 characters", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: `STATUS: failed\nSUMMARY: ${"y".repeat(5000)}\n` }]);
    f.run(["run", "t1"]);
    expect(String(f.ledger().find((l) => l.task === "t1")?.reason ?? "").length).toBeLessThanOrEqual(2100);
  });
});

describe("worker permission profile", () => {
  const read = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
  const worker = () => read(".claude/worker-settings.json");
  const main = () => read(".claude/settings.json");

  it("@req REQ-BG-010 denies publishing, secret reads and harness edits for the worker", () => {
    const deny: string[] = worker().permissions?.deny ?? [];
    for (const needed of [
      "Bash(git push*)",
      "Bash(gh *)",
      "Bash(git remote*)",
      "Bash(git config*)",
      "Bash(git reset --hard*)",
      "Read(./.env)",
      "Read(./.env.*)",
      "Read(~/.ssh/**)",
      "Read(~/.config/gh/**)",
      "Read(./**/*.pem)",
      "Edit(./tasks/**)",
      "Edit(./dispatch.config.json)",
    ]) {
      expect(deny, needed).toContain(needed);
    }
    expect(deny.some((d) => /git push.*(--force|-f)/.test(d) || d === "Bash(git push*)")).toBe(true);
  });

  it("@req REQ-BG-010 gives the worker every Edit deny of the main settings, and registers the Bash guard", () => {
    const edits = (j: { permissions?: { deny?: string[] } }) => (j.permissions?.deny ?? []).filter((d) => d.startsWith("Edit("));
    const workerEdits = new Set(edits(worker()));
    for (const e of edits(main())) expect(workerEdits.has(e), e).toBe(true);
    const pre = worker().hooks?.PreToolUse ?? [];
    expect(JSON.stringify(pre)).toContain("scripts/hooks/guard-bash.mjs");
  });

  it("@req REQ-BG-010 locks the dispatcher against edits in an interactive session and leaves tasks editable", () => {
    const deny: string[] = main().permissions?.deny ?? [];
    for (const e of ["Edit(./scripts/dispatch.mjs)", "Edit(./scripts/lib/**)", "Edit(./dispatch.config.json)", "Edit(./.claude/worker-settings.json)"]) {
      expect(deny, e).toContain(e);
    }
    expect(deny.some((d) => d.includes("tasks"))).toBe(false);
  });

  it("@req REQ-BG-010 points the shipped default worker command at the profile", () => {
    const cfg = read("templates/level-7/dispatch.config.json");
    expect(JSON.stringify(cfg.worker.command)).toContain(".claude/worker-settings.json");
  });
});

describe("cleanup, locking and interruption", () => {
  it("@req REQ-BG-011 clean removes worktrees and agent branches only", T, () => {
    const f = fixture();
    f.task("t1");
    f.task("t2");
    f.plan("t1", [{ write: { "src/a.txt": "1" }, result: done() }]);
    f.plan("t2", [{ write: { "src/b.txt": "1" }, result: done() }]);
    f.git("branch", "keep-me");
    f.run(["run", "t1", "t2"]);
    expect(existsSync(f.wt("t1"))).toBe(true);
    const r = f.run(["clean", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(f.wt("t1"))).toBe(false);
    expect(existsSync(f.wt("t2"))).toBe(true);
    expect(f.branches()).not.toContain("agent/t1");
    expect(f.branches()).toContain("agent/t2");
    expect(f.run(["clean"]).code).toBe(0);
    expect(f.worktreeList().split("worktree ").length - 1).toBe(1);
    expect(f.branches()).toBe("");
    expect(f.git("branch", "--list", "keep-me").stdout).toContain("keep-me");
    expect(f.remoteRefs()).not.toContain("agent/");
  });

  it("@req REQ-BG-011 refuses a second run while the first is alive and takes over a dead lock", T, async () => {
    const f = fixture();
    f.task("t1");
    f.task("t2");
    f.plan("t1", [{ write: { "src/a.txt": "1" }, sleepMs: 5000, result: done() }]);
    f.plan("t2", [{ write: { "src/b.txt": "1" }, result: done() }]);
    const first = f.start(["run", "t1"]);
    await sleep(1500);
    const second = f.run(["run", "t2"]);
    expect(second.code).not.toBe(0);
    expect(second.out).toMatch(/lock|running|pid/i);
    expect(f.run(["clean"]).code).not.toBe(0);
    expect(f.run(["status"]).code).toBe(0);
    await waitExit(first);
    expect(existsSync(join(f.repo, ".harness/dispatch.lock"))).toBe(false);

    writeFileSync(join(f.repo, ".harness/dispatch.lock"), "99999999\n");
    const third = f.run(["run", "t2"]);
    expect(third.code, third.out).toBe(0);
  });

  it("@req REQ-BG-011 fails the task and leaves no partial branch when worktree creation fails", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    // A stale registration: git still lists the path, but the directory is gone and the branch name is free.
    mkdirSync(f.worktrees, { recursive: true });
    f.git("worktree", "add", "-q", "-b", "stale-branch", f.wt("t1"));
    rmSync(f.wt("t1"), { recursive: true, force: true });
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.branches()).not.toContain("agent/t1");
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-011 leaves no lock files, lock or running processes after a normal run", T, async () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    const find = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? find(join(dir, e.name)) : e.name.endsWith(".lock") ? [join(dir, e.name)] : []));
    expect(find(join(f.repo, ".git"))).toEqual([]);
    expect(existsSync(join(f.repo, ".harness/dispatch.lock"))).toBe(false);
  });

  it("@req REQ-BG-011 on SIGTERM kills the worker, records interrupted and releases the lock", T, async () => {
    const f = fixture();
    f.task("t1");
    f.task("t2");
    const marker = join(f.root, "child-ran");
    const started = join(f.root, "child-started");
    f.plan("t1", [{ write: { "src/a.txt": "1" }, sleepMs: 30_000, child: { marker, afterMs: 4000, started }, result: done() }]);
    f.plan("t2", [{ write: { "src/b.txt": "1" }, result: done() }]);
    const p = f.start(["run", "t1", "t2"]);
    const exited = waitExit(p);
    try {
      await expect.poll(() => existsSync(started), { timeout: 60_000 }).toBe(true);
    } finally {
      p.kill("SIGTERM");
      await exited;
    }
    await sleep(5000);
    expect(existsSync(marker)).toBe(false);
    const lines = f.ledger();
    expect(lines.find((l) => l.task === "t1")?.outcome).toBe("failed");
    expect(lines.find((l) => l.task === "t1")?.reason).toMatch(/interrupted/);
    expect(lines.find((l) => l.task === "t2")?.outcome).toBe("skipped");
    expect(lines.find((l) => l.task === "t2")?.reason).toMatch(/interrupted/);
    expect(existsSync(f.wt("t1"))).toBe(true);
    expect(existsSync(join(f.repo, ".harness/dispatch.lock"))).toBe(false);
  });
});

export { GATE_STEPS };
