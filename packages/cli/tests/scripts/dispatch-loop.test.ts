import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { done, fixture } from "./dispatch-helpers";

const T = { timeout: 90_000 };
const ok = { write: { "src/new.txt": "x\n" } };

describe("result contract", () => {
  // [label, attempt, expected outcome, reason fragment]
  const table: Array<[string, Record<string, unknown>, string, RegExp]> = [
    ["a done result", { ...ok, result: done() }, "ready", /./],
    ["a missing result file", { ...ok }, "incomplete", /result/i],
    ["no STATUS line", { ...ok, result: "SUMMARY: x\n" }, "incomplete", /status/i],
    ["an unknown status", { ...ok, result: "STATUS: great\nSUMMARY: x\n" }, "incomplete", /status/i],
    ["conflicting STATUS lines", { ...ok, result: "STATUS: done\nSTATUS: failed\nSUMMARY: x\n" }, "incomplete", /status/i],
    ["identical STATUS lines", { ...ok, result: "STATUS: done\nSTATUS: done\nSUMMARY: x\n" }, "ready", /./],
    ["done without a summary", { ...ok, result: "STATUS: done\n" }, "incomplete", /summary/i],
    ["done with an empty summary", { ...ok, result: "STATUS: done\nSUMMARY:   \n" }, "incomplete", /summary/i],
    ["needs-input without a question", { ...ok, result: "STATUS: needs-input\n" }, "incomplete", /question/i],
    ["blocked without a reason", { ...ok, result: "STATUS: blocked\n" }, "incomplete", /reason/i],
    ["failed without a summary", { ...ok, result: "STATUS: failed\n" }, "incomplete", /summary/i],
    ["needs-input with a question", { ...ok, result: "STATUS: needs-input\nQUESTION: which currency?\n" }, "needs-input", /currency/],
    ["blocked with a reason", { ...ok, result: "STATUS: blocked\nREASON: the API is down\n" }, "blocked", /API is down/],
    ["failed with a summary", { ...ok, result: "STATUS: failed\nSUMMARY: could not reproduce\n" }, "failed", /could not reproduce/],
    ["done but a non-zero exit", { ...ok, result: done(), exit: 3 }, "incomplete", /worker exited 3/],
  ];
  for (const [label, attempt, outcome, reason] of table) {
    it(`@req REQ-BG-003 ${label} ends ${outcome}`, T, () => {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [attempt]);
      const r = f.run(["run", "t1"]);
      expect(f.outcome("t1")).toBe(outcome);
      const line = f.ledger().find((l) => l.task === "t1");
      expect(`${line?.reason ?? ""} ${line?.question ?? ""}`).toMatch(reason);
      // Every outcome except success stops after exactly one attempt and is a non-zero exit.
      expect(f.attempts("t1")).toBe(1);
      expect(r.code === 0).toBe(outcome === "ready");
    });
  }

  it("@req REQ-BG-003 keeps the worktree of a needs-input task and shows its question in status", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: "STATUS: needs-input\nQUESTION: which currency?\n" }]);
    f.run(["run", "t1"]);
    expect(existsSync(f.wt("t1"))).toBe(true);
    const s = f.run(["status"]);
    expect(s.code).toBe(0);
    expect(s.stdout).toContain("which currency?");
    expect(s.stdout).toContain(f.wt("t1"));
  });

  it("@req REQ-BG-003 does not read a result left over from an earlier attempt", T, () => {
    const f = fixture();
    f.task("t1");
    // Attempt 1 writes a done result but the gate fails; attempt 2 writes no result at all.
    f.plan("t1", [
      { write: { "src/bad.txt": "one", "src/a.txt": "1" }, result: done("first") },
      { write: { "src/bad.txt": "" }, result: null },
    ]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("incomplete");
    expect(f.attempts("t1")).toBe(2);
  });

  it("@req REQ-BG-003 records the exit signal or code in the reason", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done(), exit: 7 }]);
    f.run(["run", "t1"]);
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/worker exited 7/);
  });
});

