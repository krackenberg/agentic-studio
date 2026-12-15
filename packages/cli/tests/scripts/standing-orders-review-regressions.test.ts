import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { allowed, assertLocal, checkedGit, cli, decision, project, rule, task } from "./standing-orders-helpers";
import { gitObserver } from "./standing-orders-helpers";

it("@req REQ-SO-003 accepts equivalent CRLF command configuration without changing the committed commands", () => {
  const f = project();
  checkedGit(f, "config", "core.autocrlf", "true");
  rmSync(join(f.repo, "dispatch.config.json"));
  checkedGit(f, "checkout-index", "-f", "--", "dispatch.config.json");
  expect(readFileSync(join(f.repo, "dispatch.config.json"), "utf8")).toContain("\r\n");
  const r = cli(f, "dispatch", "run", task);
  expect(r.code, r.out).toBe(0);
  expect(f.outcome(task)).toBe("ready");
}, 90_000);

it("@req REQ-SO-003 refuses a working-only change in dispatch.config.json", () => {
  const f = project();
  put(f.repo, "dispatch.config.json", readFileSync(join(f.repo, "dispatch.config.json"), "utf8") + " ");
  expect(cli(f, "dispatch", "run", task).code).toBe(2);
  expect(f.attempts(task)).toBe(0);
  assertLocal(f);
});

it.each(["commit", "index", "working tree"])("@req REQ-SO-006 classifies a net modification against the base at the %s boundary", boundary => {
  const f = project(JSON.stringify({ policy: { changeClasses: [
    rule("move", ["src/**"], "A1", ["add", "delete"]), rule("manual", ["src/**"], "A0", ["modify"]),
  ] } }));
  const path = "src/keep.txt";
  const commands = [["rm", "--cached", path], ["commit", "-qm", "remove"]];
  if (boundary !== "working tree") commands.push(["add", path]);
  if (boundary === "commit") commands.push(["commit", "-qm", "restore with changes"]);
  f.plan(task, [{ ...allowed, write: { [path]: "updated" }, git: commands }]);
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("blocked");
  expect(decision(f)[0]).toContain('"policyKind":"modify"');
  expect(existsSync(join(f.wt(task), ".harness/log.jsonl"))).toBe(false);
  expect(existsSync(join(f.fakes, "plans/review-change.env"))).toBe(false);
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-006 rejects setup that commits tracked changes before worker startup", () => {
  const setup = ["sh", "-ec", "echo updated > src/keep.txt && git -c user.name=setup -c user.email=setup@example.test commit -qam setup"];
  const f = project(undefined, { config: { setup } });
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain("setup changed files");
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-009 targets the reviewed repository even with a different gh default", () => {
  const f = project();
  const r = f.run(["run", task, "--publish"], { GH_REPO: "forge.example/other/project" });
  expect(r.code, r.out).toBe(0);
  const args: string[] = f.ghCalls()[0].argv;
  expect(args).toContain("--repo");
  expect(args[args.indexOf("--repo") + 1]).toBe("forge.example/team/fixture");
}, 90_000);

