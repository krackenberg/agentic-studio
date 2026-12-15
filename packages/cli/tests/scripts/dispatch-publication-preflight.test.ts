import { chmodSync, copyFileSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { draftViewShell, draftViewNode, checkedGit, gitObserver, project, task } from "./standing-orders-helpers";

it.each([["immediate", true], ["delayed", true], ["immediate", false], ["delayed", false]] as const)(
  "@req REQ-SO-009 @req REQ-BG-007 binds the destination before workers for %s publication (policy=%s)", (mode, policy) => {
  const f = policy ? project() : project("{}");
  const settings = put(f.root, "operator.config", "");
  checkedGit(f, "config", "include.path", settings);
  const contact = join(f.root, "transport-called");
  const ssh = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  put(f.fakes, "local-ssh", ssh.replace("for command", 'touch "' + contact + '"\nfor command'), 0o755);
  f.plan(task, [{ write: { "src/job": "ready" }, writeAbs: {
    [settings]: '[url "ssh://git@other.example/"]\n insteadOf = ssh://git@forge.example/\n',
  }, result: "STATUS: done\nSUMMARY: updated\n" }]);
  let r = f.run(["run", task, ...(mode === "immediate" ? ["--publish"] : [])]);
  if (mode === "delayed") {
    expect(r.code, r.out).toBe(0);
    r = f.run(["publish", task]);
  }
  expect(r.code).not.toBe(0);
  expect(f.outcome(task)).toBe(policy ? "blocked" : "publish-failed");
  expect(existsSync(contact)).toBe(false);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["publisher", "transport"])("@req REQ-BG-007 verifies the run-base %s interpreter before remote discovery", role => {
  const f = project("{}");
  const interpreter = join(f.root, "runtime");
  copyFileSync(process.execPath, interpreter);
  chmodSync(interpreter, 0o755);
  const program = "./tools/command";
  put(f.repo, program, "#!" + interpreter + "\nprocess.exit(12);\n", 0o755);
  checkedGit(f, "add", program);
  checkedGit(f, "commit", "-qm", "record project command");
  if (role === "publisher") f.setConfig({ gh: [program] });
  checkedGit(f, "push", "origin", "main");
  if (role === "transport") checkedGit(f, "config", "core.sshCommand", program);
  const called = join(f.root, "contact");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + called + '";; esac\ncommand -p git "$@"\n');
  const ready = f.run(["run", task], { PATH: path });
  expect(ready.code, ready.out).toBe(0);
  put(f.root, "runtime", "#!/bin/sh\nexit 19\n", 0o755);
  const result = f.run(["publish", task], { PATH: path });
  expect(result.code).not.toBe(0);
  expect(result.out).toContain("interpreter differs from its pre-worker binding");
  expect(existsSync(called)).toBe(false);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 validates a custom draft URL against the username-bearing HTTPS destination", () => {
  const f = project("{}");
  const url = "https://forge.example/team/fixture/pull/6";
  const adapter = put(f.fakes, "draft", '#!/bin/sh\n' + draftViewShell(f) + 'if [ "$6" = .object.sha ]; then echo "$BASE"; elif [ "$1" = api ]; then echo "$TIP"; else echo "$DRAFT"; fi\n', 0o755);
  f.setConfig({ gh: [adapter] });
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) export GIT_CONFIG_KEY_0="url.$BARE.insteadOf";; esac\ncommand -p git "$@"\n');
  const ready = f.run(["run", task], { PATH: path });
  expect(ready.code, ready.out).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  const env = { PATH: path, BARE: f.origin, TIP: tip, BASE: f.head() };
  const bad = f.run(["publish", task], { ...env, DRAFT: "https://forge.example/team/other/pull/6" });
  expect(bad.code).not.toBe(0);
  expect(bad.out).toContain("valid PR URL for the selected repository");
  expect(f.outcome(task)).toBe("publish-failed");
  const retry = f.run(["publish", task], { ...env, DRAFT: url });
  expect(retry.code, retry.out).toBe(0);
  expect(f.ledger().at(-1)?.pr).toBe(url);
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", "agent/change")).toBe(tip);
}, 90_000);

it("@req REQ-BG-007 uses the enrolled project publisher interpreter after a worker changes the installation", () => {
  const f = project("{}");
  const interpreter = join(f.root, "runtime");
  copyFileSync(process.execPath, interpreter);
  chmodSync(interpreter, 0o755);
  put(f.repo, "tools/draft", "#!" + interpreter + '\n' + draftViewNode(f) + 'console.log("https://forge.example/team/fixture/pull/7");\n', 0o755);
  f.setConfig({ gh: ["./tools/draft"] });
  checkedGit(f, "push", "origin", "main");
  f.plan(task, [{ write: { "src/job": "ready" }, writeAbs: { [interpreter]: "#!/bin/sh\nexit 19\n" },
    result: "STATUS: done\nSUMMARY: updated\n" }]);
  const r = f.run(["run", task, "--publish"]);
  expect(r.code, r.out).toBe(0);
  expect(f.ledger().at(-1)?.pr).toBe("https://forge.example/team/fixture/pull/7");
}, 90_000);

