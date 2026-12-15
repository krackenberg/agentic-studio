import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { gitObserver, draftViewNode, draftViewShell, checkedGit, project, task } from "./standing-orders-helpers";

it.each(["specific denial", "default denial", "specific exception", "restriction removed"])(
  "@req REQ-BG-007 enforces the enrolled Git protocol policy on a local mirror (%s)", scenario => {
    const f = project("{}");
    checkedGit(f, "remote", "set-url", "--push", "origin", f.origin);
    if (scenario.includes("specific") || scenario === "restriction removed")
      checkedGit(f, "config", "protocol.file.allow", scenario === "specific exception" ? "always" : "never");
    if (scenario === "default denial" || scenario === "specific exception") checkedGit(f, "config", "protocol.allow", "never");
    // The fixture publisher accepts a local mirror directly.
    const ready = f.run(["run", task]);
    expect(ready.code, ready.out).toBe(0);
    if (scenario === "restriction removed") checkedGit(f, "config", "--unset", "protocol.file.allow");
    const r = f.run(["publish", task]);
    if (scenario === "specific exception") {
      expect(r.code, r.out).toBe(0);
      expect(f.remoteRefs()).toContain("refs/heads/agent/change");
      expect(f.ghCalls()).toHaveLength(1);
    } else {
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(scenario === "restriction removed" ? "protocol policy differs" : "transport 'file' not allowed");
      expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
      expect(f.ghCalls()).toHaveLength(0);
    }
  }, 90_000);