it("@req REQ-SO-009 refuses publication before pushing to an unresolved PR destination", () => {
  const f = project();
  checkedGit(f, "remote", "set-url", "origin", f.origin);
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-010 preserves evidence for a retry after transport fails fetching the target", () => {
  const f = project();
  const bin = join(f.root, "bin");
  const env = { PATH: bin + delimiter + process.env.PATH, DISPATCH_TIMEOUT_UNIT_MS: "3000" };
  put(bin, "git", '#!/bin/sh\ncase " $* " in *" --no-write-fetch-head "*) command -p git "$@"; exit $?;; esac\nfor arg; do if [ "$arg" = fetch ]; then [ "$FAIL_FETCH" = 1 ] && exit 42; printf "%s\\n" "$@" > "$FETCH_LOG"; break; fi; done\ncommand -p git "$@"\n', 0o755);
  expect(f.run(["run", task], env).code).toBe(0);
  const other = join(f.root, "maintainer");
  checkedGit(f, "clone", "-q", f.origin, other);
  checkedGit(f, "-C", other, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "advance");
  checkedGit(f, "-C", other, "push", "origin", "main");
  f.run(["publish", task], { ...env, FAIL_FETCH: "1" });
  expect(f.outcome(task)).toBe("publish-failed");
  expect(decision(f)[0]).toMatch(/fetch/i);
  expect(f.ghCalls()).toHaveLength(0);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  checkedGit(f, "config", "fetch.recurseSubmodules", "true");
  const fetchLog = join(f.root, "fetch-args");
  const retried = f.run(["publish", task], { ...env, FETCH_LOG: fetchLog });
  expect(retried.code, retried.out).toBe(0);
  expect(readFileSync(fetchLog, "utf8").split("\n")).toContain("--no-recurse-submodules");
  expect(f.attempts(task)).toBe(1);
}, 90_000);

it("@req REQ-SO-003 refuses expanded Git metadata in authority files for run and delayed publication", () => {
  const f = project();
  f.setConfig({ description: "$Id$" });
  put(f.repo, ".gitattributes", "dispatch.config.json ident\n");
  checkedGit(f, "add", ".gitattributes");
  checkedGit(f, "commit", "-qm", "record checkout metadata");
  checkedGit(f, "push", "origin", "main");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  // A normal checkout expands the identifier in a descriptive field only. Git
  // hashes it to the original blob, but the authority file has different bytes.
  rmSync(join(f.repo, "dispatch.config.json"));
  checkedGit(f, "checkout-index", "-f", "--", "dispatch.config.json");
  expect(readFileSync(join(f.repo, "dispatch.config.json"), "utf8")).toMatch(/\$Id: [a-f0-9]+ \$/);
  expect(checkedGit(f, "hash-object", "--path", "dispatch.config.json", "dispatch.config.json"))
    .toBe(checkedGit(f, "rev-parse", "HEAD:dispatch.config.json"));
  expect(cli(f, "dispatch", "run", task).code).toBe(2);
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  expect(f.attempts(task)).toBe(1);
  assertLocal(f);
}, 90_000);

it.each(["symlink", "invalid receipt"])("@req REQ-SO-010 records a delayed refusal for %s and requires a fresh run", scenario => {
  const f = project();
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const path = join(f.repo, "dispatch.config.json");
  const original = readFileSync(path, "utf8");
  if (scenario === "symlink") {
    put(f.root, "saved.json", original);
    rmSync(path);
    symlinkSync(join(f.root, "saved.json"), path);
  } else {
    put(f.repo, ".git/info/factory-reviewed/change.json", "truncated");
  }
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  expect(cli(f, "dispatch", "status").out).toMatch(/change\s+blocked/);
  if (scenario === "invalid receipt") {
    const ready = f.ledger().find(e => e.outcome === "ready");
    const blocked = f.ledger().at(-1);
    expect(blocked?.worktree).toBe(ready?.worktree);
    expect(blocked?.policyLevel).toBe(ready?.policyLevel);
    expect(blocked?.executionCeiling).toBe(ready?.executionCeiling);
    const status = cli(f, "dispatch", "status").out;
    expect(status).toContain("worktree: " + ready?.worktree);
    expect(status).toContain("policy: A1, execution ceiling A1");
    expect(blocked).not.toHaveProperty("summary");
  }
  expect(existsSync(join(f.repo, ".git/info/factory-reviewed/change.json"))).toBe(false);
  if (scenario === "symlink") {
    rmSync(path);
    put(f.repo, "dispatch.config.json", original);
  }
  expect(cli(f, "dispatch", "publish", task).code).not.toBe(0);
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-001 preserves the policy-free local transport and custom publisher", () => {
  const f = project("{}");
  checkedGit(f, "remote", "set-url", "origin", f.origin);
  expect(cli(f, "dispatch", "run", task, "--publish").code).toBe(0);
  expect(f.outcome(task)).toBe("published");
  expect(f.ghCalls()[0].argv).not.toContain("--repo");
}, 90_000);

