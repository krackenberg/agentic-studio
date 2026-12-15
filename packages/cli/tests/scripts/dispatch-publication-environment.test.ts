import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { checkedGit, gitObserver, project, task } from "./standing-orders-helpers";

it.each(["immediate", "delayed"])("@req REQ-BG-007 isolates RubyGems, Bash functions and Git tracing for %s publication", mode => {
  const f = project("{}");
  const trace = join(f.root, "trace.log");
  const log = join(f.root, "transport.jsonl");
  const overrides = {
    GCONV_PATH: f.root, TCL_LIBRARY: f.root, TCLLIBPATH: f.root, TK_LIBRARY: f.root,
    JAVA_TOOL_OPTIONS: "-Dfixture=java", JDK_JAVA_OPTIONS: "-Dfixture=jdk", _JAVA_OPTIONS: "-Dfixture=legacy", CLASSPATH: f.root,
    RUBYGEMS_GEMDEPS: join(f.root, "Gemfile"), GEM_VENDOR: f.root, GEM_HOME: f.root, GEM_PATH: f.root, BUNDLE_GEMFILE: "fixture-bundle",
    "BASH_FUNC_fixture%%": "inert fixture", FIXTURE_OLD_FUNCTION: "() { :; }",
    PYTHONPLATLIBDIR: "fixture-lib", PERLLIB: f.root, ZDOTDIR: f.root, SSLKEYLOGFILE: trace, OPENSSL_CONF: join(f.root, "empty.conf"), OPENSSL_MODULES: f.root,
    GIT_TRACE: trace, GIT_TRACE_CURL: trace, GIT_TRACE_PACKET: trace, GIT_TRACE2_EVENT: trace, GIT_CURL_VERBOSE: "1",
  };
  // Observe Git directly so a shell cannot discard exported-function names before the assertion.
  const path = gitObserver(f, "#!" + process.execPath + `
const args = process.argv.slice(2);
const op = args.find(value => ["ls-remote", "fetch", "push"].includes(value));
if (op) require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  op, inherited: ${JSON.stringify(Object.keys(overrides))}.filter(key => key in process.env), redact: process.env.GIT_TRACE_REDACT,
}) + "\\n");
const r = require("node:child_process").spawnSync("/bin/sh", ["-c", 'command -p git "$@"', "git", ...args], {stdio:"inherit"});
process.exit(r.status ?? 1);
`);
  const env = { PATH: path, ...overrides, GIT_TRACE_REDACT: "0", GH_TOKEN: "fixture-only" };
  if (mode === "delayed") expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  const result = f.run(mode === "delayed" ? ["publish", task] : ["run", task, "--publish"], env);
  expect(result.code, result.out).toBe(0);
  const rows: { op: string; inherited: string[]; redact: string }[] = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(rows[0]?.op).toBe("ls-remote");
  expect(rows.map(row => row.op)).toContain("push");
  for (const row of rows) expect(row).toMatchObject({ inherited: [], redact: "1" });
  const publisher = f.ghCalls()[0].env;
  for (const key of Object.keys(overrides)) expect(publisher).not.toHaveProperty(key);
  expect(publisher).toMatchObject({ GIT_TRACE_REDACT: "1", GH_TOKEN: "fixture-only" });
  expect(existsSync(trace)).toBe(false);
}, 90_000);

