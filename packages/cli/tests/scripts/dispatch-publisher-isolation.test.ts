import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { assertLocal, gitObserver, draftViewNode, draftViewShell, checkedGit, cli, project, task } from "./standing-orders-helpers";

it("@req REQ-BG-007 refuses an unresolved stock gh target before pushing or invoking gh", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", f.origin);
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("resolve the stock gh draft repository");
  assertLocal(f);
}, 90_000);

it.each(["executable", "relative script", "absolute script"])(
  "@req REQ-BG-007 runs the pinned publisher %s and its helper from the run base on delayed publication", form => {
    const f = project("{}");
    const log = join(f.root, "publisher-report");
    const path = "tools/draft.cjs";
    put(f.repo, "tools/helper.cjs", 'module.exports = "reviewed helper";\n');
    put(f.repo, path, `#!/usr/bin/env node
${draftViewNode(f)}const fs = require("node:fs");
const git = require("node:child_process").execFileSync;
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({
  helper: require("./helper.cjs"), cwd: process.cwd(),
  base: git("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(),
  draft: process.argv.includes("--draft")
}));
console.log("https://forge.example/team/fixture/pull/1");
`, 0o755);
    const gh = form === "executable" ? ["./" + path] : ["node", form === "absolute script" ? join(f.repo, path) : path];
    f.setConfig({ gh });
    checkedGit(f, "push", "origin", "main");
    const base = f.head();
    expect(cli(f, "dispatch", "run", task).code).toBe(0);
    put(f.repo, path, "#!/usr/bin/env node\nprocess.exit(21);\n", 0o755);
    put(f.repo, "tools/helper.cjs", 'module.exports = "edited helper";\n');
    const r = cli(f, "dispatch", "publish", task);
    expect(r.code, r.out).toBe(0);
    const report: { helper: string; cwd: string; base: string; draft: boolean } = JSON.parse(readFileSync(log, "utf8"));
    expect(report).toMatchObject({ helper: "reviewed helper", base, draft: true });
    expect(report.cwd).not.toBe(f.repo);
    expect(existsSync(report.cwd)).toBe(false);
    expect(f.outcome(task)).toBe("published");
  }, 90_000);

it("@req REQ-BG-007 uses the same isolated publisher and helper to verify the API head and create the draft", () => {
  const f = project("{}");
  const log = join(f.root, "publisher-calls");
  put(f.repo, "publisher/answer.cjs", 'module.exports = "pinned";\n');
  put(f.repo, "publisher/gh.cjs", `const fs = require("node:fs");
const git = (...args) => require("node:child_process").execFileSync("git", args, {encoding:"utf8"}).trim();
const mode = process.argv[2];
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([mode, process.cwd(), require("./answer.cjs"), git("config", "--get", "core.hooksPath"), git("config", "--get", "protocol.fixture.allow"), git("config", "--get-regexp", "^(core.hooksPath|fixture[.])".toLowerCase())]) + "\\n");
${draftViewNode(f)}console.log(mode === "api" ? git("rev-parse", process.argv.includes(".object.sha") ? "HEAD" : "refs/heads/agent/change") : "https://forge.example/upstream/fixture/pull/1");
`);
  checkedGit(f, "config", "protocol.fixture.allow", "never");
  f.setConfig({ gh: ["node", "publisher/gh.cjs"] });
  checkedGit(f, "push", "origin", "main");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  put(f.repo, "publisher/answer.cjs", 'module.exports = "changed";\n');
  const global = put(f.root, "publisher.gitconfig", "[fixture]\n  global = overridden\n");
  const r = f.run(["publish", task], { GH_REPO: "forge.example/upstream/fixture",
    GIT_CONFIG_GLOBAL: global, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "fixture.command", GIT_CONFIG_VALUE_0: "overridden" });
  expect(r.code, r.out).toBe(0);
  const calls: string[][] = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
  expect(calls).toHaveLength(4);
  const cwd = calls[0]?.[1];
  if (!cwd) throw Error("missing publisher working directory");
  expect(cwd).not.toBe(f.repo);
  expect(calls).toEqual([["api", cwd, "pinned", "/dev/null", "never", "core.hookspath /dev/null"], ["api", cwd, "pinned", "/dev/null", "never", "core.hookspath /dev/null"], ["pr", cwd, "pinned", "/dev/null", "never", "core.hookspath /dev/null"], ["pr", cwd, "pinned", "/dev/null", "never", "core.hookspath /dev/null"]]);
  expect(existsSync(cwd)).toBe(false);
}, 90_000);