it("@req REQ-BG-007 binds a GitHub draft to the effective push URL when the fetch URL differs", () => {
  const f = project("{}");
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@fetch.example/other/project.git");
  checkedGit(f, "remote", "set-url", "--push", "origin", "ssh://git@push.example/team/fixture.git");
  expect(cli(f, "dispatch", "run", task, "--publish").code).toBe(0);
  const args: string[] = f.ghCalls()[0].argv;
  expect(args[args.indexOf("--repo") + 1]).toBe("push.example/team/fixture");
  expect(f.remoteRefs()).toContain("refs/heads/agent/" + task);
}, 90_000);

it("@req REQ-SO-009 refuses multiple push URLs without writing either ref", () => {
  const f = project();
  checkedGit(f, "remote", "set-url", "--add", "--push", "origin", "ssh://git@forge.example/team/fixture.git");
  checkedGit(f, "remote", "set-url", "--add", "--push", "origin", "ssh://git@other.example/team/fixture.git");
  cli(f, "dispatch", "run", task, "--publish");
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-003 rejects manual CRLF changes when checkout preserves LF", () => {
  const f = project();
  checkedGit(f, "config", "core.autocrlf", "false");
  const text = readFileSync(join(f.repo, "dispatch.config.json"), "utf8");
  put(f.repo, "dispatch.config.json", text.replaceAll("\n", "\r\n"));
  expect(cli(f, "dispatch", "run", task).code).toBe(2);
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-003 rejects undecodable committed dispatcher configuration", () => {
  const f = project();
  const path = join(f.repo, "dispatch.config.json");
  const rest = readFileSync(path, "utf8").trimStart().slice(1);
  writeFileSync(path, Buffer.concat([Buffer.from('{"description":"'), Buffer.from([0x80]), Buffer.from('",' + rest)]));
  checkedGit(f, "add", "dispatch.config.json");
  checkedGit(f, "commit", "-qm", "record config");
  const r = cli(f, "dispatch", "run", task);
  expect(r.out).toContain("invalid UTF-8");
  expect(r.code).toBe(2);
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-006 rejects setup commits even when setup restores the original tree", () => {
  const setup = ["sh", "-ec", "echo updated > src/keep.txt && git -c user.name=setup -c user.email=setup@example.test commit -qam setup && git -c user.name=setup -c user.email=setup@example.test revert --no-edit HEAD"];
  const f = project(undefined, { config: { setup } });
  cli(f, "dispatch", "run", task);
  expect(f.outcome(task)).toBe("failed");
  expect(decision(f)[0]).toContain("setup changed files");
  expect(f.attempts(task)).toBe(0);
}, 90_000);

it("@req REQ-SO-001 supports custom publication over a nonstandard SSH port without policy", () => {
  const f = project("{}");
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@forge.example:2222/team/fixture.git");
  expect(cli(f, "dispatch", "run", task, "--publish").code).toBe(0);
  expect(f.ghCalls()[0].argv).not.toContain("--repo");
}, 90_000);

it("@req REQ-SO-009 uses the resolved endpoint once across Git and draft creation", () => {
  const f = project();
  checkedGit(f, "remote", "set-url", "origin", "trial:fixture.git");
  checkedGit(f, "config", "url.ssh://git@forge.example/team/.insteadOf", "trial:");
  checkedGit(f, "config", "url.ssh://git@other.example/other/.insteadOf", "ssh://git@forge.example/team/");
  const r = cli(f, "dispatch", "run", task, "--publish");
  expect(r.code, r.out).toBe(0);
  expect(f.remoteRefs()).toContain("refs/heads/agent/" + task);
  expect(f.ghCalls()[0].argv).toContain("forge.example/team/fixture");
}, 90_000);

