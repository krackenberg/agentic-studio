import { describe, expect, it } from "vitest";
import { done, fixture } from "./dispatch-helpers";
import { put } from "./harness-helpers";

const T = { timeout: 120_000 };

describe("the dispatcher's own gate", () => {
  it("@req REQ-CFG-007 a worker that plants an always-passing scripts/gate.mjs while a gate step fails does not end ready", T, () => {
    const f = fixture();
    // No settings lock on scripts/gate.mjs here, so the task may legally write it: the dispatcher alone must hold the line.
    put(f.repo, ".claude/settings.json", JSON.stringify({ permissions: { deny: [] } }));
    f.git("add", "-A");
    f.git("commit", "-q", "-m", "no locks");
    f.task("t1", { allowedPaths: ["src/**", "scripts/gate.mjs"], maxIterations: 1 });
    f.plan("t1", [{ write: { "src/bad.txt": "planted failure", "scripts/gate.mjs": "process.exit(0);\n" }, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).not.toBe(0);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/flagcheck/);
  });

  it("@req REQ-CFG-007 the same task without the planted failure ends ready, so the gate in use is the real one", T, () => {
    const f = fixture();
    put(f.repo, ".claude/settings.json", JSON.stringify({ permissions: { deny: [] } }));
    f.git("add", "-A");
    f.git("commit", "-q", "-m", "no locks");
    f.task("t1", { allowedPaths: ["src/**", "scripts/gate.mjs"], maxIterations: 1 });
    f.plan("t1", [{ write: { "src/a.txt": "fine", "scripts/gate.mjs": "process.exit(1);\n" }, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(f.outcome("t1")).toBe("ready");
  });
});