it("@req REQ-BG-007 keeps ready work local when the enrolled publisher is unavailable", () => {
  const f = project("{}");
  f.setConfig({ gh: ["missing-fixture-publisher"] });
  checkedGit(f, "push", "origin", "main");
  const called = join(f.root, "remote-called");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + called + '";; esac\ncommand -p git "$@"\n');
  const ready = f.run(["run", task], { PATH: path });
  expect(ready.code, ready.out).toBe(0);
  const r = f.run(["publish", task], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("cannot locate the registered publisher");
  expect(existsSync(called)).toBe(false);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
}, 90_000);

it.each(["remote", "baseBranch"])("@req REQ-SO-009 rechecks %s at receipt completion", key => {
  const f = project();
  const config = join(f.repo, "dispatch.config.json");
  const original = readFileSync(config, "utf8");
  const changed = put(f.root, "changed.json", JSON.stringify({ ...JSON.parse(original), [key]: "other" }));
  // The worker has exited and the ready record exists. Change the selection
  // at the final shared-ref inspection, before the dispatcher writes its receipt.
  const path = gitObserver(f, `#!/bin/sh
case " $* " in *" for-each-ref "*)
  if grep -q '"outcome":"ready"' "${f.repo}/.harness/runs.jsonl" 2>/dev/null; then cp "${changed}" "${config}"; fi;;
esac
command -p git "$@"`);
  const r = f.run(["run", task], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("the main checkout was modified during the run");
  expect(existsSync(join(f.repo, ".git/info/factory-reviewed/change.json"))).toBe(false);
  put(f.repo, "dispatch.config.json", original);
  const retry = f.run(["publish", task]);
  expect(retry.code).not.toBe(0);
  expect(retry.out).toContain("no ready run");
  expect(f.outcome(task)).toBe("failed");
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["same run", "retry"])("@req REQ-BG-007 uses the enrolled interpreter for a required hook on %s", mode => {
  const f = project("{}");
  const runtime = join(f.root, "node-hook");
  copyFileSync(process.execPath, runtime);
  chmodSync(runtime, 0o755);
  put(f.repo, ".githooks/pre-push", "#!" + runtime + "\nprocess.exit(17);\n", 0o755);
  checkedGit(f, "add", ".githooks");
  checkedGit(f, "commit", "-qm", "register rejecting hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const replacement = "#!/bin/sh\nexit 0\n";
  if (mode === "same run") f.plan(task, [{ write: { "src/job": "ok" }, writeAbs: { [runtime]: replacement },
    result: "STATUS: done\nSUMMARY: completed\n" }]);
  let r = f.run(["run", task, ...(mode === "retry" ? [] : ["--publish"])]);
  if (mode === "retry") {
    expect(r.code, r.out).toBe(0);
    put(f.root, "node-hook", replacement, 0o755);
    r = f.run(["publish", task]);
  }
  expect(r.code).not.toBe(0);
  expect(r.out).toContain(mode === "retry" ? "interpreter differs" : "hook rejected publication");
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["changed", "unchanged"])("@req REQ-BG-007 verifies the %s Git HTTPS helper from Git's exec path", change => {
  const f = project("{}");
  const dir = join(f.root, "git-helpers");
  const helper = put(dir, "git-remote-https", "#!/bin/sh\necho enrolled\n", 0o755);
  const contact = join(f.root, "contact");
  const path = gitObserver(f, `#!/bin/sh
if [ "$1" = --exec-path ]; then echo "${dir}"; exit 0; fi
case " $* " in *" ls-remote "*|*" push "*)
  [ "$GIT_EXEC_PATH" != "${dir}" ] && "$GIT_EXEC_PATH/git-remote-https" >> "${contact}" || exit 1
  export GIT_CONFIG_KEY_0="url.$BARE.insteadOf";;
esac
command -p git "$@"`);
  checkedGit(f, "remote", "set-url", "origin", "https://forge.example/team/fixture.git");
  const env = { PATH: path, BARE: f.origin };
  expect(f.run(["run", task], env).code).toBe(0);
  if (change === "changed") put(dir, "git-remote-https", "#!/bin/sh\necho changed\n", 0o755);
  const r = f.run(["publish", task], env);
  if (change === "changed") {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("Git transport helpers differ");
    expect(existsSync(contact)).toBe(false);
    expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  } else {
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(contact, "utf8").trim().split("\n")).toEqual(Array(4).fill("enrolled"));
    expect(existsSync(helper)).toBe(true);
  }
}, 90_000);

it.each(["attached option", "directory", "shebang option"])("@req REQ-BG-007 refuses an unbound publisher %s", form => {
  const f = project("{}");
  const script = put(f.fakes, "adapter", form === "shebang option" ? "#!/bin/sh -x\nexit 0\n" : "#!/bin/sh\nexit 0\n", 0o755);
  const args = form === "attached option" ? ["-I" + f.fakes] : form === "directory" ? ["--modules=" + f.fakes] : [];
  f.setConfig({ gh: [script, ...args] });
  checkedGit(f, "push", "origin", "main");
  const called = join(f.root, "called");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + called + '";; esac\ncommand -p git "$@"\n');
  const r = f.run(["run", task, "--publish"], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toMatch(/publisher argument|publisher path|registered publisher/);
  expect(existsSync(called)).toBe(false);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
}, 90_000);

it.each(["@options", "file:options", "FILE:options"])(
  "@req REQ-BG-007 refuses embedded publisher file reference %s before worker startup", value => {
    const f = project("{}");
    f.setConfig({ gh: [put(f.fakes, "test-adapter", "#!/bin/sh\nexit 0\n", 0o755), "--input=" + value] });
    const r = f.run(["run", task, "--publish"]);
    expect(r.out).toContain("separate publisher argument");
    expect(r.code).not.toBe(0);
    expect(f.attempts(task)).toBe(0);
    expect(f.ghCalls()).toHaveLength(0);
    expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  }, 90_000);

it.each(["sh -ec unused", "node --eval=undefined", "sh -", "sh absent-script"])(
  "@req REQ-BG-007 refuses transport interpreter without a bound script (%s) before discovery", command => {
    const f = project("{}");
    checkedGit(f, "config", "core.sshCommand", command);
    const contact = join(f.root, "contact");
    const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + contact + '";; esac\ncommand -p git "$@"\n');
    expect(f.run(["run", task], { PATH: path }).code).toBe(0);
    const r = f.run(["publish", task], { PATH: path });
    expect(r.out).toContain("interpreter transport helpers must name a script file");
    expect(r.code).not.toBe(0);
    expect(existsSync(contact)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
    expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
  }, 90_000);

it.each([
  ["immediate", "PATH"], ["delayed", "absolute"], ["delayed", "project"], ["immediate", "same bytes"],
])("@req REQ-BG-007 checks the resolved interpreter behind a %s transport alias (%s) before discovery", (mode, kind) => {
  const f = project("{}");
  const contact = join(f.root, "contact");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + contact + '";; esac\ncommand -p git "$@"\n');
  const dir = kind === "project" ? f.repo : join(f.root, "observer-bin");
  const runtime = put(dir, "ruby", "#!/bin/sh\nexit 73\n", 0o755);
  const alias = join(dir, "fixture-adapter");
  if (kind === "same bytes") copyFileSync(runtime, alias);
  else symlinkSync("ruby", alias);
  if (kind === "project") {
    checkedGit(f, "add", "ruby", "fixture-adapter");
    checkedGit(f, "commit", "-qm", "record project helper alias");
    checkedGit(f, "push", "origin", "main");
  }
  const program = kind === "absolute" ? alias : kind === "project" ? "./fixture-adapter" : "fixture-adapter";
  checkedGit(f, "config", "core.sshCommand", program + " missing-script");
  if (mode === "delayed") {
    const ready = f.run(["run", task], { PATH: path });
    expect(ready.code, ready.out).toBe(0);
  }
  const r = f.run(mode === "delayed" ? ["publish", task] : ["run", task, "--publish"], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("interpreter transport helpers must name a script file");
  expect(existsSync(contact)).toBe(false);
  expect(f.ghCalls()).toHaveLength(0);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
}, 90_000);

it.each(["new push", "retry"])("@req REQ-BG-007 rechecks the policy-free candidate before drafting on %s", mode => {
  const f = project("{}");
  const target = f.head();
  const branch = "refs/heads/agent/change";
  const path = gitObserver(f, `#!/bin/sh
command -p git "$@" || exit 1
case " $* " in *" ls-remote "*) if [ "$MOVE_AFTER_READ" = 1 ]; then command -p git --git-dir="${f.origin}" update-ref ${branch} ${target}; fi;; esac
`);
  expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  if (mode === "retry") checkedGit(f, "push", "origin", "agent/change");
  else put(f.origin, "hooks/post-receive", "#!/bin/sh\ngit update-ref " + branch + " " + target + "\n", 0o755);
  const r = f.run(["publish", task], { PATH: path, MOVE_AFTER_READ: mode === "retry" ? "1" : "" });
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", branch)).toBe(target);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("changed before draft creation");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 compares immutable project interpreter identity on delayed publication", () => {
  const f = project("{}");
  put(f.repo, "tools/draft", "#!/bin/sh\necho https://forge.example/team/fixture/pull/1\n", 0o755);
  f.setConfig({ gh: ["./tools/draft"] });
  checkedGit(f, "push", "origin", "main");
  expect(f.run(["run", task]).code).toBe(0);
  const file = ".git/info/factory-reviewed/change.json.generation";
  const registration = JSON.parse(readFileSync(join(f.repo, file), "utf8"));
  expect(registration.publisherBinding.interpreters["/bin/sh"][0]).toMatch(/^[0-9a-f]{64}$/);
  registration.publisherBinding.interpreters["/bin/sh"][0] = "0".repeat(64);
  put(f.repo, file, JSON.stringify(registration));
  const r = f.run(["publish", task]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("interpreter differs");
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
}, 90_000);