describe("loop bounds", () => {
  it("@req REQ-BG-004 stops at maxIterations when the failure output keeps changing", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 3 });
    f.plan("t1", [1, 2, 3, 4].map((n) => ({ write: { "src/bad.txt": `different ${n}`, "src/x.txt": `${n}` }, result: done() })));
    f.run(["run", "t1"]);
    expect(f.attempts("t1")).toBe(3);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/max iterations/);
    expect(f.ledger().find((l) => l.task === "t1")?.iterations).toBe(3);
  });

  it("@req REQ-BG-004 stops after 2 attempts when the same gate failure repeats, ignoring timestamps", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 5 });
    f.plan("t1", [
      { write: { "src/bad.txt": "same failure at 2026-11-09T12:00:01Z took 12 ms", "src/x.txt": "1" }, result: done() },
      { write: { "src/bad.txt": "same failure at 2026-11-09T12:05:44Z took 31 ms", "src/x.txt": "2" }, result: done() },
      { write: { "src/bad.txt": "same failure at 2026-11-09T12:09:00Z took 9 ms" }, result: done() },
    ]);
    f.run(["run", "t1"]);
    expect(f.attempts("t1")).toBe(2);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/no progress/);
  });

  it("@req REQ-BG-004 fixes on attempt 2 and feeds the first failure into the second prompt", T, () => {
    const f = fixture();
    f.task("t1", {}, "UNIQUE-BODY-MARKER please add the file");
    f.plan("t1", [
      { write: { "src/bad.txt": "the first failure line", "src/a.txt": "1" }, result: done() },
      { remove: ["src/bad.txt"], write: { "src/a.txt": "2" }, result: done("fixed") },
    ]);
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(f.outcome("t1")).toBe("ready");
    expect(f.attempts("t1")).toBe(2);
    const p1 = f.prompt("t1", 1);
    const p2 = f.prompt("t1", 2);
    for (const p of [p1, p2]) expect(p.split("UNIQUE-BODY-MARKER").length - 1).toBe(1);
    expect(p1).toContain("AGENTS.md");
    expect(p1).toContain(".agent/result.md");
    expect(p1).not.toContain("the first failure line");
    expect(p2).toContain("flagcheck");
    expect(p2).toContain("the first failure line");
  });

  it("@req REQ-BG-004 limits the failure tail fed back to the worker to 40 lines and 4000 characters", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 2 });
    const lines = Array.from({ length: 200 }, (_, i) => `line${i} ${"x".repeat(100)}`).join("\n");
    f.plan("t1", [
      { write: { "src/bad.txt": lines, "src/a.txt": "1" }, result: done() },
      { write: { "src/bad.txt": `${lines}!`, "src/a.txt": "2" }, result: done() },
    ]);
    f.run(["run", "t1"]);
    const p2 = f.prompt("t1", 2);
    expect(p2).toContain("line199");
    expect(p2).not.toContain("line100 ");
    expect(p2.length).toBeLessThan(9000);
    // 40 lines would be about 4200 characters here, so the character cap is what stops it: between 30 and 39 lines survive.
    const kept = (p2.match(/line\d+ x/g) ?? []).length;
    expect(kept).toBeGreaterThanOrEqual(30);
    expect(kept).toBeLessThan(40);
  });

  it("@req REQ-BG-004 keeps the last 40 lines of short failure output and drops the rest", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 2 });
    const lines = Array.from({ length: 150 }, (_, i) => `s${i}e`).join("\n");
    f.plan("t1", [
      { write: { "src/bad.txt": lines, "src/a.txt": "1" }, result: done() },
      { write: { "src/bad.txt": `${lines}!`, "src/a.txt": "2" }, result: done() },
    ]);
    f.run(["run", "t1"]);
    const p2 = f.prompt("t1", 2);
    expect(p2).toContain("s149e");
    expect(p2).toContain("s125e");
    expect(p2).not.toContain("s100e");
  });

  it("@req REQ-BG-004 kills a worker that runs past its timeout and everything it started", T, async () => {
    const f = fixture();
    f.task("t1", { timeoutMinutes: 1 });
    const marker = join(f.root, "child-ran");
    // The unit is 1 s in tests, so the 1-minute timeout is 1 second.
    f.plan("t1", [{ ...ok, sleepMs: 30_000, child: { marker, afterMs: 3000 }, result: done() }]);
    const started = Date.now();
    const r = f.run(["run", "t1"]);
    expect(Date.now() - started).toBeLessThan(25_000);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/timeout/);
    expect(r.code).not.toBe(0);
    await new Promise((res) => setTimeout(res, 4500));
    expect(existsSync(marker)).toBe(false);
  });

  it("@req REQ-BG-004 kills a child left running by a worker that exited normally", T, async () => {
    const f = fixture();
    f.task("t1");
    const marker = join(f.root, "child-ran");
    f.plan("t1", [{ ...ok, child: { marker, afterMs: 3000 }, result: done() }]);
    expect(f.run(["run", "t1"]).code).toBe(0);
    await new Promise((res) => setTimeout(res, 4500));
    expect(existsSync(marker)).toBe(false);
  });

  it("@req REQ-BG-004 fails a gate that hangs with the reason gate timeout", T, () => {
    const f = fixture({
      gateSteps: [{ name: "hang", command: ["node", "-e", "setTimeout(()=>{}, 60000)"], timeoutSeconds: 120 }],
      config: { gate: { timeoutMinutes: 1 } },
    });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const started = Date.now();
    f.run(["run", "t1"]);
    expect(Date.now() - started).toBeLessThan(45_000);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/gate timeout/);
  });

  it("@req REQ-BG-004 fails a worker that reports done but changed nothing", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ result: done("nothing") }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/no change|nothing/i);
  });
});

export { writeFileSync };
