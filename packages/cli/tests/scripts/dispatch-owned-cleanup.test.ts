import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { done, fixture } from "./dispatch-helpers";
import { put } from "./harness-helpers";

it.each(["directory", "branch", "foreign worktree", "matching unowned worktree"])("@req REQ-BG-011 clean preserves an unowned %s", kind => {
  const f = fixture();
  mkdirSync(f.worktrees, { recursive: true });
  const wt = f.wt("job");
  if (kind.includes("worktree")) expect(f.git("worktree", "add", "-qb", kind === "foreign worktree" ? "foreign" : "agent/job", wt).code).toBe(0);
  if (kind === "branch") expect(f.git("branch", "agent/job").code).toBe(0);
  const sentinel = put(wt, "sentinel", "operator");
  const before = f.worktreeList();
  expect(f.run(["clean", "job"]).code).not.toBe(0);
  expect(f.run(["clean"]).code).toBe(0);
  expect(readFileSync(sentinel, "utf8")).toBe("operator");
  expect(f.worktreeList()).toBe(before);
  if (kind === "branch") expect(f.branches()).toContain("agent/job");
}, 90_000);

it.each(["locked", "redirected homes"])("@req REQ-BG-011 clean stops before deleting task files when %s", kind => {
  const f = fixture();
  f.task("job");
  f.plan("job", [{ write: { "src/job": "done" }, result: done() }]);
  const run = f.run(["run", "job"]);
  expect(run.code, run.out).toBe(0);
  const homes = join(f.worktrees, ".homes");
  if (kind === "locked") expect(f.git("worktree", "lock", f.wt("job")).code).toBe(0);
  else {
    renameSync(homes, homes + ".saved");
    mkdirSync(join(f.root, "unowned"));
    symlinkSync(join(f.root, "unowned"), homes);
  }
  const sentinel = put(homes, "job/sentinel", "keep");
  expect(f.run(["clean", "job"]).code).not.toBe(0);
  expect(readFileSync(sentinel, "utf8")).toBe("keep");
  expect(existsSync(f.wt("job"))).toBe(true);
  expect(f.branches()).toContain("agent/job");
}, 90_000);

it.each(["symlink", "hardlink", "directory link"])("@req REQ-BG-009 protects existing data when the ledger is a %s", kind => {
  const f = fixture();
  f.task("job");
  mkdirSync(join(f.repo, ".harness"), { recursive: true });
  const target = put(f.root, "other/runs.jsonl", "sentinel\n");
  const ledger = join(f.repo, ".harness/runs.jsonl");
  if (kind === "directory link") {
    rmSync(join(f.repo, ".harness"), { recursive: true });
    symlinkSync(join(f.root, "other"), join(f.repo, ".harness"));
  } else if (kind === "hardlink") linkSync(target, ledger);
  else symlinkSync(target, ledger);
  expect(f.run(["run", "job"]).code).not.toBe(0);
  expect(readFileSync(target, "utf8")).toBe("sentinel\n");
  expect(f.attempts("job")).toBe(0);
}, 90_000);

it("@req REQ-BG-009 a ledger replaced during a worker step cannot redirect reconciliation or outcome append", () => {
  const f = fixture();
  f.task("job");
  const target = put(f.root, "outside", "sentinel\n");
  f.plan("job", [{ symlink: { [join(f.repo, ".harness/runs.jsonl")]: target }, result: done() }]);
  const r = f.run(["run", "job"]);
  expect(r.code).not.toBe(0);
  expect(f.attempts("job")).toBe(1);
  expect(lstatSync(join(f.repo, ".harness/runs.jsonl")).isSymbolicLink()).toBe(true);
  expect(readFileSync(target, "utf8")).toBe("sentinel\n");
}, 90_000);

it("@req REQ-BG-011 removes the owned registration while preserving an unrelated stale registration", () => {
  const f = fixture();
  f.task("job");
  f.plan("job", [{ write: { "src/job": "done" }, result: done() }]);
  expect(f.run(["run", "job"]).code).toBe(0);
  const stale = f.wt("operator");
  expect(f.git("worktree", "add", "-qb", "operator", stale).code).toBe(0);
  rmSync(stale, { recursive: true });
  expect(f.run(["clean"]).code).toBe(0);
  expect(f.worktreeList()).toContain(stale);
  expect(f.worktreeList()).not.toContain(f.wt("job"));
  expect(f.branches()).not.toContain("agent/job");
}, 90_000);