it.each(["ignored replacement", "unchanged CRLF checkout"])("@req REQ-SO-005 classifies an index deletion with an %s", scenario => {
  const path = "src/keep.txt";
  const f = project(JSON.stringify({ policy: { changeClasses: [
    rule("moves", ["src/**"], "A1", ["add", "delete"]), rule("manual", ["src/**"], "A0", ["modify"]),
  ] } }));
  if (scenario === "ignored replacement") {
    put(f.repo, ".gitignore", readFileSync(join(f.repo, ".gitignore"), "utf8") + path + "\n");
  } else {
    put(f.repo, ".gitattributes", path + " text eol=crlf\n");
  }
  checkedGit(f, "add", "-A");
  checkedGit(f, "commit", "-qm", "set checkout conventions");
  f.plan(task, [{ ...allowed, write: scenario === "ignored replacement" ? { [path]: "updated\n" } : allowed.write,
    git: [["rm", "--cached", path]] }]);
  const r = cli(f, "dispatch", "run", task);
  if (scenario === "ignored replacement") {
    expect(f.outcome(task), r.out).toBe("blocked");
    expect(decision(f)[0]).toContain('"policyKind":"modify"');
    expect(existsSync(join(f.wt(task), ".harness/log.jsonl"))).toBe(false);
  } else {
    expect(readFileSync(join(f.wt(task), path), "utf8")).toBe("keep\r\n");
    expect(f.outcome(task), r.out).toBe("ready");
  }
}, 90_000);

it("@req REQ-BG-007 uses the reviewed commit ID as the policy-free push source", () => {
  const f = project("{}");
  const observerPath = gitObserver(f, '#!/bin/sh\nfor arg; do if [ "$arg" = push ]; then printf "%s\\n" "$@" > "$PUSH_ARGS"; break; fi; done\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "refs/heads/agent/" + task);
  const log = join(f.root, "push-args");
  const r = f.run(["publish", task], { PATH: observerPath, PUSH_ARGS: log });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(log, "utf8").split("\n")).toContain(tip + ":refs/heads/agent/" + task);
  expect(f.remoteRefs()).toContain(tip + "\trefs/heads/agent/" + task);
}, 90_000);

it("@req REQ-SO-001 binds stock gh to github.com when using GitHub SSH over port 443", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@ssh.github.com:443/team/fixture.git");
  put(f.fakes, "gh", '#!/bin/sh\nexec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"\n', 0o755);
  const env = { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: "" };
  const mismatch = f.run(["run", task, "--publish"], { ...env, FIXTURE_API_TIP: f.head() });
  expect(mismatch.out).toContain("verify the selected draft head");
  expect(f.ghCalls()).toHaveLength(0);
  const r = f.run(["publish", task], env);
  expect(r.code, r.out).toBe(0);
  const args: string[] = f.ghCalls()[0].argv;
  expect(args[args.indexOf("--repo") + 1]).toBe("github.com/team/fixture");
  expect(f.remoteRefs()).toContain("refs/heads/agent/" + task);
}, 90_000);

it("@req REQ-SO-009 checks the original policy before contacting a remote from a legacy checkout", () => {
  const f = project();
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  rmSync(join(f.repo, ".git/info/factory-reviewed/change.json"));
  checkedGit(f, "checkout", "--detach", "HEAD^");
  const marker = join(f.root, "contact");
  put(f.fakes, "record-contact", '#!/bin/sh\ntouch "$CONTACT"\nexit 1\n', 0o755);
  const r = f.run(["publish", task], { GIT_SSH_COMMAND: join(f.fakes, "record-contact"), CONTACT: marker });
  expect(existsSync(marker), r.out).toBe(false);
  expect(f.outcome(task)).toBe("blocked");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-SO-005 checks replacement bytes without asking Git to run path filters", () => {
  const f = project();
  const original = process.env.PATH ?? "";
  const marker = join(f.root, "filtered-hash");
  // Observe the Git invocation, with no external filter installed.
  put(f.fakes, "git", '#!/bin/sh\ncase " $* " in *" hash-object --path "*) touch "$MARKER";; esac\ncommand -p git "$@"\n', 0o755);
  f.plan(task, [{ ...allowed, git: [["rm", "--cached", "src/keep.txt"]] }]);
  const r = f.run(["run", task], { PATH: f.fakes + delimiter + original, MARKER: marker });
  expect(existsSync(marker), r.out).toBe(false);
  expect(f.outcome(task), r.out).toBe("ready");
}, 90_000);