it.each(["stock gh", "custom adapter"])("@req REQ-BG-007 publishes with external %s when an unrelated submodule is uninitialized", kind => {
  const f = project("{}", kind === "stock gh" ? { config: { gh: ["gh"] } } : {});
  put(f.repo, ".gitmodules", '[submodule "unused"]\n  path = unused\n  url = https://example.invalid/unused.git\n');
  checkedGit(f, "add", ".gitmodules");
  checkedGit(f, "update-index", "--add", "--cacheinfo", "160000," + f.head() + ",unused");
  checkedGit(f, "commit", "-qm", "register unrelated submodule");
  checkedGit(f, "push", "origin", "main");
  put(f.fakes, "gh", '#!/bin/sh\nexec node "' + f.fakes + '/gh.mjs" "' + f.fakes + '" "$@"\n', 0o755);
  const r = f.run(["run", task, "--publish"], { PATH: f.fakes + delimiter + process.env.PATH });
  expect(r.code, r.out).toBe(0);
  expect(f.outcome(task)).toBe("published");
  expect(f.ghCalls()).toHaveLength(1);
  expect(existsSync(f.ghCalls()[0].cwd)).toBe(false);
}, 90_000);

it("@req REQ-BG-007 resolves repository PATH helpers for pre-push from the reviewed base", () => {
  const f = project("{}");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexec fixture-hook-helper\n", 0o755);
  put(f.repo, "tools/fixture-hook-helper", "#!/bin/sh\nexit 0\n", 0o755);
  checkedGit(f, "add", ".githooks/pre-push", "tools/fixture-hook-helper");
  checkedGit(f, "commit", "-qm", "install hook and helper");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const env = { PATH: join(f.repo, "tools") + delimiter + process.env.PATH };
  expect(f.run(["run", task], env).code).toBe(0);
  put(f.repo, "tools/fixture-hook-helper", "#!/bin/sh\nexit 13\n", 0o755);
  const r = f.run(["publish", task], env);
  expect(r.code, r.out).toBe(0);
  expect(f.outcome(task)).toBe("published");
}, 90_000);

it("@req REQ-BG-007 writes a fresh receipt when an older temporary record exists", () => {
  const f = project("{}");
  const staged = ".git/info/factory-reviewed/" + task + ".json.base.tmp";
  put(f.repo, staged, "prior incomplete record");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  expect(readFileSync(join(f.repo, staged), "utf8")).toBe("prior incomplete record");
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code, r.out).toBe(0);
}, 90_000);