it.each(["true", "false"])("@req REQ-BG-007 preserves username-scoped credential.useHttpPath=%s", scoped => {
  const f = project("{}");
  const url = "https://reader@forge.example/team/fixture.git";
  checkedGit(f, "remote", "set-url", "origin", url);
  checkedGit(f, "config", "credential.useHttpPath", scoped === "true" ? "false" : "true");
  checkedGit(f, "config", "credential.https://reader@forge.example/team/.useHttpPath", scoped);
  const helper = put(f.fakes, "credentials", '#!/bin/sh\ncat >> "$OBSERVED"\necho password=fixture-only\n', 0o755);
  checkedGit(f, "config", "credential.helper", helper);
  const observerPath = gitObserver(f, `#!/bin/sh
for op; do case "$op" in ls-remote|push)
  printf 'url=https://forge.example/team/fixture.git\\n\\n' | command -p git credential fill >/dev/null || exit 1
  export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
  break;;
esac; done
command -p git "$@"
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const observed = join(f.root, "helper-input");
  const r = f.run(["publish", task], { PATH: observerPath, OBSERVED: observed, FIXTURE_BARE: f.origin });
  expect(r.code, r.out).toBe(0);
  const lines = readFileSync(observed, "utf8").split("\n");
  expect(lines.filter(line => line === "username=reader")).toHaveLength(4);
  expect(lines.filter(line => line === "path=team/fixture.git")).toHaveLength(scoped === "true" ? 4 : 0);
}, 90_000);

it("@req REQ-BG-007 strips loader overrides from authenticated Git and draft creation", () => {
  const f = project("{}");
  const report = join(f.root, "observations");
  const observe = 'require("node:fs").appendFileSync(process.env.REPORT, JSON.stringify([operation, ...Object.keys(process.env).filter(k => ["LD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH", "LIBPATH", "PYTHONPYCACHEPREFIX"].includes(k))]) + "\\n");';
  const draft = put(f.fakes, "draft", "#!" + process.execPath + '\n' + draftViewNode(f) + 'const operation = "draft";\n' + observe + '\nconsole.log("https://forge.example/team/fixture/pull/3");\n', 0o755);
  f.setConfig({ gh: [draft] });
  checkedGit(f, "push", "origin", "main");
  const observerPath = gitObserver(f, "#!" + process.execPath + `
const args = process.argv.slice(2);
const operation = args.find(arg => ["ls-remote", "push"].includes(arg));
if (operation) { ${observe} }
const result = require("node:child_process").spawnSync("/bin/sh", ["-c", 'command -p git "$@"', "git", ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const r = f.run(["publish", task], { PATH: observerPath, REPORT: report,
    LD_LIBRARY_PATH: "./empty", DYLD_FALLBACK_LIBRARY_PATH: "./empty", LIBPATH: "./empty", PYTHONPYCACHEPREFIX: "./cache" });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(report, "utf8").trim().split("\n").map(line => JSON.parse(line))).toEqual([["ls-remote"], ["ls-remote"], ["push"], ["ls-remote"], ["draft"]]);
}, 90_000);

it("@req REQ-BG-007 @req REQ-SO-010 blocks a committed non-executable pre-push hook", () => {
  const f = project();
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexit 0\n", 0o644);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "enroll non-executable hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(f.run(["run", task]).code).toBe(0);
  const r = f.run(["publish", task]);
  expect(r.out).toContain("installed pre-push hook is missing or disabled");
  expect(f.outcome(task)).toBe("blocked");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["lagging", "divergent", "missing"])("@req REQ-BG-007 @req REQ-SO-010 checks policy receipt and retry for a %s remote base", history => {
  const f = project();
  checkedGit(f, "commit", "--allow-empty", "-qm", "local run base");
  expect(f.run(["run", task]).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  const receipt = join(f.repo, ".git/info/factory-reviewed/change.json");
  const reviewed = readFileSync(receipt, "utf8");
  if (history === "missing") checkedGit(f, "--git-dir", f.origin, "update-ref", "-d", "refs/heads/main");
  if (history === "divergent") {
    const sibling = checkedGit(f, "commit-tree", "HEAD^{tree}", "-p", "HEAD^", "-m", "independent remote commit");
    checkedGit(f, "push", "origin", sibling + ":refs/heads/main");
  }
  const r = f.run(["publish", task]);
  if (history === "divergent") {
    expect(r.out).toContain("does not contain the run base");
    expect(f.outcome(task)).toBe("blocked");
    expect(existsSync(receipt)).toBe(false);
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
    expect(f.ghCalls()).toHaveLength(0);
    return;
  }
  expect(r.out).toContain(history === "missing" ? "base branch main does not exist" : "advance the remote base");
  expect(f.outcome(task)).toBe("publish-failed");
  expect(readFileSync(receipt, "utf8")).toBe(reviewed);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(0);
  checkedGit(f, "push", "origin", "main");
  const retry = f.run(["publish", task]);
  expect(retry.code, retry.out).toBe(0);
  expect(f.remoteRefs()).toContain(tip + "\trefs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["executable", "script argument", "script symlink"])(
  "@req REQ-BG-007 rejects a worker worktree %s in transport helper argv before discovery", form => {
    const f = project("{}");
    const sibling = join(f.root, "registered-worktree");
    checkedGit(f, "worktree", "add", "-q", "--detach", sibling, "HEAD");
    const workerFile = put(sibling, "tools/check", "#!/bin/sh\nexit 1\n", 0o755);
    const alias = join(f.fakes, "linked-check");
    symlinkSync(workerFile, alias);
    const cmd = form === "executable" ? workerFile : "sh " + (form === "script symlink" ? alias : workerFile);
    checkedGit(f, "config", "core.sshCommand", cmd);
    const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$CONTACT";; esac\ncommand -p git "$@"\n');
    const ready = f.run(["run", task], { PATH: observerPath });
    expect(ready.code, ready.out).toBe(0);
    const contacted = join(f.root, "discovery");
    const r = f.run(["publish", task], { PATH: observerPath, CONTACT: contacted });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("transport helper argument is in a worker worktree");
    expect(existsSync(contacted)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
  }, 90_000);

it.each(["new alias", "replaced entry", "rewritten target"])("@req REQ-BG-007 snapshots a PATH directory before draft creation with a %s", change => {
  const f = project("{}");
  const first = join(f.root, "first-bin");
  put(first, "existing-entry", "fixture");
  const late = put(f.root, "late-helper", "#!/bin/sh\necho late\n", 0o755);
  put(f.fakes, "fixture-label", "#!/bin/sh\necho fallback\n", 0o755);
  const observed = join(f.root, "selected-label");
  const entry = join(first, "fixture-label");
  const original = put(f.root, "original-helper", "#!/bin/sh\necho enrolled\n", 0o755);
  if (change === "replaced entry") put(first, "fixture-label", "#!/bin/sh\necho enrolled\n", 0o755);
  if (change === "rewritten target") symlinkSync(original, entry);
  const mutate = change === "rewritten target" ? `cat "${late}" > "${original}"` :
    `ln -sf "${late}" "${entry}"`;
  const publisher = put(f.fakes, "draft", `#!/bin/sh
${draftViewShell(f)}${mutate} || exit 1
fixture-label > "${observed}" || exit 1
echo https://forge.example/team/fixture/pull/42
`, 0o755);
  f.setConfig({ gh: [publisher] });
  checkedGit(f, "push", "origin", "main");
  const env = { PATH: [first, f.fakes, process.env.PATH].join(delimiter) };
  expect(f.run(["run", task], env).code).toBe(0);
  const r = f.run(["publish", task], env);
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(observed, "utf8").trim()).toBe(change === "new alias" ? "fallback" : "enrolled");
}, 90_000);
