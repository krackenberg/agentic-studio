import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { allowed, assertLocal, checkedGit, cli, config, decision, denied, ordinary, project, rule, task, type Project } from "./standing-orders-helpers";

const branch = "agent/" + task;
const strict = { changeClasses: [rule("tightened", ["src/**"], "A0")] };
function ready(f: Project) {
  const run = cli(f, "dispatch", "run", task);
  expect(run.code, run.out).toBe(0);
  expect(f.outcome(task)).toBe("ready");
  assertLocal(f);
}
function changePolicy(f: Project, value: unknown, where: string) {
  put(where, config, JSON.stringify({ policy: value }));
  checkedGit(f, "-C", where, "commit", "-qam", "update standing orders");
}
function claim(f: Project, overrides: Record<string, unknown>) {
  const entry = f.ledger().at(-1);
  expect(entry).toBeDefined();
  appendFileSync(join(f.repo, ".harness/runs.jsonl"), JSON.stringify({ ...entry, ...overrides }) + "\n");
}
it("@req REQ-SO-009 refuses an A0 candidate at both publish entry points", () => {
  const f = project();
  f.plan(task, [denied]);
  const run = cli(f, "dispatch", "run", task, "--publish");
  expect.soft(run.code).not.toBe(0);
  const publish = cli(f, "dispatch", "publish", task);
  expect(publish.code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);
it.each(["local", "remote"])("@req REQ-SO-009 checks stricter committed %s authority even with a permissive ledger", where => {
  const f = project();
  ready(f);
  const checkout = where === "local" ? f.repo : join(f.root, "maintainer");
  if (where === "remote") checkedGit(f, "clone", "--quiet", f.origin, checkout);
  if (where === "remote") {
    checkedGit(f, "-C", checkout, "config", "user.name", "Maintainer");
    checkedGit(f, "-C", checkout, "config", "user.email", "maintainer@example.test");
  }
  changePolicy(f, strict, checkout);
  if (where === "remote") checkedGit(f, "-C", checkout, "push", "origin", "main");
  claim(f, { level: "A3" });
  const before = f.remoteRefs();
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  expect(f.remoteRefs()).toBe(before);
  expect(f.ghCalls()).toHaveLength(0);
  for (const output of decision(f)) {
    expect(output).toContain("tightened");
    expect(output).toContain("src/new.txt");
  }
}, 90_000);
it.each(["moved tip", "forged base", "forged gate", "forged review", "alternate destination"])(
  "@req REQ-SO-009 a ready record cannot authorize a candidate with %s", scenario => {
    const f = project();
    ready(f);
    const wt = f.wt(task);
    const base = f.head();
    if (scenario === "alternate destination") {
      checkedGit(f, "push", "origin", "main:integration");
      f.setConfig({ baseBranch: "integration" });
    } else {
      const path = scenario === "forged base" ? "src/private/restricted.txt"
        : scenario === "forged gate" ? "src/bad.txt" : "src/later.txt";
      put(wt, path, "later");
      checkedGit(f, "-C", wt, "add", path);
      checkedGit(f, "-C", wt, "commit", "-qm", "unreviewed change");
      if (scenario === "forged base") checkedGit(f, "-C", wt, "revert", "--no-edit", "HEAD");
      if (scenario === "forged review") f.reviewPlan(task, { exit: 1 });
    }
    const tip = checkedGit(f, "rev-parse", branch);
    if (scenario !== "moved tip") claim(f, { outcome: "ready", tip, base: scenario === "forged base" ? tip : base,
      baseBranch: scenario === "alternate destination" ? "integration" : "main", gate: "pass", review: "pass" });
    const before = f.remoteRefs();
    expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
    expect(f.outcome(task)).toBe("blocked");
    expect(f.remoteRefs()).toBe(before);
    expect(f.ghCalls()).toHaveLength(0);
  }, 90_000);
it("@req REQ-SO-009 rejects a legacy ready candidate after opt-in", () => {
  const f = project("{}");
  ready(f);
  changePolicy(f, { changeClasses: [ordinary] }, f.repo);
  checkedGit(f, "push", "origin", "main");
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);
it.each(["head", "base policy"])("@req REQ-SO-009 rechecks remote %s between push and draft creation", ref => {
  const f = project();
  ready(f);
  let target = f.head();
  if (ref === "base policy") {
    const wt = join(f.root, "prepared");
    checkedGit(f, "worktree", "add", "--detach", wt, "main");
    changePolicy(f, strict, wt);
    target = checkedGit(f, "-C", wt, "rev-parse", "HEAD");
    checkedGit(f, "push", "origin", target + ":refs/heads/prepared");
  }
  const dest = ref === "head" ? "refs/heads/" + branch : "refs/heads/main";
  put(f.origin, "hooks/post-receive", "#!/bin/sh\ngit update-ref " + dest + " " + target + "\n", 0o755);
  const run = cli(f, "dispatch", "publish", task);
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", dest)).toBe(target);
  expect(run.code, run.out).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);
it.each([false, true])("@req REQ-SO-009 retries a failed draft only under continuing authority (tightened=%s)", tighten => {
  const f = project();
  put(f.fakes, "gh-fail", "");
  const pushLog = join(f.fakes, "receive-count");
  put(f.origin, "hooks/pre-receive", '#!/bin/sh\necho push >> "' + pushLog + '"\n', 0o755);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("publish-failed");
  expect(f.ghCalls()).toHaveLength(1);
  const tip = checkedGit(f, "--git-dir", f.origin, "rev-parse", branch);
  rmSync(join(f.fakes, "gh-fail"));
  if (tighten) changePolicy(f, strict, f.repo);
  const r = cli(f, "dispatch", "publish", task);
  expect(f.outcome(task), r.out).toBe(tighten ? "blocked" : "published");
  expect(f.ghCalls()).toHaveLength(tighten ? 1 : 2);
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", branch)).toBe(tip);
  expect(readFileSync(pushLog, "utf8")).toBe("push\n");
}, 90_000);

it("@req REQ-SO-009 refuses delayed publication with missing candidate history", () => {
  const f = project();
  f.plan(task, [{ ...allowed, git: [["add", "src/new.txt"], ["commit", "-qm", "first candidate"],
    ["commit", "--allow-empty", "-qm", "second candidate"]] }]);
  ready(f);
  const middle = checkedGit(f, "rev-parse", branch + "^");
  expect(middle).not.toBe(f.head());
  rmSync(join(f.repo, ".git/objects", middle.slice(0, 2), middle.slice(2)));
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);