it("@req REQ-BG-007 uses the external Git installation and an external-only helper PATH for publication", () => {
  const f = project("{}");
  const log = join(f.fakes, "transport-paths");
  const observerPath = gitObserver(f, `#!/bin/sh
case " $* " in
  *" ls-remote "*|*" push "*) echo "$PATH" >> "${log}" ;;
esac
command -p git "$@"
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  put(f.repo, "tools/git", '#!/bin/sh\ncommand -p git "$@"\n', 0o755);
  const path = [join(f.repo, "tools"), ".", observerPath].join(delimiter);
  const r = f.run(["publish", task], { PATH: path });
  expect(r.code, r.out).toBe(0);
  const observations = readFileSync(log, "utf8").trim().split("\n");
  expect(observations.length).toBeGreaterThanOrEqual(2);
  for (const observation of observations) {
    const dirs = observation.split(delimiter);
    expect(dirs).not.toContain(join(f.repo, "tools"));
    expect(dirs).not.toContain(".");
    expect(dirs).not.toContain(realpathSync(f.fakes));
  }
}, 90_000);

it.each(["added", "changed", "removed"])("@req REQ-BG-007 refuses a receivepack %s after review before contacting Git", change => {
  const f = project("{}");
  if (change !== "added") checkedGit(f, "config", "remote.origin.receivepack", "git-receive-pack");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  if (change === "removed") checkedGit(f, "config", "--unset", "remote.origin.receivepack");
  else checkedGit(f, "config", "remote.origin.receivepack", "fixture-receive-pack");
  const marker = join(f.root, "contacted");
  put(f.fakes, "observe", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
  const r = f.run(["publish", task], { GIT_SSH_COMMAND: join(f.fakes, "observe"), CONTACT: marker });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("receivepack differs");
  expect(existsSync(marker)).toBe(false);
  assertLocal(f);
}, 90_000);

it("@req REQ-BG-007 rejects invalid explicit GH_REPO before transport", () => {
  const f = project("{}");
  const marker = join(f.root, "contacted");
  put(f.fakes, "observe", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
  const env = { GIT_SSH_COMMAND: join(f.fakes, "observe"), CONTACT: marker };
  expect(f.run(["run", task], env).code).toBe(0);
  for (const value of ["bad/path/with/extra", "host..example/team/repo", "team/.."]) {
    const r = f.run(["publish", task], { ...env, GH_REPO: value });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("invalid GH_REPO");
    expect(existsSync(marker)).toBe(false);
    assertLocal(f);
  }
}, 90_000);

it("@req REQ-BG-007 resolves an external helper alias to the committed publisher dependency", () => {
  const f = project("{}");
  const log = join(f.root, "helper-output");
  put(f.repo, "tools/label", "#!/bin/sh\necho reviewed\n", 0o755);
  put(f.fakes, "draft", '#!/bin/sh\n' + draftViewShell(f) + 'fixture-label > "$REPORT" || exit 1\necho https://forge.example/team/fixture/pull/1\n', 0o755);
  symlinkSync(join(f.repo, "tools/label"), join(f.fakes, "fixture-label"));
  f.setConfig({ gh: [join(f.fakes, "draft")] });
  checkedGit(f, "push", "origin", "main");
  expect(f.run(["run", task], { PATH: f.fakes + delimiter + process.env.PATH }).code).toBe(0);
  put(f.repo, "tools/label", "#!/bin/sh\necho edited\n", 0o755);
  const r = f.run(["publish", task], { PATH: f.fakes + delimiter + process.env.PATH, REPORT: log });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(log, "utf8").trim()).toBe("reviewed");
}, 90_000);

it("@req REQ-BG-007 transports from a private Git repository using the reviewed SSH helper", () => {
  const f = project("{}");
  const report = join(f.root, "transport-report");
  put(f.repo, "tools/ssh", `#!/bin/sh
pwd >> "$REPORT"
git rev-parse --is-bare-repository >> "$REPORT"
git config --get fixture.live && exit 1
exec "$FIXTURE_SSH" "$@"
`, 0o755);
  checkedGit(f, "add", "tools/ssh");
  checkedGit(f, "commit", "-qm", "register project SSH helper");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.sshCommand", "./tools/ssh");
  checkedGit(f, "config", "fixture.live", "operator checkout");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  put(f.repo, "tools/ssh", "#!/bin/sh\nexit 31\n", 0o755);
  const r = f.run(["publish", task], { REPORT: report, FIXTURE_SSH: join(f.fakes, "local-ssh") });
  expect(r.code, r.out).toBe(0);
  const lines = readFileSync(report, "utf8").trim().split("\n");
  expect(lines.length).toBeGreaterThanOrEqual(4);
  expect(lines[1]).toBe("true");
  expect(lines[0]).not.toBe(f.repo);
  expect(existsSync(lines[0]!)).toBe(false);
}, 90_000);

it.each(["remote.origin.proxy", "remote.origin.proxyAuthMethod", "http.proxy"])(
  "@req REQ-BG-007 refuses a changed %s before transport", key => {
    const f = project("{}");
    checkedGit(f, "config", key, key.endsWith("Method") ? "basic" : "http://127.0.0.1:8000");
    expect(cli(f, "dispatch", "run", task).code).toBe(0);
    checkedGit(f, "config", key, key.endsWith("Method") ? "digest" : "http://127.0.0.1:8001");
    const marker = join(f.root, "remote-contact");
    put(f.fakes, "observe", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
    const r = f.run(["publish", task], { GIT_SSH_COMMAND: join(f.fakes, "observe"), CONTACT: marker });
    expect(r.out).toContain("proxy settings differ");
    expect(existsSync(marker)).toBe(false);
    assertLocal(f);
  }, 90_000);

it("@req REQ-BG-007 records gh api timed out and skips draft creation", () => {
  const f = project("{}");
  const log = join(f.root, "publisher-calls");
  put(f.fakes, "draft", '#!/bin/sh\necho "$1" >> "$REPORT"\nexec sleep 60\n', 0o755);
  f.setConfig({ gh: [join(f.fakes, "draft")], publish: { timeoutMinutes: 1 } });
  checkedGit(f, "push", "origin", "main");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const r = f.run(["publish", task], { REPORT: log, GH_REPO: "forge.example/upstream/fixture", DISPATCH_TIMEOUT_UNIT_MS: "3000" });
  expect(r.out).toContain("gh api timed out");
  expect(f.outcome(task)).toBe("publish-failed");
  expect(f.ledger().at(-1)?.reason).toContain("gh api timed out");
  expect(readFileSync(log, "utf8").trim()).toBe("api");
}, 90_000);

it("@req REQ-BG-007 sends Git discovery through the reviewed remote proxy", async () => {
  const f = project("{}");
  const requests: string[] = [];
  const proxy = createServer((req, res) => {
    requests.push(req.url ?? "");
    res.writeHead(403).end();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  try {
    const addr = proxy.address();
    if (!addr || typeof addr === "string") throw new Error("expected a loopback port");
    const url = "http://127.0.0.1:1/team/fixture.git";
    checkedGit(f, "remote", "set-url", "origin", url);
    checkedGit(f, "config", "remote.origin.proxy", "http://127.0.0.1:" + addr.port);
    const proxyEnv = { no_proxy: "", NO_PROXY: "", http_proxy: "", HTTP_PROXY: "", all_proxy: "", ALL_PROXY: "" };
    const reviewed = f.run(["run", task], proxyEnv);
    expect(reviewed.code, reviewed.out).toBe(0);
    const child = f.start(["publish", task], proxyEnv);
    await once(child, "close");
    expect(requests).toContain(url + "/info/refs?service=git-upload-pack");
    expect(f.outcome(task)).toBe("publish-failed");
    assertLocal(f);
  } finally {
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
}, 90_000);

it.each(["core.sshCommand", "core.askPass", "credential.helper", "GIT_SSH_COMMAND"])(
  "@req REQ-BG-007 requires a fresh run for an older registration without a binding for %s", key => {
    const f = project("{}");
    checkedGit(f, "remote", "set-url", "origin", f.origin);
    checkedGit(f, "config", "--unset", "core.sshCommand");
    const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$MARKER";; esac\ncommand -p git "$@"\n');
    expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
    const path = ".git/info/factory-reviewed/change.json.generation";
    const registration: Record<string, unknown> = JSON.parse(readFileSync(join(f.repo, path), "utf8"));
    delete registration.helpersDigest;
    put(f.repo, path, JSON.stringify(registration));
    const helper = join(f.fakes, "local-ssh");
    const marker = join(f.root, "discovery");
    const env: Record<string, string> = { PATH: observerPath, MARKER: marker };
    if (key === "GIT_SSH_COMMAND") env[key] = helper;
    else checkedGit(f, "config", key, helper);
    const result = f.run(["publish", task], env);
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("historical transport helpers have no pre-worker binding; run the task again");
    expect(existsSync(marker)).toBe(false);
    assertLocal(f);
  }, 90_000);

it.each(["registered worktree", "configured root", "directory alias", "executable alias"])(
  "@req REQ-BG-007 excludes a %s from publisher and Git lookup", location => {
    const f = project("{}", { config: { gh: ["fixture-draft"] } });
    put(f.fakes, "fixture-draft", '#!/bin/sh\n' + draftViewShell(f) + 'fixture-helper || exit 1\necho https://forge.example/team/fixture/pull/42\n', 0o755);
    const marker = join(f.root, "publisher-helper");
    put(f.fakes, "fixture-helper", '#!/bin/sh\necho verified > "' + marker + '"\n', 0o755);
    expect(f.run(["run", task], { PATH: f.fakes + delimiter + process.env.PATH }).code).toBe(0);
    const linked = join(f.root, "sibling");
    checkedGit(f, "worktree", "add", "-q", "--detach", linked, "HEAD");
    const bin = join(location === "configured root" ? f.worktrees : linked, "bin");
    const rejected = join(f.root, "worker-tool-selected");
    const binAlias = join(f.root, "path-alias");
    let first = bin;
    if (location === "directory alias") { symlinkSync(bin, binAlias); first = binAlias; }
    for (const tool of ["git", "fixture-draft", "fixture-helper"]) {
      const file = put(bin, tool, '#!/bin/sh\necho invoked >> "' + rejected + '"\nexit 21\n', 0o755);
      if (location === "executable alias") {
        put(binAlias, "placeholder", "");
        symlinkSync(file, join(binAlias, tool));
        first = binAlias;
      }
    }
    const result = f.run(["publish", task], { PATH: [first, f.fakes, process.env.PATH].join(delimiter) });
    expect(result.code, result.out).toBe(0);
    expect(readFileSync(marker, "utf8").trim()).toBe("verified");
    expect(existsSync(rejected)).toBe(false);
  }, 90_000);

it.each(["path", "file URL"])("@req REQ-BG-007 keeps local %s receiver credentials separate from the draft publisher", form => {
  const f = project("{}");
  checkedGit(f, "remote", "set-url", "--push", "origin", form === "path" ? f.origin : "file://" + f.origin);
  const report = join(f.root, "receiver-env");
  const draft = join(f.root, "publisher-env");
  const observe = 'const fs=require("node:fs");const keys=["GH_TOKEN","GITHUB_TOKEN","SSH_AUTH_SOCK","FIXTURE_PRIVATE_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_ENTERPRISE_TOKEN"];';
  put(f.origin, "hooks/post-receive", "#!" + process.execPath + "\n" + observe +
    "fs.writeFileSync(" + JSON.stringify(report) + ",JSON.stringify(keys.map(k=>k in process.env)));\n", 0o755);
  const adapter = put(f.fakes, "draft", "#!" + process.execPath + "\n" + draftViewNode(f) + observe +
    "fs.writeFileSync(" + JSON.stringify(draft) + ",JSON.stringify(keys.map(k=>k in process.env)));console.log('https://forge.example/team/fixture/pull/1');\n", 0o755);
  f.setConfig({ gh: [adapter] });
  checkedGit(f, "push", "origin", "main");
  // Use a distinct observation for the dispatcher's subsequent push.
  put(f.root, "receiver-env", "pending");
  const r = f.run(["run", task, "--publish"], { GH_TOKEN: "fixture-one", GITHUB_TOKEN: "fixture-two", SSH_AUTH_SOCK: "/fixture/socket", FIXTURE_PRIVATE_TOKEN: "fixture-three", GITHUB_ENTERPRISE_TOKEN: "enterprise-one", GH_ENTERPRISE_TOKEN: "enterprise-two" });
  expect(r.code, r.out).toBe(0);
  expect(JSON.parse(readFileSync(report, "utf8"))).toEqual(Array(6).fill(false));
  expect(JSON.parse(readFileSync(draft, "utf8"))).toEqual(Array(6).fill(true));
}, 90_000);

it("@req REQ-BG-007 disables Python user-site imports for publisher verification and draft creation", () => {
  const f = project("{}");
  const report = join(f.root, "python-startup");
  const adapter = put(f.fakes, "draft.py", `import json, os, site, sys
with open(os.environ["REPORT"], "a") as stream:
    print(json.dumps([sys.argv[1], sys.flags.no_user_site, site.ENABLE_USER_SITE, "PYTHONUSERBASE" in os.environ, "PYTHONPYCACHEPREFIX" in os.environ]), file=stream)
if "view" in sys.argv:
    print(json.dumps(dict(state="OPEN", isDraft=True, headRefOid=os.environ["REVIEWED_TIP"], baseRefOid=os.environ["BASE"])))
    sys.exit(0)
print(os.environ["BASE"] if ".object.sha" in sys.argv else os.environ["REVIEWED_TIP"] if sys.argv[1] == "api" else "https://forge.example/upstream/fixture/pull/1")
`);
  f.setConfig({ gh: ["python3", adapter] });
  checkedGit(f, "push", "origin", "main");
  const ready = f.run(["run", task]);
  expect(ready.code, ready.out).toBe(0);
  const r = f.run(["publish", task], { GH_REPO: "forge.example/upstream/fixture", BASE: f.head(), REVIEWED_TIP: checkedGit(f, "rev-parse", "agent/change"),
    REPORT: report, PYTHONUSERBASE: join(f.repo, "user-site"), PYTHONPYCACHEPREFIX: join(f.repo, "bytecode"), PYTHONNOUSERSITE: "" });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(report, "utf8").trim().split("\n").map(line => JSON.parse(line))).toEqual([
    ["api", 1, false, false, false], ["api", 1, false, false, false], ["pr", 1, false, false, false], ["pr", 1, false, false, false],
  ]);
}, 90_000);
