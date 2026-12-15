import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { done, fixture, taskText } from "./dispatch-helpers";

const T = { timeout: 90_000 };
const ok = { write: { "src/new.txt": "x\n" } };
const KEY = "sk-live-123456789";
const reason = (f: ReturnType<typeof fixture>, id = "t1") => String([...f.ledger()].reverse().find((l) => l.task === id)?.reason ?? "");

describe("task validation, more cases", () => {
  for (const [label, paths] of [
    ["vitest.config.ts", ["vitest.config.ts"]],
    ["vitest.*", ["vitest.*"]],
    [".git/config", [".git/config"]],
    ["the review scripts", ["scripts/review-*.mjs"]],
  ] as const) {
    it(`@req REQ-BG-001 refuses allowedPaths ${label} as protected or wildcard`, T, () => {
      const f = fixture();
      f.rawTask("t1", taskText({ id: "t1", requirements: ["REQ-DEMO-001"], allowedPaths: [...paths] }));
      const r = f.run(["run", "t1"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/protected|wildcard/);
      expect(f.outcome("t1")).toBe("refused");
    });
  }

  it("@req REQ-BG-001 defaults timeoutMinutes to 30 (a 30-unit timeout kills a 40 s worker only after about 30 s)", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, sleepMs: 33_000, result: done() }]);
    const t0 = Date.now();
    f.run(["run", "t1"]);
    const took = Date.now() - t0;
    expect(reason(f)).toMatch(/timeout/);
    expect(reason(f)).toContain("30 minute");
    expect(took).toBeGreaterThan(28_000);
  });
});

describe("timeouts and results, more cases", () => {
  it("@req REQ-BG-004 fails a hanging setup, naming it, without starting the worker", T, () => {
    const f = fixture({ config: { setup: { command: ["node", "-e", "setTimeout(()=>{}, 60000)"], timeoutMinutes: 1 } } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(reason(f)).toMatch(/setup timeout/);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-003 treats a result file that is not a regular file as incomplete", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, symlink: { ".agent/result.md": "/etc/hostname" } }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("incomplete");
    expect(reason(f)).toMatch(/not a regular file/);
  });

  it("@req REQ-BG-009 keeps a planted secret out of the gate tail fed to the next attempt and out of the ledger", T, () => {
    const f = fixture({
      gateSteps: [{ name: "leaky", command: ["node", "-e", "if(require('fs').existsSync('src/bad.txt')){console.error('key is '+process.env.ANTHROPIC_API_KEY+' \\u001b[31mred');process.exitCode=1}"], timeoutSeconds: 20 }],
    });
    f.task("t1");
    f.plan("t1", [
      { write: { "src/bad.txt": "x", "src/a.txt": "1" }, result: done() },
      { remove: ["src/bad.txt"], write: { "src/a.txt": "2" }, result: done("fixed") },
    ]);
    const r = f.run(["run", "t1"], { ANTHROPIC_API_KEY: KEY });
    expect(r.code, r.out).toBe(0);
    const p2 = f.prompt("t1", 2);
    expect(p2).toContain("key is [redacted]");
    expect(p2).not.toContain(KEY);
    expect(p2).not.toContain("\u001b");
    expect(readFileSync(join(f.repo, ".harness/runs.jsonl"), "utf8")).not.toContain(KEY);
  });

  it("@req REQ-BG-009 removes C1 control and bidi characters from status output", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: "STATUS: needs-input\nQUESTION: a\u009b31mb ‮evil‬ c\n" }]);
    f.run(["run", "t1"]);
    const out = f.run(["status"]).stdout;
    for (const ch of ["\u009b", "‮", "‬"]) expect(out).not.toContain(ch);
    expect(out).toContain("evil");
  });
});