it("@req REQ-SO-005 permits a file to become a directory containing allowed regular files", () => {
  const f = project();
  f.plan(task, [{ ...allowed, write: { "src/section/intro.md": "Introduction\n" },
    git: [["rm", "src/keep.txt"], ["add", "src/section"], ["mv", "src/section", "src/keep.txt"]] }]);
  const r = cli(f, "dispatch", "run", task);
  expect(f.outcome(task), r.out).toBe("ready");
  expect(checkedGit(f, "show", "agent/change:src/keep.txt/intro.md")).toBe("Introduction");
}, 90_000);

it("@req REQ-SO-001 uses explicit GH_REPO for legacy stock gh on a custom SSH port", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@forge.example:2222/team/fixture.git");
  put(f.fakes, "gh", '#!/bin/sh\nexec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"\n', 0o755);
  const repository = "forge.example/team/fixture";
  const env = { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: repository };
  const mismatch = f.run(["run", task, "--publish"], { ...env, FIXTURE_API_TIP: f.head() });
  expect(mismatch.code).not.toBe(0);
  expect(mismatch.out).toContain("verify the selected draft head");
  expect(f.ghCalls()).toHaveLength(0);
  const r = f.run(["publish", task], env);
  expect(r.code, r.out).toBe(0);
  expect(f.ghCalls()[0].env.GH_REPO).toBe(repository);
  expect(f.ghCalls()[0].argv).not.toContain("--repo");
  expect(f.remoteRefs()).toContain("refs/heads/agent/" + task);
}, 90_000);

