import { existsSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { assertLocal, gitObserver, checkedGit, cli, project, task, type Project } from "./standing-orders-helpers";

it("@req REQ-BG-007 pushes to the exact local mirror path ending in a space", () => {
  const f = project("{}");
  const mirror = f.origin + " ";
  checkedGit(f, "clone", "--bare", f.origin, mirror);
  checkedGit(f, "remote", "set-url", "--push", "origin", mirror);
  const r = f.run(["run", task, "--publish"], { FIXTURE_PR_REPO: mirror });
  expect(r.code, r.out).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  expect(checkedGit(f, "--git-dir", mirror, "rev-parse", "refs/heads/agent/change")).toBe(tip);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
}, 90_000);

it("@req REQ-BG-007 @req REQ-SO-010 checks the installed pre-push hook without publication credentials", () => {
  const f = project();
  const log = join(f.root, "hook-log");
  const approval = join(f.root, "approval");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexec node .githooks/check.cjs \"$@\"\n", 0o755);
  put(f.repo, ".githooks/check.cjs", `const fs = require("node:fs");
const [, tip, dest] = fs.readFileSync(0, "utf8").trim().split(" ");
const rev = ref => require("node:child_process").execFileSync("git", ["rev-parse", ref], { encoding: "utf8" }).trim();
if (rev("HEAD") !== process.env.DISPATCH_BASE || tip !== process.env.DISPATCH_TIP || rev(dest) !== tip) process.exit(1);
fs.appendFileSync(${JSON.stringify(log)}, [process.argv[2], dest, tip, process.env.GH_TOKEN || "absent"].join(" "));
process.exitCode = Number(!fs.existsSync(${JSON.stringify(approval)}));
`);
  checkedGit(f, "add", ".githooks");
  checkedGit(f, "commit", "-qm", "install pre-push check");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  put(f.repo, ".githooks/check.cjs", "process.exitCode = 0;\n");
  const r = f.run(["publish", task], { GH_TOKEN: "fixture-only" });
  expect(r.code).not.toBe(0);
  expect(readFileSync(log, "utf8")).toBe("origin refs/heads/agent/change " + checkedGit(f, "rev-parse", "agent/change") + " absent");
  expect(f.outcome(task)).toBe("blocked");
  expect(existsSync(join(f.repo, ".git/info/factory-reviewed/change.json"))).toBe(false);
  assertLocal(f);
  put(f.root, "approval", "");
  const originalCheck = readFileSync(log, "utf8");
  expect(f.run(["publish", task], { GH_TOKEN: "fixture-only" }).code).not.toBe(0);
  assertLocal(f);
  checkedGit(f, "restore", "--", ".githooks/check.cjs");
  expect(cli(f, "dispatch", "clean", task).code).toBe(0);
  const fresh = f.run(["run", task, "--publish"], { GH_TOKEN: "fixture-only" });
  expect(fresh.code, fresh.out).toBe(0);
  const check = "origin refs/heads/agent/change " + checkedGit(f, "rev-parse", "agent/change") + " absent";
  expect(readFileSync(log, "utf8")).toBe(originalCheck + check);
  expect(f.remoteRefs()).toContain("refs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-SO-001 permits stock gh to use its default for legacy custom-port SSH", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@forge.example:2222/team/fixture.git");
  put(f.fakes, "gh", '#!/bin/sh\nexec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"\n', 0o755);
  const r = f.run(["run", task, "--publish"], { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: "" });
  expect(r.code, r.out).toBe(0);
  expect(f.ghCalls()[0].argv).not.toContain("--repo");
  expect(f.remoteRefs()).toContain("refs/heads/agent/change");
}, 90_000);

it.each(["external", "project"])("@req REQ-SO-001 accepts a legacy HTTPS username with a %s credential helper", location => {
  const f = project("{}");
  const directory = location === "project" ? f.repo : f.fakes;
  const helper = "git-credential-fixture";
  put(directory, helper, '#!/bin/sh\n[ "$1" = get ] && grep -qx "username=reader" && printf "password=fixture-only\\n"\n', 0o755);
  if (location === "project") {
    checkedGit(f, "add", helper);
    checkedGit(f, "commit", "-qm", "enroll credential helper");
    checkedGit(f, "push", "origin", "main");
  }
  const cleared = put(f.fakes, "cleared-credential-helper", '#!/bin/sh\ntouch "$CLEARED_HELPER_USED"\n', 0o755);
  checkedGit(f, "config", "--add", "credential.helper", cleared);
  checkedGit(f, "config", "--add", "credential.helper", "!./missing-cleared-helper");
  const scope = location === "project" ? "credential.https://reader@forge.example/team/.helper" : "credential.helper";
  checkedGit(f, "config", "--add", scope, "");
  checkedGit(f, "config", "--add", scope, location === "project" ? "!./" + helper : join(directory, helper));
  checkedGit(f, "config", "--add", "credential.https://other.example/.helper", "");
  checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
  const observerPath = gitObserver(f, '#!/bin/sh\nfor arg; do case "$arg" in ls-remote|fetch|push) endpoint=${GIT_CONFIG_KEY_0#url.}; endpoint=${endpoint%.insteadOf}; [ "$endpoint" = "https://forge.example/team/fixture.git" ] || exit 1; printf "url=%s\\n\\n" "$endpoint" | command -p git credential fill | grep -q "^password=fixture-only$" || exit 1; touch "$HELPER_USED"; export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"; break;; esac; done\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  if (location === "project") put(directory, helper, "#!/bin/sh\nexit 23\n", 0o755);
  // Replace the HTTPS transport with a local fixture at the dispatcher Git boundary.
  const marker = join(f.root, "helper-used");
  const clearedMarker = join(f.root, "cleared-helper-used");
  const r = f.run(["publish", task], { PATH: observerPath, FIXTURE_BARE: f.origin, HELPER_USED: marker, CLEARED_HELPER_USED: clearedMarker });
  expect(existsSync(clearedMarker)).toBe(false);
  expect(r.code, r.out).toBe(0);
  expect(existsSync(marker)).toBe(true);
  expect(f.remoteRefs()).toContain("refs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-007 refuses an unverified installed pre-push executable", () => {
  const f = project();
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  put(f.repo, ".git/hooks/pre-push", '#!/bin/sh\ntouch .git/unverified-ran\n', 0o755);
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("trusted committed executable");
  expect(existsSync(join(f.repo, ".git/unverified-ran"))).toBe(false);
  assertLocal(f);
}, 90_000);

it("@req REQ-BG-007 refuses publication when the committed pre-push check is missing from the installation", () => {
  const f = project();
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexit 0\n", 0o755);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "require pre-push check");
  checkedGit(f, "push", "origin", "main");
  const r = cli(f, "dispatch", "run", task, "--publish");
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("pre-push hook is missing or disabled");
  expect(f.outcome(task)).toBe("blocked");
  expect(existsSync(join(f.repo, ".git/info/factory-reviewed/change.json"))).toBe(false);
  assertLocal(f);
}, 90_000);

it("@req REQ-BG-007 leaves a concurrently created legacy destination branch untouched", () => {
  const f = project("{}");
  const observerPath = gitObserver(f, '#!/bin/sh\nfor arg; do if [ "$arg" = push ]; then command -p git --git-dir "$BARE" update-ref refs/heads/agent/change "$BASE" || exit 1; break; fi; done\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const base = f.head();
  const r = f.run(["publish", task], { PATH: observerPath, BASE: base, BARE: f.origin });
  expect(r.code).not.toBe(0);
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", "refs/heads/agent/change")).toBe(base);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-SO-001 preserves legacy publication with an untracked operator hook", () => {
  const f = project("{}");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  put(f.repo, ".git/hooks/pre-push", "#!/bin/sh\nexit 1\n", 0o755);
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code, r.out).toBe(0);
  expect(f.remoteRefs()).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["immediate", "delayed"])("@req REQ-SO-002 @req REQ-SO-010 preserves evidence and reports a remote-only policy error for %s publication", mode => {
  const f = project();
  const other = join(f.root, "maintainer");
  checkedGit(f, "clone", "-q", f.origin, other);
  put(other, "factory.config.json", '{"policy":{"badKey":true}}');
  checkedGit(f, "-C", other, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-qam", "invalid policy");
  checkedGit(f, "-C", other, "push", "origin", "main");
  if (mode === "delayed") expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const r = mode === "immediate" ? cli(f, "dispatch", "run", task, "--publish") : cli(f, "dispatch", "publish", task);
  expect(r.code, r.out).toBe(2);
  expect(r.out).toContain("policy.badKey");
  expect(existsSync(join(f.repo, ".git/info/factory-reviewed/change.json"))).toBe(true);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(0);
  checkedGit(f, "-C", other, "-c", "user.name=test", "-c", "user.email=test@example.test", "revert", "--no-edit", "HEAD");
  checkedGit(f, "-C", other, "push", "origin", "main");
  expect(cli(f, "dispatch", "publish", task).code).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-007 binds legacy hook dependencies to the recorded run base", () => {
  const f = project("{}");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexit 0\n", 0o755);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "initial hook");
  const older = f.head();
  checkedGit(f, "commit", "-qm", "run base", "--allow-empty");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const ready = f.ledger().at(-1);
  put(f.repo, ".harness/runs.jsonl", JSON.stringify({ ...ready, base: older }) + "\n");
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("differs from recorded evidence");
  assertLocal(f);
}, 90_000);

it.each(["policy", "legacy"])("@req REQ-BG-007 pins the hook location even for identical executable blobs (%s)", mode => {
  const f = project(mode === "legacy" ? "{}" : undefined);
  for (const dir of ["first", "second"]) put(f.repo, dir + "/pre-push", "#!/bin/sh\nexit 0\n", 0o755);
  checkedGit(f, "add", "first", "second");
  checkedGit(f, "commit", "-qm", "two equivalent checks");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", "first");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  checkedGit(f, "config", "core.hooksPath", "second");
  const changed = cli(f, "dispatch", "publish", task);
  expect(changed.code).not.toBe(0);
  expect(changed.out).toContain("pre-push hook enrollment changed");
  assertLocal(f);
  checkedGit(f, "config", "core.hooksPath", "first");
  const retry = cli(f, "dispatch", "publish", task);
  if (mode === "legacy") expect(retry.code, retry.out).toBe(0);
  else {
    expect(retry.code).not.toBe(0);
    assertLocal(f);
  }
}, 90_000);

it("@req REQ-BG-007 refuses a replacement hook blob at the enrolled path", () => {
  const f = project();
  const path = ".githooks/pre-push";
  put(f.repo, path, "#!/bin/sh\nexit 0\n", 0o755);
  checkedGit(f, "add", path);
  checkedGit(f, "commit", "-qm", "initial check");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const remoteBefore = f.remoteRefs();
  const receipt: unknown = JSON.parse(readFileSync(join(f.repo, ".git/info/factory-reviewed/change.json"), "utf8"));
  expect(receipt).toMatchObject({ hook: { oid: checkedGit(f, "rev-parse", "HEAD:" + path) } });
  put(f.repo, path, "#!/bin/sh\n# revised check\nexit 0\n", 0o755);
  checkedGit(f, "commit", "-qam", "revise hook");
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("trusted committed executable");
  expect(f.outcome(task)).toBe("blocked");
  expect(f.remoteRefs()).toBe(remoteBefore);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 uses the selected remote's receivepack for the reviewed SSH push", () => {
  const f = project();
  checkedGit(f, "config", "remote.origin.receivepack", "team-receive --reviewed");
  const ssh = `#!/bin/sh
for request; do :; done
case "$request" in
  "git-upload-pack '/team/fixture.git'") exec git-upload-pack "${f.origin}" ;;
  "team-receive --reviewed '/team/fixture.git'") exec git-receive-pack "${f.origin}" ;;
  *) exit 1 ;;
esac
`;
  put(f.fakes, "local-ssh", ssh, 0o755);
  const r = cli(f, "dispatch", "run", task, "--publish");
  expect(r.code, r.out).toBe(0);
  expect(f.remoteRefs()).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

function writeOldLedger(f: Project) {
  const rows = f.ledger().map(({ generation, ...entry }) => entry);
  put(f.repo, ".harness/runs.jsonl", rows.map(row => JSON.stringify(row)).join("\n") + "\n");
}

// Represent the files an older dispatcher actually left on disk.
function preUpgradeLedger(f: Project) {
  writeOldLedger(f);
  unlinkSync(join(f.repo, ".git/info/factory-reviewed/change.json.generation"));
}

it.each(["base and tip", "unbound branch", "ledger only", "different reviewed tip"])("@req REQ-BG-007 verifies migrated tips before publication with %s evidence", format => {
  const f = project("{}");
  checkedGit(f, "remote", "set-url", "origin", f.origin);
  checkedGit(f, "config", "--unset", "core.sshCommand");
  if (format === "base and tip") {
    put(f.repo, "tools/draft.mjs", "#!/usr/bin/env node\n" + readFileSync(join(f.fakes, "gh.mjs"), "utf8"), 0o755);
    f.setConfig({ baseBranch: "main", gh: ["./tools/draft.mjs"] });
    checkedGit(f, "push", "origin", "main");
  }
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  preUpgradeLedger(f);
  checkedGit(f, "switch", "-c", "other-work");
  const record = ".git/info/factory-reviewed/change.json.base";
  if (format === "base and tip" || format === "unbound branch") put(f.repo, record, JSON.stringify({ base: f.head(), tip }));
  else if (format === "different reviewed tip") put(f.repo, record, JSON.stringify({ base: f.head(), tip: f.head(), baseBranch: "main" }));
  else unlinkSync(join(f.repo, record));
  // An existing migration snapshot alone cannot attest to a reviewed tip.
  put(f.repo, ".git/info/factory-pre-upgrade.json", JSON.stringify([{ task, base: f.head(), tip }]));
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("run the task again");
  if (format === "base and tip") expect(r.out).toContain("missing pre-worker publisher PATH binding");
  assertLocal(f);
}, 90_000);

it.each(["base", "HEAD"])("@req REQ-BG-007 requires new evidence when only %s contains a possible pre-upgrade hook", where => {
  const f = project("{}");
  const path = "custom/pre-push";
  function installHook() {
    put(f.repo, path, "#!/bin/sh\nexit 0\n", 0o755);
    checkedGit(f, "add", path);
    checkedGit(f, "commit", "-qm", "install team hook");
  }
  if (where === "base") {
    installHook();
    checkedGit(f, "config", "core.hooksPath", "custom");
  }
  checkedGit(f, "push", "origin", "main");
  const base = f.head();
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  preUpgradeLedger(f);
  put(f.repo, ".git/info/factory-reviewed/change.json.base", JSON.stringify({ base, tip, baseBranch: "main" }));
  if (where === "base") {
    checkedGit(f, "config", "--unset", "core.hooksPath");
    checkedGit(f, "rm", path);
    checkedGit(f, "commit", "-qm", "retire team hook");
  } else installHook();
  const r = cli(f, "dispatch", "publish", task);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("run the task again");
  expect(f.remoteRefs().trim()).toBe(base + "\trefs/heads/main");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["missing receipt", "older receipt", "stale generation", "missing ledger generation", "only old-format ledger remains"])(
  "@req REQ-BG-007 refuses current policy-free publication before contacting the transport with a %s", problem => {
    const f = project("{}");
    expect(cli(f, "dispatch", "run", task).code).toBe(0);
    const record = ".git/info/factory-reviewed/change.json.base";
    if (problem === "stale generation") {
      const receipt: Record<string, unknown> = JSON.parse(readFileSync(join(f.repo, record), "utf8"));
      put(f.repo, record, JSON.stringify({ ...receipt, generation: "previous-run" }));
    } else if (problem === "older receipt") {
      put(f.repo, record, JSON.stringify({ base: f.head(), tip: checkedGit(f, "rev-parse", "agent/change") }));
    } else {
      unlinkSync(join(f.repo, record));
      if (problem === "missing ledger generation" || problem === "only old-format ledger remains") {
        if (problem === "only old-format ledger remains") unlinkSync(join(f.repo, ".git/info/factory-reviewed/change.json.generation"));
        writeOldLedger(f);
      }
    }
    const marker = join(f.root, "remote-contact");
    put(f.fakes, "record-contact", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
    const r = f.run(["publish", task], { GIT_SSH_COMMAND: join(f.fakes, "record-contact"), CONTACT: marker });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("current run receipt");
    expect(existsSync(marker)).toBe(false);
    assertLocal(f);
  }, 90_000);

it.each(["only", "on-demand"])("@req REQ-BG-007 disables submodule recursion for a push configured as %s", setting => {
  const f = project("{}");
  checkedGit(f, "config", "push.recurseSubmodules", setting);
  const observerPath = gitObserver(f, '#!/bin/sh\nfor arg; do if [ "$arg" = push ]; then printf "%s\\n" "$@" > "$PUSH_ARGS"; break; fi; done\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const log = join(f.root, "push-args");
  const r = f.run(["publish", task], { PATH: observerPath, PUSH_ARGS: log });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(log, "utf8").split("\n")).toContain("--recurse-submodules=no");
  expect(f.remoteRefs()).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-007 binds the policy-free draft baseBranch before any remote contact", () => {
  const f = project("{}");
  checkedGit(f, "push", "origin", "HEAD:refs/heads/alternate");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const before = f.remoteRefs();
  const rows = f.ledger().map(row => ({ ...row, baseBranch: "alternate" }));
  put(f.repo, ".harness/runs.jsonl", rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const marker = join(f.root, "contact");
  put(f.fakes, "record-contact", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
  const r = f.run(["publish", task], { GIT_SSH_COMMAND: join(f.fakes, "record-contact"), CONTACT: marker });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("recorded evidence");
  expect(existsSync(marker)).toBe(false);
  expect(f.remoteRefs()).toBe(before);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["unchanged", "changed"])("@req REQ-BG-007 verifies the pinned submodule helper with an %s interpreter", state => {
  const f = project();
  const source = join(f.root, "helper-source");
  const nested = join(f.root, "nested-source");
  checkedGit(f, "init", "-q", nested);
  put(nested, "policy.txt", "pinned policy\n");
  checkedGit(f, "-C", nested, "add", ".");
  checkedGit(f, "-C", nested, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-qm", "pinned policy");
  checkedGit(f, "init", "-q", source);
  checkedGit(f, "-C", source, "-c", "protocol.file.allow=always", "submodule", "add", nested, "data");
  put(f.root, "external/submodule-runtime", '#!/bin/sh\nexec /bin/sh "$@"\n', 0o755);
  put(source, "check", '#!/usr/bin/env submodule-runtime\n[ -z "$GH_TOKEN$GITHUB_TOKEN$SSH_AUTH_SOCK" ] && grep -qx "pinned policy" data/policy.txt && git rev-parse HEAD > "$1"\n', 0o755);
  checkedGit(f, "-C", source, "add", "check");
  checkedGit(f, "-C", source, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-qm", "pinned helper");
  const pin = checkedGit(f, "-C", source, "rev-parse", "HEAD");
  checkedGit(f, "-c", "protocol.file.allow=always", "submodule", "add", "--name", "team-check", source, "tools/helper");
  checkedGit(f, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive");
  const mark = join(f.root, "hook-pin");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\ncd tools/helper && exec ./check " + JSON.stringify(mark) + "\n", 0o755);
  put(f.repo, "tools/git-command", '#!/bin/sh\ncommand -p git "$@"\n', 0o755);
  checkedGit(f, "add", "tools/git-command");
  checkedGit(f, "add", ".githooks");
  checkedGit(f, "commit", "-qm", "install hook and pin");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const log = join(f.root, "verified-git.log");
  put(f.root, "first/placeholder", "");
  symlinkSync(join(f.repo, "tools/git-command"), join(f.root, "first/git"));
  put(f.root, "external/git", `#!/bin/sh
if [ "$GIT_ALLOW_PROTOCOL" = file ]; then echo "$*" >> "${log}"; fi
command -p git "$@"
`, 0o755);
  const path = [join(f.root, "first"), join(f.root, "external"), process.env.PATH].join(delimiter);
  expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  checkedGit(f, "submodule", "deinit", "-f", "--", "tools/helper");
  checkedGit(f, "-C", source, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "later upstream tip");
  if (state === "changed") put(f.root, "external/submodule-runtime", "#!/bin/sh\nexit 19\n", 0o755);
  const r = f.run(["publish", task], { PATH: path, GH_TOKEN: "fixture-only" });
  if (state === "changed") {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("publisher PATH");
    expect(existsSync(mark)).toBe(false);
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
    expect(f.ghCalls()).toHaveLength(0);
    return;
  }
  expect(r.code, r.out).toBe(0);
  const calls = readFileSync(log, "utf8").split("\n");
  const checkouts = calls.filter(call => call.includes("clone --quiet")).length;
  expect(checkouts).toBeGreaterThan(0);
  expect(calls.filter(call => call.includes("--git-common-dir"))).toHaveLength(checkouts);
  expect(calls.filter(call => call.includes("ls-files --stage"))).toHaveLength(3 * checkouts);
  expect(calls.filter(call => call.includes("--blob HEAD:.gitmodules"))).toHaveLength(2 * checkouts);
  expect(calls.filter(call => call.includes("fetch --quiet --depth=1"))).toHaveLength(2 * checkouts);
  expect(readFileSync(mark, "utf8").trim()).toBe(pin);
  expect(f.remoteRefs()).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-007 refuses an explicit upstream draft when a mirror cannot identify the fork owner", () => {
  const f = project("{}");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  // The upstream has a matching branch, but the push mirror has no GitHub identity.
  checkedGit(f, "push", "origin", "agent/change");
  const mirror = join(f.root, "mirror.git");
  checkedGit(f, "clone", "--bare", f.origin, mirror);
  checkedGit(f, "remote", "set-url", "--push", "origin", mirror);
  const r = f.run(["publish", task], { GH_REPO: "forge.example/team/fixture" });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("verify the push repository owner");
  expect(checkedGit(f, "--git-dir", mirror, "rev-parse", "refs/heads/agent/change")).toBe(tip);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["registered", "migrated"])("@req REQ-BG-007 binds publisher argv for a %s run when live configuration changes", kind => {
  const f = project("{}");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  if (kind === "migrated") {
    preUpgradeLedger(f);
    put(f.repo, ".git/info/factory-reviewed/change.json.base", JSON.stringify({
      base: f.head(), tip: checkedGit(f, "rev-parse", "agent/change"), baseBranch: "main"
    }));
  }
  // Both commands are harmless fixture publishers; only the original should receive a draft.
  f.setConfig({ gh: ["node", "-e", "process.exit(29)"] });
  const remote = f.remoteRefs();
  const r = cli(f, "dispatch", "publish", task);
  if (kind === "registered") {
    expect(r.code, r.out).toBe(0);
    expect(f.ghCalls()).toHaveLength(1);
  } else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("cannot establish the migrated publisher");
    expect(f.remoteRefs()).toBe(remote);
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each(["selected", "all"])("@req REQ-BG-007 invalidates a prior ready receipt before task validation for %s tasks", selection => {
  const f = project("{}");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const savedLedger = readFileSync(join(f.repo, ".harness/runs.jsonl"), "utf8");
  const remote = f.remoteRefs();
  put(f.repo, "tasks/change.md", "incomplete task definition\n");
  expect(cli(f, "dispatch", "run", selection === "all" ? "--all" : task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("refused");
  put(f.repo, ".harness/runs.jsonl", savedLedger);
  const denied = cli(f, "dispatch", "publish", task);
  expect(denied.code).not.toBe(0);
  expect(denied.out).toContain("current run receipt");
  expect(f.remoteRefs()).toBe(remote);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);
