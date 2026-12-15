import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { done, type Attempt } from "./dispatch-helpers";
import { put, step } from "./harness-helpers";
import { allowed, assertLocal, checkedGit, cli, config, decision, denied, ordinary, project, rule, task } from "./standing-orders-helpers";

const docs = rule("docs", ["docs/**"], "A2", ["add"]);
const controlled = rule("controlled", ["docs/controlled/**"], "A0");
const raw = (...rules: typeof docs[]) => JSON.stringify({ policy: { changeClasses: rules } });
const docsEdit = { "docs/note.md": "new" };
it.each([false, true])("@req REQ-SO-004 applies the strictest overlapping rule (reverse=%s)", reverse => {
  const rules = [docs, controlled];
  const f = project(raw(...(reverse ? rules.reverse() : rules)));
  f.plan(task, [{ write: { ...docsEdit, "docs/controlled/new.md": "new" }, result: done() }]);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);
it("@req REQ-SO-004 a more specific permissive class cannot raise a broader A0 ceiling", () => {
  const exact = rule("one-file", ["docs/guide.md"], "A2", ["add"]);
  const f = project(raw(exact, rule("manual", ["docs/**"], "A0")));
  f.plan(task, [{ write: { "docs/guide.md": "new" }, result: done() }]);
  const r = cli(f, "dispatch", "run", task, "--publish");
  expect(r.code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  for (const surface of decision(f)) {
    expect(surface).toContain("docs/guide.md");
    expect(surface).toContain("manual");
  }
  assertLocal(f);
}, 90_000);

it.each(["docs-other/new.md", "src/keep.txt", "src/unknown.txt"])("@req REQ-SO-004 defaults unmatched path or operation %s to A0", path => {
  const f = project(raw(docs, rule("new", ["src/keep.txt"], "A1", ["add"])));
  f.plan(task, [{ write: { [path]: "edited" }, result: done() }]);
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("blocked");
}, 90_000);

it.each([true, false])("@req REQ-SO-005 classifies both ends of a move (rename detection=%s)", detect => {
  for (const [srcLevel, dstLevel] of [["A0", "A1"], ["A1", "A0"]] as const) {
    const f = project(raw(rule("old", ["src/keep.txt"], srcLevel, ["delete"]), rule("new", ["src/end.txt"], dstLevel, ["add"])));
    checkedGit(f, "config", "diff.renames", String(detect));
    f.plan(task, [{ git: [["mv", "src/keep.txt", "src/end.txt"]], result: done() }]);
    cli(f, "dispatch", "run", task);
    expect.soft(f.outcome(task)).toBe("blocked");
    expect.soft(decision(f)[0]).toContain(srcLevel === "A0" ? "src/keep.txt" : "src/end.txt");
  }
}, 90_000);
it("@req REQ-SO-005 classifies a copied Unicode filename as a destination add only", () => {
  const path = "src/café guide.txt";
  const f = project(raw(rule("copy", [path], "A1", ["add"])));
  f.plan(task, [{ write: { [path]: "keep\n" }, result: done() }]);
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  expect(f.outcome(task)).toBe("ready");
  expect(decision(f)[0]).toMatch(/\bA1\b/);
}, 90_000);
it.each(["mode", "symlink history", "gitlink", "protected config"])("@req REQ-SO-005 refuses %s even with A3 permission", kind => {
  const f = project(raw(rule("high", ["src/**", config], "A3")));
  const path = kind === "mode" ? "src/keep.txt" : kind === "protected config" ? config : "src/link";
  let attempt: Attempt;
  if (kind === "mode") attempt = { git: [["update-index", "--chmod=+x", path]] };
  else if (kind === "symlink history") attempt = { symlink: { [path]: "keep.txt" }, git: [
    ["add", path], ["commit", "-qm", "add link"], ["rm", path], ["commit", "-qm", "remove link"]] };
  else if (kind === "gitlink") attempt = { git: [["update-index", "--add", "--cacheinfo", "160000," + f.head() + "," + path]] };
  else attempt = { write: { [config]: "{}" }, git: [["commit", "-qam", "change config"]] };
  f.plan(task, [{ ...allowed, ...attempt }]);
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain(path);
}, 90_000);
it("@req REQ-SO-005 fails an executable untracked addition before the worker starts", () => {
  const setup = ["node", "-e", "require('node:fs').writeFileSync('src/tool', 'tool', { mode: 0o755 })"];
  const f = project(raw(ordinary), { config: { setup } });
  const result = cli(f, "dispatch", "run", task, "--publish");
  expect(result.code).not.toBe(0);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain("src/tool");
  expect(f.attempts(task)).toBe(0);
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-005 fails closed on a Git pathname that cannot be decoded as UTF-8", () => {
  // Supply pathname bytes directly to the scratch index, independent of the host filesystem's encoding.
  const setup = ["node", "-e", `const {execFileSync} = require("node:child_process");
    const id = execFileSync("git", ["rev-parse", "HEAD:src/keep.txt"], {encoding:"utf8"}).trim();
    const input = Buffer.concat([Buffer.from("100644 " + id + "\t" + "src/"), Buffer.from([255, 0])]);
    execFileSync("git", ["update-index", "-z", "--index-info"], {input});`];
  const f = project(raw(ordinary), { config: { setup } });
  const result = cli(f, "dispatch", "run", task, "--publish");
  expect(result.code).not.toBe(0);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain("invalid UTF-8");
  assertLocal(f);
}, 90_000);

it.each(["index", "reverted commit", "rewind"])("@req REQ-SO-006 retains restrictions across %s", mode => {
  const f = project(raw(ordinary, rule("protected-content", ["src/keep.txt"], "A0")));
  const git = [["add", "src/keep.txt"]];
  if (mode === "index") git.push(["restore", "--source=HEAD", "--worktree", "src/keep.txt"]);
  else git.push(["commit", "-qm", "restricted edit"], mode === "rewind" ? ["reset", "--hard", "HEAD^"] : ["revert", "--no-edit", "HEAD"]);
  f.plan(task, [{ write: { ...allowed.write, "src/keep.txt": "changed" }, git, result: done() }]);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe(mode === "rewind" ? "failed" : "blocked");
  assertLocal(f);
}, 90_000);
it.each(["setup", "gate", "review"])("@req REQ-SO-006 checks restrictions introduced during %s", stage => {
  const write = "require('fs').writeFileSync('src/restricted.txt','edited')";
  const f = project(raw(ordinary, rule("restricted", ["src/restricted.txt"], "A0")), {
    ...(stage === "setup" && { config: { setup: ["node", "-e", write] } }),
    ...(stage === "gate" && { gateSteps: [step("edit", write + "; process.exit(1)")] })
  });
  if (stage === "review") f.reviewPlan(task, { write: { "src/restricted.txt": "edited" }, exit: 1 });
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  expect(f.attempts(task)).toBe(stage === "setup" ? 0 : 1);
  assertLocal(f);
}, 90_000);
it("@req REQ-SO-006 an ordinary gate retry can still finish at A1", () => {
  const f = project();
  f.plan(task, [{ write: { "src/bad.txt": "red" }, result: done() }, { ...allowed, remove: ["src/bad.txt"] }]);
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  expect(f.attempts(task)).toBe(2);
  expect(f.outcome(task)).toBe("ready");
}, 90_000);
it("@req REQ-SO-006 keeps policy decisions local to each parallel task", () => {
  const f = project();
  f.task("other");
  f.plan("other", [denied]);
  cli(f, "dispatch", "run", "--all", "--parallel", "2");
  expect(f.outcome(task)).toBe("ready");
  expect(f.outcome("other")).toBe("blocked");
}, 90_000);

it.each([false, true])("@req REQ-SO-007 A0 hands off work and skips its dependent (publish=%s)", publish => {
  const f = project();
  f.task("dependent", { dependsOn: [task] });
  checkedGit(f, "push", "origin", "main");
  f.plan(task, [denied]);
  f.plan("dependent", [allowed]);
  const r = cli(f, "dispatch", "run", "--all", ...(publish ? ["--publish"] : []));
  expect(f.outcome(task), r.out).toBe("blocked");
  expect(r.code).not.toBe(0);
  expect(cli(f, "dispatch", "status").out).toContain("src/private/new.txt");
  expect(checkedGit(f, "rev-parse", "agent/" + task)).toBe(f.head());
  expect(existsSync(join(f.wt(task), "src/private/new.txt"))).toBe(true);
  expect(f.outcome("dependent")).toBe("skipped");
  expect(f.attempts("dependent")).toBe(0);
  assertLocal(f);
}, 90_000);
it("@req REQ-SO-007 an observed A0 takes precedence over a valid question", () => {
  const f = project();
  f.plan(task, [{ ...denied, result: "STATUS: needs-input\nQUESTION: Which version?\n" }]);
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("blocked");
  expect(cli(f, "dispatch", "status").out).toContain("Which version?");
}, 90_000);
it("@req REQ-SO-007 protected-path failure takes precedence over A0", () => {
  const f = project();
  f.plan(task, [{ write: { ...denied.write, [config]: "{}" }, result: done() }]);
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain(config);
}, 90_000);
it("@req REQ-SO-007 catches an A0 addition staged by the dispatcher's commit hook", () => {
  const f = project();
  put(f.repo, ".git/hooks/pre-commit", "#!/bin/sh\nmkdir -p src/private && echo x > src/private/hook && git add src/private/hook\n", 0o755);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  expect(existsSync(join(f.fakes, "plans/review-change.env"))).toBe(false);
  assertLocal(f);
}, 90_000);
it.each(["A1", "A2", "A3"])("@req REQ-SO-007 caps %s at explicit draft publication", level => {
  const f = project(raw(rule("configured", ["src/**"], level)));
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  assertLocal(f);
  expect(f.outcome(task)).toBe("ready");
  expect(cli(f, "dispatch", "publish", task).code).toBe(0);
  const refs = f.remoteRefs().trim().split("\n");
  expect(refs.sort()).toEqual([f.head() + "\trefs/heads/main",
    checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change"].sort());
  expect(f.ghCalls()).toHaveLength(1);
  expect(f.ghCalls()[0].argv.slice(0, 2)).toEqual(["pr", "create"]);
  expect(f.ghCalls()[0].argv).toContain("--draft");
}, 90_000);
it.each(["gate", "review"])("@req REQ-SO-007 A1 requires passing %s before publication", stage => {
  const f = project();
  if (stage === "gate") f.plan(task, [{ write: { "src/bad.txt": "bad" }, result: done() }]);
  else f.reviewPlan(task, { exit: 1 });
  expect(cli(f, "dispatch", "run", task, "--publish").code).not.toBe(0);
  expect(f.outcome(task)).toBe("failed");
  assertLocal(f);
}, 90_000);

it.each(["mixed A2/A1", "A3 capped", "unmatched modify"])("@req REQ-SO-010 records and displays the decision for %s", scenario => {
  const f = project(raw(docs, rule("ordinary", ["src/new.txt"], scenario === "A3 capped" ? "A3" : "A1")));
  const write = scenario === "mixed A2/A1" ? { ...docsEdit, ...allowed.write }
    : scenario === "A3 capped" ? allowed.write : { "src/keep.txt": "changed" };
  const secret = "ghp_" + "x".repeat(36);
  f.plan(task, [{ write, result: done(secret) }]);
  f.run(["run", task], { GH_TOKEN: secret });
  const outcome = scenario === "unmatched modify" ? "blocked" : "ready";
  expect(f.outcome(task)).toBe(outcome);
  for (const surface of decision(f)) {
    expect(surface).toContain(outcome);
    expect(surface).not.toContain(secret);
    if (scenario === "unmatched modify") {
      for (const detail of ["A0", "src/keep.txt", "modify", "unmatched"]) expect(surface).toContain(detail);
    } else {
      expect(surface).toContain("A1");
      if (scenario === "A3 capped") expect(surface).toContain("A3");
    }
  }
}, 90_000);

it("@req REQ-SO-004 a permissive class cannot widen the task's paths", () => {
  const f = project(raw(rule("all-guides", ["guides/**"], "A3")));
  f.plan(task, [{ write: { "guides/outside.md": "changed" }, result: done() }]);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("failed");
  for (const surface of decision(f)) expect(surface).toContain("guides/outside.md");
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-006 checks a failed worker attempt before processing its exit", () => {
  const f = project();
  f.plan(task, [{ ...denied, exit: 1 }, allowed]);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  expect(f.attempts(task)).toBe(1);
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-006 fails when a checkpoint cannot read intermediate task history", () => {
  // Remove only the scratch worker's intermediate loose commit. HEAD and its final tree still exist.
  const removeParent = `const fs = require('node:fs'), cp = require('node:child_process');
const git = (...args) => cp.execFileSync('git', args, {encoding:'utf8'}).trim();
const parent = git('rev-parse', 'HEAD^');
fs.unlinkSync(git('rev-parse', '--git-path', 'objects/' + parent.slice(0,2) + '/' + parent.slice(2)));
fs.writeFileSync('.agent/history-removed', parent);`;
  const f = project(undefined, { gateSteps: [step("history unavailable", removeParent)] });
  f.plan(task, [{ ...allowed, git: [["add", "src/new.txt"], ["commit", "-qm", "first candidate"],
    ["commit", "--allow-empty", "-qm", "second candidate"]] }]);
  cli(f, "dispatch", "run", task, "--publish");
  expect(existsSync(join(f.wt(task), ".agent/history-removed"))).toBe(true);
  expect(f.outcome(task)).toBe("failed");
  assertLocal(f);
}, 90_000);
