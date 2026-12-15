import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { dispatchEnv, done } from "./dispatch-helpers";
import { put } from "./harness-helpers";
import { checkedGit, gitObserver, project, task } from "./standing-orders-helpers";

it.each(["tracked", "index", "untracked", "branch", "unchanged"])("@req REQ-BG-002 preserves the identity of %s dirty main edits", kind => {
  const f = project("{}");
  const path = kind === "untracked" ? "nested/new file" : "src/operator";
  const file = put(f.repo, path, "base");
  if (kind !== "untracked") {
    checkedGit(f, "add", path);
    checkedGit(f, "commit", "-qm", "tracked operator input");
  }
  put(f.repo, path, "dirty one");
  if (kind === "index") {
    checkedGit(f, "add", path);
    put(f.repo, path, "dirty two");
  }
  if (kind === "branch") checkedGit(f, "branch", "same-tip");
  const before = checkedGit(f, "status", "--porcelain");
  f.plan(task, [{ write: { "src/job": "done" }, result: done(),
    writeAbs: kind === "tracked" || kind === "untracked" ? { [file]: "dirty two" } : {},
    git: kind === "index" ? [["-C", f.repo, "update-index", "--cacheinfo", "100644," + checkedGit(f, "rev-parse", "HEAD:factory.config.json") + "," + path]] : kind === "branch" ? [["-C", f.repo, "switch", "same-tip"]] : [],
  }]);
  const r = f.run(["run", task]);
  expect(checkedGit(f, "status", "--porcelain")).toBe(before);
  if (kind === "unchanged") expect(r.code, r.out).toBe(0);
  else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("main checkout was modified");
    expect(f.run(["publish", task]).code).not.toBe(0);
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each(["directory", "placeholder"])("@req REQ-BG-002 @req REQ-BG-004 accepts a fresh worker report after setup creates a %s", kind => {
  const f = project("{}");
  const prepare = "const fs=require('node:fs');fs.mkdirSync('.agent',{recursive:true});";
  f.setConfig({ setup: ["node", "-e", prepare + (kind === "placeholder" ? "fs.writeFileSync('.agent/result.md','setup placeholder')" : "")] });
  const r = f.run(["run", task]);
  expect(r.code, r.out).toBe(0);
  expect(f.outcome(task)).toBe("ready");
  expect(readFileSync(join(f.wt(task), ".agent/result.md"), "utf8")).toContain("STATUS: done");
}, 90_000);

it.each(["immediate", "delayed", "XDG hook"])("@req REQ-BG-007 ignores ambient config and startup overrides during %s hook authority checks", mode => {
  const f = project("{}");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexit 1\n", 0o755);
  checkedGit(f, "add", ".githooks");
  checkedGit(f, "commit", "-qm", "enroll hook");
  checkedGit(f, "push", "origin", "main");
  const hookConfig: Record<string, string> = {};
  if (mode === "XDG hook") {
    put(f.root, "xdg/git/config", "[core]\n  hooksPath = .githooks\n");
    hookConfig.XDG_CONFIG_HOME = join(f.root, "xdg");

  } else checkedGit(f, "config", "core.hooksPath", ".githooks");
  const log = join(f.root, "authority");
  const observer = gitObserver(f, "#!" + process.execPath + `
const args = process.argv.slice(2);
if (args.includes("--git-path") || args.includes("ls-tree")) {
  const keys = ["BASH_ENV", "NODE_OPTIONS", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GCONV_PATH"];
  require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(keys.filter(key => key in process.env)) + "\\n");
}
const r = require("node:child_process").spawnSync("/bin/sh", ["-c",'command -p git "$@"',"git",...args], {stdio:"inherit"});
process.exit(r.status ?? 1);
`);
  const env = { ...hookConfig, PATH: observer, BASH_ENV: join(f.root, "unused"), NODE_OPTIONS: "--no-warnings", GCONV_PATH: f.root,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "unused-hooks" };
  if (mode === "delayed") expect(f.run(["run", task], { PATH: observer }).code).toBe(0);
  const args = mode === "delayed" ? ["publish", task] : ["run", task, "--publish"];
  let r;
  if (mode === "XDG hook") {
    const childEnv = dispatchEnv(env);
    delete childEnv.GIT_CONFIG_GLOBAL;
    const child = spawnSync(process.execPath, ["scripts/dispatch.mjs", ...args], { cwd: f.repo, env: childEnv, encoding: "utf8", timeout: 90_000 });
    r = { code: child.status, out: child.stdout + child.stderr };
  } else r = f.run(args, env);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("pre-push hook rejected publication");
  expect(readFileSync(log, "utf8").trim().split("\n").every(row => row === "[]")).toBe(true);
  expect(f.ghCalls()).toHaveLength(0);
  expect(existsSync(join(f.origin, "refs/heads/agent", task))).toBe(false);
}, 90_000);

it.each(["configured", "environment", "rewritten URL", "changed version", "changed ciphers"])("@req REQ-BG-007 binds original-URL TLS version and ciphers before remote contact (%s)", scenario => {
  const f = project("{}");
  const prefix = "http.https://reader@forge.example/team/";
  checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
  checkedGit(f, "config", "http.sslVersion", "tlsv1.2");
  checkedGit(f, "config", prefix + ".sslVersion", "tlsv1.3");
  checkedGit(f, "config", prefix + ".sslCipherList", "fixture-ciphers");
  const log = join(f.root, "contact");
  const path = gitObserver(f, `#!/bin/sh
for op; do
  case "$op" in ls-remote|fetch|push)
    echo "$op" >> "$REPORT"
    [ "$(command -p git config --get http.sslVersion)" = "$VERSION" ] || exit 1
    [ "$(command -p git config --get http.sslCipherList)" = "$CIPHERS" ] || exit 1
    [ -z "\${GIT_SSL_VERSION+x}\${GIT_SSL_CIPHER_LIST+x}" ] || exit 1
    export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
    break;;
  esac
done
command -p git "$@"
`);
  const env: Record<string, string> = { PATH: path, FIXTURE_BARE: f.origin, REPORT: log, VERSION: "tlsv1.3", CIPHERS: "fixture-ciphers" };
  if (scenario === "environment") {
    env.VERSION = env.GIT_SSL_VERSION = "tlsv1.2";
    env.CIPHERS = env.GIT_SSL_CIPHER_LIST = "environment-ciphers";
  }
  if (scenario === "rewritten URL") {
    checkedGit(f, "remote", "set-url", "origin", "https://wrong.example/team/fixture.git");
    env.GIT_CONFIG_GLOBAL = put(f.root, "operator.gitconfig", '[url "https://reader@forge.example/"]\n  pushInsteadOf = https://wrong.example/\n');
  }
  const run = f.run(["run", task], env);
  expect(run.code, run.out).toBe(0);
  if (scenario === "changed version") checkedGit(f, "config", prefix + ".sslVersion", "tlsv1.2");
  if (scenario === "changed ciphers") env.GIT_SSL_CIPHER_LIST = "different";
  const r = f.run(["publish", task], env);
  if (scenario.startsWith("changed")) {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("TLS policy differs");
    expect(existsSync(log)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
  } else {
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(log, "utf8")).toContain("push");
  }
}, 90_000);
