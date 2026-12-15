import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { ROOT, cleanEnv, put } from "./harness-helpers";
import { dispatchEnv, taskText } from "./dispatch-helpers";
import { assertLocal, checkedGit, cli, config, denied, ordinary, policy, project, rule, task } from "./standing-orders-helpers";

it.each(["", '{"preset":"typescript"}'])("@req REQ-SO-001 preserves legacy publish and question handling with config %j", raw => {
  const f = project(raw);
  f.task("ask");
  checkedGit(f, "push", "origin", "main");
  f.plan("ask", [{ result: "STATUS: needs-input\nQUESTION: Which pattern?\n" }]);
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  expect(f.outcome(task)).toBe("ready");
  expect(cli(f, "dispatch", "publish", task).code).toBe(0);
  expect(f.ghCalls()[0].argv).toContain("--draft");
  cli(f, "dispatch", "run", "ask");
  expect(f.outcome("ask")).toBe("needs-input");
  expect(cli(f, "dispatch", "status").out).toContain("Which pattern?");
}, 90_000);

it("@req REQ-SO-001 enforces an opted-in project's policy through the npm-installed bin", () => {
  const f = project();
  const install = spawnSync("npm", ["install", "--prefix", f.root, "--offline", "--ignore-scripts", "--no-audit",
    "--no-fund", "--install-links=false", ROOT], { cwd: f.root, env: cleanEnv(), encoding: "utf8" });
  expect(install.status, install.stderr).toBe(0);
  f.plan(task, [denied]);
  const run = spawnSync(join(f.root, "node_modules/.bin/factory"), ["dispatch", "run", task, "--publish"],
    // The fixture PATH, as in the other dispatch tests: binding a CI runner's full PATH (every SDK) can outlast the timeout.
    { cwd: f.repo, env: dispatchEnv(), encoding: "utf8", timeout: 120_000 });
  expect(f.attempts(task), run.stderr).toBe(1);
  expect(f.outcome(task)).toBe("blocked");
  expect(run.signal).toBeNull();
  expect(run.status).not.toBe(0);
  assertLocal(f);
}, 120_000);

const valid = rule("guides", ["docs/**", "guides/Guide One.md"], "A3");
const wrap = (value: unknown) => JSON.stringify({ policy: value });
const classes = (...values: unknown[]) => wrap({ changeClasses: values });
it("@req REQ-SO-002 accepts a valid policy through an existing config reader", () => {
  const f = project(wrap({ changeClasses: [valid], settleQuestions: [] }));
  const r = cli(f, "trace");
  expect(r.code, r.out).not.toBe(2);
  expect(r.out).toMatch(/traceability/i);
}, 90_000);

