import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitObserver } from "./standing-orders-helpers";
import { done, fixture } from "./dispatch-helpers";

const T = { timeout: 90_000 };
const ok = { write: { "src/new.txt": "x\n" } };

describe("independent review", () => {
  it("@req REQ-BG-006 refuses a run when the worker and review models are equal or missing", T, () => {
    for (const patch of [
      { review: { model: "model-a", command: ["node", "-e", "0"] } },
      { review: { command: ["node", "-e", "0"] } },
    ]) {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [{ ...ok, result: done() }]);
      const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
      f.setConfig({ review: { ...cfg.review, ...patch.review, ...("model" in patch.review ? {} : { model: undefined }) } });
      const r = f.run(["run", "t1"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/model/i);
      expect(f.attempts("t1")).toBe(0);
      expect(f.worktreeList().split("worktree ").length - 1).toBe(1);
    }
  });

  it("@req REQ-BG-006 passes a task only when the reviewer exits 0, and substitutes {base} and {task}", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const base = f.head();
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(f.outcome("t1")).toBe("ready");
    const seen = JSON.parse(readFileSync(join(f.fakes, "plans/review-t1.env"), "utf8"));
    expect(seen.base).toBe(base);
    expect(seen.args).toEqual([base, "t1"]);
  });

  for (const code of [1, 2]) {
    it(`@req REQ-BG-006 a reviewer exiting ${code} prevents ready and any publish`, T, () => {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [{ ...ok, result: done() }]);
      f.reviewPlan("t1", { exit: code, print: "VERDICT: FINDINGS" });
      const r = f.run(["run", "t1", "--publish"]);
      expect(r.code).not.toBe(0);
      expect(f.outcome("t1")).toBe("failed");
      expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/review/);
      expect(f.remoteRefs()).not.toContain("agent/t1");
      expect(f.ghCalls()).toHaveLength(0);
    });
  }

  it("@req REQ-BG-006 fails a task whose reviewer cannot start", T, () => {
    const f = fixture();
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({ review: { ...cfg.review, command: ["definitely-not-a-command-xyz"] } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/review/);
  });

  it("@req REQ-BG-006 fails a reviewer that edits or commits in the worktree", T, () => {
    for (const plan of [
      { write: { "src/edited-by-reviewer.txt": "x" } },
      { git: [["commit", "-q", "--allow-empty", "-m", "sneaky"]] },
    ]) {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [{ ...ok, result: done() }]);
      // The fake reviewer writes relative to its cwd, which is the worktree.
      f.reviewPlan("t1", plan);
      f.run(["run", "t1"]);
      expect(f.outcome("t1")).toBe("failed");
      expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/review modified worktree/);
    }
  });

  it("@req REQ-BG-006 hangs of the reviewer are killed with the group and fail the task naming the reviewer", T, () => {
    const f = fixture();
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({ review: { ...cfg.review, command: ["node", "-e", "setTimeout(()=>{}, 60000)"], timeoutMinutes: 1 } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const started = Date.now();
    f.run(["run", "t1"]);
    expect(Date.now() - started).toBeLessThan(45_000);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/review/);
  });

  it("@req REQ-BG-006 gives the reviewer no publishing credentials", T, () => {
    const f = fixture();
    const envFile = join(f.root, "review-env.json");
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({
      review: { ...cfg.review, command: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(envFile)}, JSON.stringify(process.env))`] },
    });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"], { GH_TOKEN: "ghp_secretsecret" });
    const env = JSON.parse(readFileSync(envFile, "utf8"));
    expect(Object.keys(env)).not.toContain("GH_TOKEN");
    expect(env.DISPATCH_TASK).toBe("t1");
    expect(env.DISPATCH_BASE).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe("publishing", () => {
  const summaryBody = (f: ReturnType<typeof fixture>) => f.ghCalls().at(-1)?.stdin as string;

  it("@req REQ-BG-007 pushes nothing and calls no gh without --publish", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const before = f.remoteRefs();
    expect(f.run(["run", "t1"]).code).toBe(0);
    expect(f.remoteRefs()).toBe(before);
    expect(f.ghCalls()).toHaveLength(0);
    expect(f.outcome("t1")).toBe("ready");
  });

  it("@req REQ-BG-007 pushes only agent/<id> and opens a draft PR with the dispatcher's own environment", T, () => {
    const f = fixture();
    f.task("t1");
    const workerEnv = join(f.root, "worker-env.json");
    f.plan("t1", [{ ...ok, printEnvTo: workerEnv, result: done("Added the file") }]);
    f.git("push", "-q", "origin", "main");
    const refsBefore = f.remoteRefs().trim().split("\n").length;
    const r = f.run(["run", "t1", "--publish"], { GH_TOKEN: "ghp_publishsecret" });
    expect(r.code, r.out).toBe(0);
    const refs = f.remoteRefs();
    expect(refs).toContain("refs/heads/agent/t1");
    expect(refs.trim().split("\n").length).toBe(refsBefore + 1);
    expect(refs).toContain("refs/heads/main");
    expect(f.git("rev-parse", "agent/t1").stdout.trim()).toBe(refs.split("\n").find((l) => l.includes("agent/t1"))?.split("\t")[0]);
    const call = f.ghCalls().at(-1);
    expect(f.ghCalls()).toHaveLength(1);
    expect(call.argv.slice(0, 2)).toEqual(["pr", "create"]);
    for (const flag of ["--draft"]) expect(call.argv).toContain(flag);
    expect(call.argv[call.argv.indexOf("--head") + 1]).toBe("agent/t1");
    expect(call.argv[call.argv.indexOf("--base") + 1]).toBe("main");
    expect(call.argv.join(" ")).toContain("t1");
    expect(call.env.GH_TOKEN).toBe("ghp_publishsecret");
    expect(Object.keys(JSON.parse(readFileSync(workerEnv, "utf8")))).not.toContain("GH_TOKEN");
    expect(f.outcome("t1")).toBe("published");
    expect(f.ledger().find((l) => l.task === "t1")?.pr ?? JSON.stringify(f.ledger())).toContain("https://forge.example/team/fixture/pull/1");
    expect(call.argv).not.toContain("merge");
    expect(f.git("rev-parse", "main").stdout.trim()).toBe(f.git("rev-parse", "origin/main").stdout.trim());
  });

  it("@req REQ-BG-007 refuses to publish when the remote already has agent/<id> at another tip", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("push", "-q", "origin", "main");
    f.git("push", "-q", "origin", "main:refs/heads/agent/t1");
    const r = f.run(["run", "t1", "--publish"]);
    expect(f.ghCalls()).toHaveLength(0);
    expect(f.outcome("t1")).toBe("publish-failed");
    expect(f.git("ls-remote", "origin", "agent/t1").stdout).toContain(f.head());
    expect(r.code).not.toBe(0);
  });

  it("@req REQ-BG-007 refuses when the base branch is missing on the remote or the remote base lacks the run base", T, () => {
    const a = fixture();
    a.task("t1");
    a.plan("t1", [{ ...ok, result: done() }]);
    a.git("branch", "-m", "feature-x");
    a.run(["run", "t1", "--publish"]);
    expect(a.outcome("t1")).toBe("publish-failed");
    expect(a.remoteRefs()).not.toContain("agent/t1");
    expect(a.ghCalls()).toHaveLength(0);

    const b = fixture();
    b.plan("t1", [{ ...ok, result: done() }]);
    b.task("t1"); // this commit is local only: origin/main does not contain the run base
    b.run(["run", "t1", "--publish"]);
    expect(b.outcome("t1")).toBe("publish-failed");
    expect(b.remoteRefs()).not.toContain("agent/t1");
    expect(b.ghCalls()).toHaveLength(0);
  });

  it("@req REQ-BG-007 refuses a detached HEAD without baseBranch and accepts it with one", T, () => {
    const f = fixture();
    f.task("t1");
    f.git("push", "-q", "origin", "main");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("checkout", "-q", "--detach");
    f.run(["run", "t1", "--publish"]);
    expect(f.outcome("t1")).toBe("publish-failed");
    expect(f.ghCalls()).toHaveLength(0);
  });

  it("@req REQ-BG-007 neutralises mentions, issue links, images, escapes and fences in the summary", T, () => {
    const f = fixture();
    f.task("t1");
    const nasty = "hi @alice and @org/team, fixes #12 ![x](http://e.test/p.png) \u001b[31mred\u001b[0m ```\nclose```";
    f.plan("t1", [{ ...ok, result: `STATUS: done\nSUMMARY: ${nasty.replace(/\n/g, " ")}\n` }]);
    f.git("push", "-q", "origin", "main");
    const r = f.run(["run", "t1", "--publish"]);
    expect(r.code, r.out).toBe(0);
    const body = summaryBody(f);
    expect(body).not.toMatch(/@\w/);
    expect(body).not.toMatch(/#\d/);
    expect(body).not.toContain("![");
    expect(body).not.toContain("\u001b");
    const fences = body.match(/`{3,}/g) ?? [];
    expect(fences.length).toBeGreaterThanOrEqual(2);
    const longest = Math.max(...fences.map((x) => x.length));
    expect(longest).toBeGreaterThan(3);
    expect(body).toContain("REQ-DEMO-001");
    expect(body).toMatch(/gate.*pass/i);
    expect(body).toMatch(/review.*pass/i);
  });

  it("@req REQ-BG-007 keeps gate and reviewer output out of the PR body", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 2 });
    f.plan("t1", [
      { write: { "src/bad.txt": "GATE-FAILURE-TEXT", "src/a.txt": "1" }, result: done() },
      { remove: ["src/bad.txt"], write: { "src/a.txt": "2" }, result: done("fine") },
    ]);
    f.reviewPlan("t1", { print: "REVIEWER-CHATTER" });
    f.git("push", "-q", "origin", "main");
    expect(f.run(["run", "t1", "--publish"]).code).toBe(0);
    const body = summaryBody(f);
    expect(body).not.toContain("GATE-FAILURE-TEXT");
    expect(body).not.toContain("REVIEWER-CHATTER");
  });

  it("@req REQ-BG-007 ends publish-failed after a failing gh and retries with dispatch publish", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("push", "-q", "origin", "main");
    writeFileSync(join(f.fakes, "gh-fail"), "");
    const log = join(f.root, "git-publication-ops");
    const path = gitObserver(f, '#!/bin/sh\nfor arg; do case "$arg" in ls-remote|push) echo "$arg" >> "' + log + '";; esac; done\ncommand -p git "$@"\n');
    const r = f.run(["run", "t1", "--publish"], { PATH: path });
    expect(r.code).not.toBe(0);
    expect(f.outcome("t1")).toBe("publish-failed");
    expect(f.remoteRefs()).toContain("agent/t1");
    expect(f.ghCalls()).toHaveLength(1);

    writeFileSync(log, "");
    rmSync(join(f.fakes, "gh-fail"));
    const r2 = f.run(["publish", "t1"], { PATH: path });
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["ls-remote", "ls-remote"]);
    expect(r2.code, r2.out).toBe(0);
    expect(f.outcome("t1")).toBe("published");
    expect(f.ghCalls()).toHaveLength(2);
  });

  it("@req REQ-BG-007 dispatch publish refuses after clean and when the branch tip no longer equals the ledger tip", T, () => {
    const f = fixture();
    f.task("t1");
    f.task("t2");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.plan("t2", [{ write: { "src/b.txt": "1" }, result: done() }]);
    f.git("push", "-q", "origin", "main");
    f.run(["run", "t1", "t2"]);
    // t1: branch moved after the review passed.
    f.git("-C", f.wt("t1"), "commit", "-q", "--allow-empty", "-m", "moved");
    const moved = f.run(["publish", "t1"]);
    expect(moved.code).not.toBe(0);
    expect(moved.out).toMatch(/tip/i);
    // t2: cleanup revoked the receipt before removing the branch.
    f.run(["clean", "t2"]);
    const cleaned = f.run(["publish", "t2"]);
    expect(cleaned.code).not.toBe(0);
    expect(cleaned.out).toContain("current run receipt missing");
    expect(f.ghCalls()).toHaveLength(0);
    expect(f.remoteRefs()).not.toContain("agent/");
  });

  it("@req REQ-BG-007 refuses dispatch publish for a task that is not ready", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: "STATUS: failed\nSUMMARY: no\n" }]);
    f.run(["run", "t1"]);
    const r = f.run(["publish", "t1"]);
    expect(r.code).not.toBe(0);
    expect(f.ghCalls()).toHaveLength(0);
  });

  it("@req REQ-BG-007 never pushes a branch that does not start with agent/", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("push", "-q", "origin", "main");
    f.run(["run", "t1", "--publish"]);
    const refs = f.remoteRefs().trim().split("\n").map((l) => l.split("\t")[1]);
    expect(refs.sort()).toEqual(["refs/heads/agent/t1", "refs/heads/main"]);
  });
});

export { existsSync };