it.each([
  [false, "unchanged"], [true, "unchanged"], [false, "edited"], [true, "edited"],
  [false, "deleted"], [true, "mode"], [false, "added"], [true, "added"], [false, "root"], [true, "root"],
] as const)("@req REQ-BG-002 @req REQ-BG-005 verifies %s policy with an %s ignored setup dependency before the gate", (policy, change) => {
  const helper = "deps/check.cjs";
  const f = project(policy ? undefined : "{}", { gateSteps: [{ name: "setup-check", command: ["node", helper] }] });
  const marker = join(f.root, "gate-marker");
  const content = 'require("node:fs").appendFileSync(' + JSON.stringify(marker) + ', "gate\\n");\n';
  put(f.repo, ".gitignore", ".harness/\n/.agent/\n/deps/\n/extra.cjs\n");
  checkedGit(f, "add", ".gitignore");
  checkedGit(f, "commit", "-qm", "ignore installed dependencies");
  f.setConfig({ setup: ["node", "-e", 'const fs=require("node:fs");fs.mkdirSync("deps");fs.writeFileSync(' + JSON.stringify(helper) + "," + JSON.stringify(content) + ",{mode:0o644})"] });
  checkedGit(f, "push", "origin", "main");
  const write: Record<string, string> = { "src/job": "ready" };
  if (change === "root") write["extra.cjs"] = "// fixture";
  if (change === "added") write["deps/extra.cjs"] = "// fixture";
  if (change === "edited") write[helper] = content + "// changed\n";
  f.plan(task, [{ write, remove: change === "deleted" ? [helper] : [],
    git: change === "mode" ? [["-c", "alias.fixture=!chmod +x deps/check.cjs", "fixture"]] : [],
    result: "STATUS: done\nSUMMARY: updated\n" }]);
  const run = f.run(["run", task, "--publish"]);
  if (change === "unchanged") {
    expect(run.code, run.out).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("gate\n");
    expect(f.outcome(task)).toBe("published");
  } else {
    expect(run.code).not.toBe(0);
    expect(run.out).toContain(change === "root" ? "worker added ignored file: extra.cjs" : change === "added" ? "setup directory changed: deps" : helper);
    expect(f.outcome(task)).toBe("failed");
    expect(existsSync(marker)).toBe(false);
    expect(f.run(["publish", task]).code).not.toBe(0);
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each([true, false])("@req REQ-BG-007 refuses delayed publication without setup dependency verification (policy=%s)", policy => {
  const f = project(policy ? undefined : "{}");
  expect(f.run(["run", task]).code).toBe(0);
  const record = ".git/info/factory-reviewed/change.json" + (policy ? "" : ".base");
  const receipt: Record<string, unknown> = JSON.parse(readFileSync(join(f.repo, record), "utf8"));
  delete receipt.setupVerified;
  put(f.repo, record, JSON.stringify(receipt));
  const r = f.run(["publish", task]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("missing setup dependency verification");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each([true, false])("@req REQ-BG-004 verifies ignored files from a failed gate before its retry (setup=%s)", setup => {
  const gate = "const fs=require('node:fs'); if(!fs.existsSync('cache.txt')) {fs.writeFileSync('cache.txt','initial'); process.exit(1)}";
  const f = project("{}", { gateSteps: [{ name: "retry", command: ["node", "-e", gate] }] });
  put(f.repo, ".gitignore", ".harness/\n/.agent/\n/cache.txt\n");
  checkedGit(f, "add", ".gitignore");
  checkedGit(f, "commit", "-qm", "ignore gate output");
  if (setup) f.setConfig({ setup: ["node", "-e", "void 0"] });
  f.plan(task, [
    { write: { "src/job": "first" }, result: "STATUS: done\nSUMMARY: first\n" },
    { write: { "src/job": "retry", "cache.txt": "changed" }, result: "STATUS: done\nSUMMARY: retry\n" },
  ]);
  const run = f.run(["run", task, "--publish"]);
  expect(run.out).toContain("failed gate input changed: cache.txt");
  expect(run.code).not.toBe(0);
  expect(f.outcome(task)).toBe("failed");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["none", "base", "HEAD", "case alias", "policy"])("@req REQ-BG-007 checks the trusted commits for a receipt missing only its hook (%s)", tracked => {
  const f = project(tracked === "policy" ? undefined : "{}");
  function addHook() {
    const path = tracked === "case alias" ? "old/Pre-Push" : "old/pre-push";
    put(f.repo, path, "#!/bin/sh\nexit 0\n", 0o755);
    checkedGit(f, "add", path);
    checkedGit(f, "commit", "-qm", "add hook");
  }
  if (tracked === "base") addHook();
  checkedGit(f, "push", "origin", "main");
  expect(f.run(["run", task]).code).toBe(0);
  const record = ".git/info/factory-reviewed/change.json" + (tracked === "policy" ? "" : ".base");
  const receipt = JSON.parse(readFileSync(join(f.repo, record), "utf8"));
  delete receipt.hook;
  put(f.repo, record, JSON.stringify(receipt));
  if (tracked === "HEAD" || tracked === "case alias") addHook();
  if (tracked === "base") {
    checkedGit(f, "rm", "old/pre-push");
    checkedGit(f, "commit", "-qm", "remove hook");
  }
  const r = f.run(["publish", task]);
  if (tracked === "none") {
    expect(r.code, r.out).toBe(0);
    expect(f.outcome(task)).toBe("published");
  } else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(tracked === "policy" ? "receipt missing" : "cannot confirm the pre-upgrade run was hook-free");
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each(["outside", "import", "ambiguous comment", "aliased site", "inside"] as const)("@req REQ-BG-007 validates %s .pth entries in a private Python runtime", kind => {
  const f = project("{}");
  const lib = "runtime/lib/python3.42";
  put(f.root, lib + "/encodings/__init__.py", "");
  const site = kind === "aliased site" ? "/SITE-PACKAGES" : "/site-packages";
  put(f.root, lib + site + "/local/module.py", "# fixture");
  const entries = {
    inside: "local\n", outside: "../../../../outside\n", import: "import fixture\n", "ambiguous comment": "# fixture\vlocal\n",
  };
  put(f.root, lib + site + "/fixture.pth", kind === "aliased site" ? entries.outside : entries[kind]);
  const helper = put(f.root, "runtime/bin/python3.42", readFileSync(join(f.fakes, "local-ssh"), "utf8"), 0o755);
  checkedGit(f, "config", "core.sshCommand", helper);
  const r = f.run(["run", task, "--publish"]);
  if (kind === "inside") expect(r.code, r.out).toBe(0);
  else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("cannot verify Python startup path file");
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each(["unchanged", "retargeted"])("@req REQ-BG-004 verifies a failed gate's %s ignored symlink across retry", kind => {
  const gate = "const fs=require('node:fs');if(!fs.lstatSync('retry.link',{throwIfNoEntry:false})){fs.symlinkSync('missing','retry.link');process.exit(1)}";
  const f = project("{}", { gateSteps: [{ name: "retry", command: ["node", "-e", gate] }] });
  put(f.repo, ".gitignore", ".harness/\n/.agent/\n/retry.link\n");
  checkedGit(f, "add", ".gitignore");
  checkedGit(f, "commit", "-qm", "ignore retry link");
  const result = "STATUS: done\nSUMMARY: update\n";
  f.plan(task, [{ write: { "src/job": "first" }, result }, { write: { "src/job": "second" }, result,
    ...(kind === "retargeted" ? { remove: ["retry.link"], symlink: { "retry.link": "different" } } : {}) }]);
  const r = f.run(["run", task]);
  expect(f.attempts(task)).toBe(2);
  if (kind === "unchanged") expect(r.code, r.out).toBe(0);
  else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("failed gate input changed: retry.link");
  }
}, 90_000);