const invalid = [
  [wrap(null), "policy"], [wrap({}), "changeClasses"], [classes({ ...valid, typo: 1 }), "typo"],
  [classes(valid, valid), "name"], [classes({ ...valid, level: "A4" }), "level"],
  [classes({ ...valid, kinds: ["rename"] }), "kinds"], [wrap({ changeClasses: [], settleQuestions: ["public-api"] }), "settleQuestions"],
  ['{"policy":{"changeClasses":[],"changeClasses":[]}}', "changeClasses"],
  ['{"policy":{"changeClasses":[]},"policy":{"changeClasses":[]}}', "policy"],
  ...["src/*.ts", "src//file.ts", "../file.ts"].map(path => [classes({ ...valid, paths: [path] }), "paths"])
];
it.each(invalid)("@req REQ-SO-002 rejects %s with a diagnostic for %s before side effects", (raw, key) => {
  const f = project(raw);
  for (const args of [["dispatch", "run", task, "--publish"], ["dispatch", "publish", task], ["trace"]]) {
    const r = cli(f, ...args);
    expect.soft(r.code, args.join(" ") + ": " + r.out).toBe(2);
    expect.soft(r.out).toContain(key);
    if (["level", "paths", "kinds", "name", "typo"].includes(key)) expect.soft(r.out).toMatch(/changeClasses(?:\[|\.)\d+/);
  }
  expect(f.attempts(task)).toBe(0);
  assertLocal(f);
}, 90_000);

for (const staged of [false, true]) {
  it.each([config, ".claude/settings.json", "tasks/change.md"])(
    "@req REQ-SO-003 refuses changed authority in %s (staged=" + staged + ")", path => {
      const f = project();
      const contents = path === config ? wrap({ changeClasses: [ordinary] })
        : path.endsWith("settings.json") ? '{"permissions":{"deny":[]}}'
        : taskText({ id: task, requirements: ["REQ-DEMO-001"], allowedPaths: ["src/**", "more/**"] });
      put(f.repo, path, contents);
      if (staged) checkedGit(f, "add", path);
      const r = cli(f, "dispatch", "run", task);
      if (path.startsWith("tasks/")) expect(r.code).not.toBe(0);
      else expect(r.code, r.out).toBe(2);
      expect(f.attempts(task)).toBe(0);
      assertLocal(f);
    }, 90_000);
}
it.each(["uncommitted opt-in", "removed policy"])("@req REQ-SO-003 refuses %s before starting the worker", mode => {
  const f = project(mode === "removed policy" ? wrap(policy) : "{}");
  put(f.repo, config, mode === "removed policy" ? "{}" : wrap(policy));
  if (mode === "removed policy") checkedGit(f, "commit", "-am", "remove policy");
  const r = cli(f, "dispatch", "run", task);
  expect(r.code, r.out).toBe(2);
  expect(r.out).toMatch(/policy/i);
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it.each(["naming", "existing-pattern", "test-layout", "spec-gap", "public-api", "delete-data", "new-dependency",
  "", "unknown", "naming\nQUESTION_CLASS: naming", "naming,test-layout", "mislabeled"])(
  "@req REQ-SO-008 routes reported class %j to a human", label => {
    const f = project();
    const text = label === "mislabeled" ? "May I add this dependency?" : "Which choice should I make?";
    const reported = label === "mislabeled" ? "naming" : label;
    f.plan(task, [{ result: "STATUS: needs-input\nQUESTION: " + text + "\n" + (reported ? "QUESTION_CLASS: " + reported + "\n" : "") }]);
    cli(f, "dispatch", "run", task, "--publish");
    expect(f.outcome(task)).toBe("needs-input");
    expect(f.attempts(task)).toBe(1);
    const status = cli(f, "dispatch", "status").out;
    expect(status).toContain(text);
    expect(status).toMatch(reported === "naming" ? /\beligible\b/i : /\bescalate\b/i);
    if (reported && !/[\n,]/.test(reported)) expect(status).toContain(reported);
    assertLocal(f);
  }, 90_000);

it("@req REQ-SO-003 detects index-only opt-in when the working config matches the base", () => {
  const f = project("{}");
  put(f.repo, config, wrap(policy));
  checkedGit(f, "add", config);
  put(f.repo, config, "{}");
  const r = cli(f, "dispatch", "run", task);
  expect(r.code, r.out).toBe(2);
  expect(r.out).toContain("policy");
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-003 --all refuses a committed task deleted locally", () => {
  const f = project();
  checkedGit(f, "rm", "tasks/change.md");
  const r = cli(f, "dispatch", "run", "--all");
  expect(r.code).not.toBe(0);
  expect(f.outcome(task)).toBe("refused");
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-003 accepts an unrelated local edit when committed authority is clean", () => {
  const f = project();
  put(f.repo, "src/keep.txt", "local edit");
  const r = cli(f, "dispatch", "run", task);
  expect(r.code, r.out).toBe(0);
  expect(f.outcome(task)).toBe("ready");
}, 90_000);

it("@req REQ-SO-003 refuses legacy mode when shallow history could hide policy removal", () => {
  const f = project("{}");
  const clone = join(f.root, "shallow");
  checkedGit(f, "clone", "--depth=1", "file://" + f.origin, clone);
  const r = cli({ ...f, repo: clone }, "dispatch", "run", task);
  expect(r.code, r.out).toBe(2);
  expect(r.out).toMatch(/policy.*history/i);
  expect(f.attempts(task)).toBe(0);
}, 90_000);
