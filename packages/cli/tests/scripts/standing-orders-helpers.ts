import { spawnSync } from "node:child_process";
import { delimiter, join } from "node:path";
import { expect } from "vitest";
import { dispatchEnv, done, fixture, type FixtureOptions } from "./dispatch-helpers";
import { ROOT, put } from "./harness-helpers";

export type Project = ReturnType<typeof fixture>;
export const task = "change";
export const config = "factory.config.json";
export const rule = (name: string, paths: string[], level: string, kinds = ["add", "modify", "delete"]) =>
  ({ name, paths, level, kinds });
export const ordinary = rule("ordinary", ["src/**"], "A1");
export const restricted = rule("restricted", ["src/private/**"], "A0");
export const policy = { changeClasses: [ordinary, restricted], settleQuestions: ["naming"] };
export const allowed = { write: { "src/new.txt": "new" }, result: done() };
export const denied = { write: { "src/private/new.txt": "private" }, result: done() };
export function checkedGit(f: Project, ...args: string[]) {
  const r = f.git(...args);
  expect(r.code, r.out).toBe(0);
  return r.stdout.trim();
}
export function project(raw = JSON.stringify({ policy }), opts: FixtureOptions = {}) {
  const f = fixture(opts);
  if (raw) put(f.repo, config, raw);
  f.task(task, { allowedPaths: ["src/**", "docs/**", "docs-other/**"], maxIterations: 2 });
  checkedGit(f, "push", "-q", "origin", "main");
  f.plan(task, [allowed]);
  return f;
}
export function cli(f: Project, ...args: string[]) {
  const r = spawnSync(process.execPath, [join(ROOT, "bin/factory.mjs"), ...args], {
    cwd: f.repo, env: dispatchEnv(), encoding: "utf8", timeout: 120_000
  });
  if (r.error) throw r.error;
  expect(r.signal).toBeNull();
  return { code: r.status, out: r.stdout + r.stderr };
}
/** Register Git instrumentation before the worker so publication verifies it too. */
export function gitObserver(f: Project, script: string) {
  const bin = join(f.root, "observer-bin");
  put(bin, "git", script, 0o755);
  return bin + delimiter + process.env.PATH;
}

// Custom fixture publishers expose the same post-create lookup as gh.
export function draftViewShell(f: Project) {
  return `if [ "$2" = view ]; then
  head=$(command -p git --git-dir="${f.origin}" rev-parse refs/heads/agent/change) || exit 1
  base=$(command -p git --git-dir="${f.origin}" rev-parse refs/heads/main) || exit 1
  printf '{"state":"OPEN","isDraft":true,"headRefOid":"%s","baseRefOid":"%s"}\\n' "$head" "$base"
  exit 0
fi\n`;
}

export function draftViewNode(f: Project) {
  return `if (process.argv.includes("view")) {
    const sha = ref => require("node:child_process").execFileSync("git", ["--git-dir", ${JSON.stringify(f.origin)}, "rev-parse", ref], {encoding:"utf8"}).trim();
    console.log(JSON.stringify({state:"OPEN", isDraft:true, headRefOid:sha("refs/heads/agent/change"), baseRefOid:sha("refs/heads/main")}));
    process.exit(0);
  }\n`;
}

export function assertLocal(f: Project) {
  expect(f.remoteRefs().trim()).toBe(f.head() + "\trefs/heads/main");
  expect(f.ghCalls()).toHaveLength(0);
}
export function decision(f: Project) {
  const entry = f.ledger().filter(e => e.task === task).at(-1);
  expect(entry).toBeDefined();
  return [JSON.stringify(entry), cli(f, "dispatch", "status").out];
}