it("@req REQ-SO-009 refuses an unresolved stock gh destination with policy", () => {
  const f = project(undefined, { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", "ssh://git@forge.example:2222/team/fixture.git");
  const r = f.run(["run", task, "--publish"], { GH_REPO: "team/fixture" });
  expect(r.code, r.out).not.toBe(0);
  expect(f.outcome(task)).toBe("blocked");
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-005 refuses a replacement with a literal filter attribute", () => {
  const f = project();
  put(f.repo, ".gitattributes", "src/keep.txt filter=unspecified\n");
  checkedGit(f, "add", ".gitattributes");
  checkedGit(f, "commit", "-qm", "record checkout convention");
  f.plan(task, [{ ...allowed, write: { "src/keep.txt": "changed" }, git: [["rm", "--cached", "src/keep.txt"]] }]);
  const r = cli(f, "dispatch", "run", task);
  expect(f.outcome(task), r.out).toBe("failed");
  expect(decision(f)[0]).toContain("cannot verify filtered replacement");
  expect(existsSync(join(f.wt(task), ".harness/log.jsonl"))).toBe(false);
}, 90_000);

it("@req REQ-BG-007 refuses embedded HTTPS credentials before launching Git transport", () => {
  const f = project("{}");
  expect(cli(f, "dispatch", "run", task).code).toBe(0);
  const marker = join(f.root, "transport-started");
  const placeholder = "fixture-password";
  checkedGit(f, "remote", "set-url", "--push", "origin", "https://example:" + placeholder + "@fixture.invalid/team/project");
  // Record a transport attempt without opening a network connection.
  put(f.fakes, "git", '#!/bin/sh\nfor arg; do if [ "$arg" = ls-remote ]; then touch "$MARKER"; exit 1; fi; done\ncommand -p git "$@"\n', 0o755);
  const r = f.run(["publish", task], { PATH: f.fakes + delimiter + process.env.PATH, MARKER: marker });
  expect(r.code).not.toBe(0);
  expect(existsSync(marker), r.out).toBe(false);
  expect(r.out).toMatch(/credential helper/i);
  expect(r.out + JSON.stringify(f.ledger())).not.toContain(placeholder);
  assertLocal(f);
}, 90_000);

it("@req REQ-SO-005 classifies replacement content with an explicitly disabled filter", () => {
  const f = project(JSON.stringify({ policy: { changeClasses: [
    rule("moves", ["src/**"], "A1", ["add", "delete"]), rule("manual", ["src/**"], "A0", ["modify"]),
  ] } }));
  put(f.repo, ".gitattributes", "src/keep.txt -filter\n");
  checkedGit(f, "add", ".gitattributes");
  checkedGit(f, "commit", "-qm", "disable checkout filtering");
  f.plan(task, [{ ...allowed, write: { "src/keep.txt": "updated" }, git: [["rm", "--cached", "src/keep.txt"]] }]);
  const r = cli(f, "dispatch", "run", task);
  expect(f.outcome(task), r.out).toBe("blocked");
  expect(decision(f)[0]).toContain('"policyKind":"modify"');
}, 90_000);

it("@req REQ-SO-001 infers the legacy draft repository for a local push URL", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  checkedGit(f, "remote", "set-url", "origin", "https://github.com/team/fixture.git");
  checkedGit(f, "remote", "set-url", "--push", "origin", f.origin);
  put(f.fakes, "gh", '#!/bin/sh\nexec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"\n', 0o755);
  const env = { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: "" };
  const mismatch = f.run(["run", task, "--publish"], { ...env, FIXTURE_API_TIP: f.head() });
  expect(mismatch.out).toContain("verify the selected draft head");
  expect(f.ghCalls()).toHaveLength(0);
  const changed = f.run(["publish", task], { ...env, FIXTURE_API_BASE: checkedGit(f, "rev-parse", "agent/change") });
  expect(changed.out).toContain("verify the selected draft base");
  expect(f.ghCalls()).toHaveLength(0);
  const r = f.run(["publish", task], env);
  expect(r.code, r.out).toBe(0);
  const args: string[] = f.ghCalls()[0].argv;
  expect(args).toContain("--draft");
  expect(args).toContain("--repo");
  expect(args[args.indexOf("--repo") + 1]).toBe("github.com/team/fixture");
  expect(f.remoteRefs()).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
}, 90_000);

it("@req REQ-SO-009 refuses local mirror inference if the remote base adopted policy", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  put(f.fakes, "gh", '#!/bin/sh\nexec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"\n', 0o755);
  const env = { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: "" };
  checkedGit(f, "remote", "set-url", "origin", "https://github.com/team/fixture.git");
  checkedGit(f, "remote", "set-url", "--push", "origin", f.origin);
  expect(f.run(["run", task], env).code).toBe(0);
  const other = join(f.root, "maintainer");
  checkedGit(f, "clone", "-q", f.origin, other);
  put(other, "factory.config.json", JSON.stringify({ policy: { changeClasses: [rule("ordinary", ["src/**"], "A1")] } }));
  checkedGit(f, "-C", other, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-qam", "enable policy");
  checkedGit(f, "-C", other, "push", "origin", "main");
  const r = f.run(["publish", task], env);
  expect(f.outcome(task), r.out).toBe("blocked");
  expect(f.ghCalls()).toHaveLength(0);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
}, 90_000);

it("@req REQ-SO-001 @req REQ-BG-007 verifies the fork-qualified head in the upstream before opening a draft", () => {
  const f = project("{}", { config: { gh: ["gh"] } });
  const upstream = "forge.example/upstream/fixture";
  const branch = "agent/" + task;
  const apiLog = join(f.root, "comparison");
  put(f.fakes, "gh", `#!/bin/sh
if [ "$1" = api ]; then
  if [ "$4" = "repos/upstream/fixture/git/ref/heads/main" ] && [ "$6" = .object.sha ]; then echo "$BASE"; exit; fi
  printf '%s\\n' "$@" > "$API_LOG"
  [ "$GH_REPO" = "forge.example/upstream/fixture" ] || exit 1
  [ "$2" = "--hostname" ] && [ "$3" = "forge.example" ] && [ "$4" = "$ENDPOINT" ] || exit 1
  [ "$5" = "--jq" ] && [ "$6" = 'select(.status == "identical") | .merge_base_commit.sha' ] || exit 1
  printf '%s\\n' "$RESOLVED_TIP"
  exit 0
fi
exec node "$GH_FIXTURES/gh.mjs" "$GH_FIXTURES" "$@"
`, 0o755);
  expect(f.run(["run", task], { PATH: f.fakes + delimiter + process.env.PATH }).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", branch);
  const env = { PATH: f.fakes + delimiter + process.env.PATH, GH_FIXTURES: f.fakes, GH_REPO: upstream, BASE: f.head(), API_LOG: apiLog,
    ENDPOINT: "repos/upstream/fixture/compare/" + encodeURIComponent(tip + "...team:" + branch) };
  const refused = f.run(["publish", task], { ...env, RESOLVED_TIP: f.head() });
  expect(refused.code).not.toBe(0);
  expect(refused.out).toContain("verify the selected draft head");
  expect(f.remoteRefs()).toContain(tip + "\trefs/heads/" + branch);
  expect(f.ghCalls()).toHaveLength(0);
  const changed = f.run(["publish", task], { ...env, RESOLVED_TIP: tip, BASE: tip });
  expect(changed.out).toContain("verify the selected draft base");
  expect(f.ghCalls()).toHaveLength(0);
  const r = f.run(["publish", task], { ...env, RESOLVED_TIP: tip });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(apiLog, "utf8")).toContain(env.ENDPOINT);
  const calls = f.ghCalls();
  expect(calls).toHaveLength(1);
  const call = calls[0];
  expect(call.env.GH_REPO).toBe(upstream);
  expect(call.argv).toContain("--draft");
  expect(call.argv[call.argv.indexOf("--head") + 1]).toBe("team:" + branch);
}, 90_000);

it.each(["{}", undefined])("@req REQ-BG-002 permits an empty setup commit with policy config %s", raw => {
  const setup = ["git", "-c", "user.name=setup", "-c", "user.email=setup@example.test", "commit", "--allow-empty", "-qm", "setup checkpoint"];
  const f = project(raw, { config: { setup } });
  const r = cli(f, "dispatch", "run", task);
  expect(f.outcome(task), r.out).toBe("ready");
  expect(checkedGit(f, "log", "-1", "--format=%s", "agent/change^")).toBe("setup checkpoint");
}, 90_000);

it("@req REQ-SO-005 permits byte-identical replacements with a named filter", () => {
  const f = project(JSON.stringify({ policy: { changeClasses: [
    rule("moves", ["src/**"], "A1", ["add", "delete"]), rule("manual", ["src/**"], "A0", ["modify"]),
  ] } }));
  put(f.repo, ".gitattributes", "src/keep.txt filter=projecttext\n");
  checkedGit(f, "add", ".gitattributes");
  checkedGit(f, "commit", "-qm", "set checkout convention");
  f.plan(task, [{ ...allowed, git: [["rm", "--cached", "src/keep.txt"]] }]);
  const r = cli(f, "dispatch", "run", task);
  expect(f.outcome(task), r.out).toBe("ready");
  expect(decision(f)[0]).toContain('"policyLevel":"A1"');
}, 90_000);