describe("independence and git state, more cases", () => {
  it("@req REQ-BG-006 runs the reviewer after the gate, on a committed tree, with a HOME the worker never touched", T, () => {
    const f = fixture();
    const seen = join(f.root, "review-seen.json");
    const gateRan = join(f.root, "gate-ran");
    writeFileSync(
      join(f.repo, "gate.steps.json"),
      JSON.stringify([{ name: "mark", command: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(gateRan)},'1')`], timeoutSeconds: 20 }]),
    );
    f.git("commit", "-qam", "gate");
    const script = `const fs=require('fs'),cp=require('child_process');
      fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
        gate: fs.existsSync(${JSON.stringify(gateRan)}),
        status: cp.execSync('git status --porcelain').toString(),
        subject: cp.execSync('git log -1 --format=%s').toString().trim(),
        homeFiles: fs.existsSync(process.env.HOME) ? fs.readdirSync(process.env.HOME) : [],
        home: process.env.HOME }));`;
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({ review: { ...cfg.review, command: ["node", "-e", script] } });
    f.task("t1");
    const planted = join(f.worktrees, ".homes", "t1", "planted.txt");
    f.plan("t1", [{ ...ok, writeAbs: { [planted]: "planted" }, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    const s = JSON.parse(readFileSync(seen, "utf8"));
    expect(s.gate).toBe(true);
    expect(s.status).toBe("");
    expect(s.subject).toBe("agent(t1): task complete");
    expect(s.homeFiles).not.toContain("planted.txt");
    expect(s.home).not.toBe(join(f.worktrees, ".homes", "t1"));
  });

  it("@req REQ-BG-012 puts a tampered shared git config back and fails the task", T, () => {
    const f = fixture();
    f.task("t1");
    const cfgPath = join(f.repo, ".git/config");
    const original = readFileSync(cfgPath, "utf8");
    f.plan("t1", [{ ...ok, writeAbs: { [cfgPath]: `${original}[core]\n\tfsmonitor = /bin/false\n` }, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(reason(f)).toContain("config");
    expect(readFileSync(cfgPath, "utf8")).toBe(original);
  });

  it("@req REQ-BG-012 fails a worker that creates a branch or tag outside agent/<id>", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, git: [["tag", "planted-tag"]], result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(reason(f)).toContain("refs");
  });

  it("@req REQ-BG-005 uses a fixed commit subject, so worker text and secrets stay out of the history", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done(`leaked ${KEY} @alice`) }]);
    f.run(["run", "t1"], { ANTHROPIC_API_KEY: KEY });
    const base = f.head();
    const msg = f.git("log", "-1", "--format=%B", "agent/t1").stdout;
    expect(msg).not.toContain(KEY);
    expect(msg).not.toContain("@alice");
    expect(f.git("log", "--format=%s", `${base}..agent/t1`).stdout.trim()).toBe("agent(t1): task complete");
  });

  it("@req REQ-BG-003 excludes only the root .agent folder, so a nested .agent folder still counts as a change", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ write: { "src/deep/.agent/hidden.txt": "x" }, result: done() }]);
    f.run(["run", "t1"]);
    expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8")).toContain("/.agent/");
    expect(f.git("ls-tree", "-r", "--name-only", "agent/t1").stdout).toContain("src/deep/.agent/hidden.txt");
  });
});

describe("configuration and publishing, more cases", () => {
  it.each(["GH_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"])("@req REQ-BG-002 refuses publishing credential %s in workerEnv", T, token => {
    const f = fixture({ config: { workerEnv: ["ANTHROPIC_API_KEY", token] } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/workerEnv/);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-006 refuses a run when worker.model is missing", T, () => {
    const f = fixture();
    f.task("t1");
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({ worker: { command: cfg.worker.command } });
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/worker\.model/);
  });

  it("@req REQ-BG-007 refuses a detached HEAD without baseBranch (naming it) and publishes with one", T, () => {
    const a = fixture();
    a.task("t1");
    a.git("push", "-q", "origin", "main");
    a.plan("t1", [{ ...ok, result: done() }]);
    a.git("checkout", "-q", "--detach");
    a.run(["run", "t1", "--publish"]);
    expect(a.outcome("t1")).toBe("publish-failed");
    expect(reason(a)).toMatch(/detached|base branch/i);

    const b = fixture({ config: { baseBranch: "main" } });
    b.task("t1");
    b.git("push", "-q", "origin", "main");
    b.plan("t1", [{ ...ok, result: done() }]);
    b.git("checkout", "-q", "--detach");
    const r = b.run(["run", "t1", "--publish"]);
    expect(r.code, r.out).toBe(0);
    expect(b.outcome("t1")).toBe("published");
  });

  it("@req REQ-BG-007 ends publish-failed naming gh when gh hangs past publish.timeoutMinutes", T, () => {
    const f = fixture();
    const script = join(f.fakes, "wait.mjs");
    writeFileSync(script, "setTimeout(()=>{}, 60000)");
    f.setConfig({ gh: ["node", script], publish: { timeoutMinutes: 1 } });
    f.task("t1");
    f.git("push", "-q", "origin", "main");
    f.plan("t1", [{ ...ok, result: done() }]);
    const t0 = Date.now();
    f.run(["run", "t1", "--publish"]);
    expect(Date.now() - t0).toBeLessThan(45_000);
    expect(f.outcome("t1")).toBe("publish-failed");
    expect(reason(f)).toMatch(/gh pr create timed out/);
    expect(f.remoteRefs()).toContain("agent/t1");
  });

  it("@req REQ-BG-007 does not trust a forged ledger line when publishing", T, () => {
    const f = fixture();
    f.git("push", "-q", "origin", "main");
    mkdirSync(join(f.repo, ".harness"), { recursive: true });
    const forged = { ts: new Date().toISOString(), task: "t1", outcome: "ready", tip: "not-a-commit", base: "also-not", baseBranch: "main", requirements: ["REQ-DEMO-001"] };
    writeFileSync(join(f.repo, ".harness/runs.jsonl"), `${JSON.stringify(forged)}\n`);
    const r = f.run(["publish", "t1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/invalid/);
    expect(f.ghCalls()).toHaveLength(0);
    expect(existsSync(join(f.origin, "refs/heads/agent"))).toBe(false);
  });
});

describe("interruption, more cases", () => {
  it("@req REQ-BG-011 records a task that depends on an interrupted one as skipped", T, async () => {
    const f = fixture();
    f.task("a1");
    f.task("b1", { dependsOn: ["a1"] });
    f.plan("a1", [{ write: { "src/a.txt": "1" }, sleepMs: 30_000, result: done() }]);
    f.plan("b1", [{ write: { "src/b.txt": "1" }, result: done() }]);
    const p = f.start(["run", "a1", "b1"]);
    await expect.poll(() => f.attempts("a1"), { timeout: 25_000 }).toBe(1);
    p.kill("SIGINT");
    await new Promise<void>((res) => (p.exitCode !== null ? res() : p.once("exit", () => res())));
    expect(f.outcome("a1")).toBe("failed");
    expect(f.outcome("b1")).toBe("skipped");
    expect(String(f.ledger().find((l) => l.task === "b1")?.reason)).toMatch(/interrupted/);
  });
});
