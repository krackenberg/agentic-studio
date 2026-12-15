import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { done, fixture, taskText } from "./dispatch-helpers";

const TIMEOUT = { timeout: 60_000 };

describe("task validation", () => {
  const base = { requirements: ["REQ-DEMO-001"], allowedPaths: ["src/**"] };

  // [label, text builder, message fragment]
  const bad: Array<[string, (id: string) => string, RegExp]> = [
    ["no front matter", () => "just text\n", /front matter/i],
    ["an empty body", (id) => taskText({ id, ...base }, ""), /body/i],
    ["an id different from the file name", () => taskText({ id: "other", ...base }), /id/i],
    ["a numeric id", () => taskText({ id: 123, ...base }), /id must be a string/],
    ["a duplicate key", (id) => taskText({ id, ...base }).replace("---\n", `---\nid: ${id}\n`), /duplicate/i],
    ["an unknown requirement id", (id) => taskText({ id, ...base, requirements: ["REQ-NOPE-001"] }), /REQ-NOPE-001/],
    ["a malformed requirement id", (id) => taskText({ id, ...base, requirements: ["demo-1"] }), /requirement/i],
    ["no requirements", (id) => taskText({ id, ...base, requirements: [] }), /requirements/i],
    ["no allowedPaths", (id) => taskText({ id, requirements: base.requirements }), /allowedPaths/],
    ["empty allowedPaths", (id) => taskText({ id, ...base, allowedPaths: [] }), /allowedPaths/],
    ["allowedPaths of **", (id) => taskText({ id, ...base, allowedPaths: ["**"] }), /allowedPaths|\*\*/],
    ["an absolute allowedPath", (id) => taskText({ id, ...base, allowedPaths: ["/etc/x"] }), /absolute/i],
    ["a parent-directory allowedPath", (id) => taskText({ id, ...base, allowedPaths: ["../x"] }), /\.\./],
    ["a wildcard first segment", (id) => taskText({ id, ...base, allowedPaths: ["*.ts"] }), /wildcard|allowedPaths/i],
    ["a recursive test glob", (id) => taskText({ id, ...base, allowedPaths: ["**/*.test.ts"] }), /wildcard|allowedPaths/i],
    ["allowedPaths covering a protected file by glob", (id) => taskText({ id, ...base, allowedPaths: ["scripts/*.mjs"] }), /protected/i],
    ["allowedPaths covering workflows", (id) => taskText({ id, ...base, allowedPaths: [".github/workflows/**"] }), /protected/i],
    ["allowedPaths covering protected scripts", (id) => taskText({ id, ...base, allowedPaths: ["scripts/**"] }), /protected/i],
    ["allowedPaths covering tasks", (id) => taskText({ id, ...base, allowedPaths: ["tasks/**"] }), /protected/i],
    ["allowedPaths covering .claude", (id) => taskText({ id, ...base, allowedPaths: [".claude/**"] }), /protected/i],
    ["maxIterations 0", (id) => taskText({ id, ...base, maxIterations: 0 }), /maxIterations/],
    ["maxIterations 11", (id) => taskText({ id, ...base, maxIterations: 11 }), /maxIterations/],
    ["timeoutMinutes 0", (id) => taskText({ id, ...base, timeoutMinutes: 0 }), /timeoutMinutes/],
    ["timeoutMinutes 121", (id) => taskText({ id, ...base, timeoutMinutes: 121 }), /timeoutMinutes/],
    ["a malformed front matter line", (id) => taskText({ id, ...base }).replace("allowedPaths", "allowedPaths without colon\nx"), /line|malformed/i],
  ];

  for (const [label, build, message] of bad) {
    it(`@req REQ-BG-001 refuses a task with ${label}`, TIMEOUT, () => {
      const f = fixture();
      f.rawTask("t1", build("t1"));
      f.plan("t1", [{ write: { "src/marker.txt": "x" }, result: done() }]);
      const before = f.worktreeList();
      const r = f.run(["run", "t1"]);
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(message);
      expect(r.out).toContain("t1");
      expect(f.worktreeList()).toBe(before);
      expect(f.attempts("t1")).toBe(0);
      expect(existsSync(f.wt("t1"))).toBe(false);
      expect(f.outcome("t1")).toBe("refused");
    });
  }

  it("@req REQ-BG-001 runs a valid task that sets only the required fields, with the defaults", TIMEOUT, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ write: { "src/new.txt": "x\n" }, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(f.outcome("t1")).toBe("ready");
    expect(f.attempts("t1")).toBe(1);
  });

  it("@req REQ-BG-001 applies the default maxIterations of 3", TIMEOUT, () => {
    const f = fixture();
    f.task("t1");
    // The gate fails every time with different output, so only the iteration bound stops the loop.
    f.plan("t1", [1, 2, 3, 4, 5].map((n) => ({ write: { "src/bad.txt": `v${n}`, "src/x.txt": `${n}` }, result: done() })));
    f.run(["run", "t1"]);
    expect(f.attempts("t1")).toBe(3);
  });

  it("@req REQ-BG-001 allows a path pattern that merely shares a prefix with a protected name", TIMEOUT, () => {
    const f = fixture();
    f.task("t1", { allowedPaths: ["src/**", "tests/**", "docs/**", "src/lib/x.ts", ".gitignore", "docs/*.md"] });
    f.plan("t1", [{ write: { "docs/a.md": "x\n" }, result: done() }]);
    expect(f.run(["run", "t1"]).code).toBe(0);
  });

  it("@req REQ-BG-001 refuses an unknown task id and a missing task file", TIMEOUT, () => {
    const f = fixture();
    const r = f.run(["run", "nope"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("nope");
    expect(f.branches()).toBe("");
    expect(f.worktreeList()).not.toContain("nope");
    expect(f.ledger().filter((l) => l.task === "nope").every((l) => l.outcome === "refused")).toBe(true);
  });
});
