import { chmodSync, copyFileSync, existsSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { gitObserver, draftViewShell, draftViewNode, checkedGit, project, task } from "./standing-orders-helpers";

it.each(["executable", "script"])("@req REQ-BG-007 refuses a replaced external publisher %s on delayed publish", form => {
  const f = project("{}");
  const marker = join(f.root, "publisher-ran");
  const body = '#!/bin/sh\necho called >> "' + marker + '"\necho https://forge.example/team/fixture/pull/2\n';
  const path = put(f.fakes, "adapter", body, 0o755);
  f.setConfig({ gh: form === "script" ? ["sh", path] : [path] });
  checkedGit(f, "push", "origin", "main");
  const contact = join(f.root, "transport-contact");
  const ssh = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  put(f.fakes, "local-ssh", ssh.replace("for command", 'touch "' + contact + '"\nfor command'), 0o755);
  const ready = f.run(["run", task]);
  expect(ready.code, ready.out).toBe(0);
  put(f.fakes, "adapter", body + "# different contents\n", 0o755);
  const r = f.run(["publish", task]);
  expect(r.out).toContain("publisher contents differ from the pre-worker binding");
  expect(r.code).not.toBe(0);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(contact)).toBe(false);
  expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
}, 90_000);

it("@req REQ-BG-007 uses the pre-worker external script for both head verification and draft creation", () => {
  const f = project("{}");
  const calls = join(f.root, "calls");
  const script = put(f.fakes, "adapter.sh", `echo "$1" >> "${calls}"
${draftViewShell(f)}if [ "$1" = api ]; then
  ref=refs/heads/agent/change
  [ "$6" != ".object.sha" ] || ref=refs/heads/main
  command -p git --git-dir="${f.origin}" rev-parse "$ref"
else
  echo https://forge.example/upstream/fixture/pull/2
fi
`);
  f.setConfig({ gh: ["sh", script] });
  checkedGit(f, "push", "origin", "main");
  f.plan(task, [{ write: { "src/changed": "ok" }, writeAbs: { [script]: "exit 19\n" }, result: "STATUS: done\nSUMMARY: updated source\n" }]);
  const r = f.run(["run", task, "--publish"], { GH_REPO: "forge.example/upstream/fixture" });
  expect(r.code, r.out).toBe(0);
  expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual(["api", "api", "pr", "pr"]);
}, 90_000);

it.each([true, false])("@req REQ-SO-009 @req REQ-BG-007 blocks a draft when the base changes after pushing (policy=%s)", policy => {
  const f = policy ? project() : project("{}");
  const draft = join(f.root, "draft-called");
  put(f.repo, "tools/publish", '#!/bin/sh\ntouch "' + draft + '"\necho https://forge.example/team/fixture/pull/2\n', 0o755);
  f.setConfig({ gh: ["./tools/publish"] });
  checkedGit(f, "push", "origin", "main");
  const observerPath = gitObserver(f, `#!/bin/sh
command -p git "$@" || exit 1
case " $* " in *" push "*) command -p git --git-dir="${f.origin}" update-ref refs/heads/main refs/heads/agent/change;; esac
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  const r = f.run(["publish", task], { PATH: observerPath });
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", "main")).toBe(tip);
  expect(r.out).toContain("remote candidate or destination base changed before draft creation");
  expect(f.outcome(task)).toBe(policy ? "blocked" : "publish-failed");
  expect(existsSync(draft)).toBe(false);
}, 90_000);

it.each(["direct", "alias"])("@req REQ-BG-007 resolves a bare helper filename at the run base during delayed publication (%s)", form => {
  const f = project("{}");
  const original = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  put(f.repo, "transport.sh", original);
  checkedGit(f, "add", "transport.sh");
  checkedGit(f, "commit", "-qm", "register helper script");
  checkedGit(f, "push", "origin", "main");
  const alias = join(f.fakes, "shell-adapter");
  if (form === "alias") symlinkSync("/bin/sh", alias);
  checkedGit(f, "config", "core.sshCommand", (form === "alias" ? alias : "sh") + " transport.sh");
  expect(f.run(["run", task]).code).toBe(0);
  unlinkSync(join(f.repo, "transport.sh"));
  const r = f.run(["publish", task]);
  expect(r.code, r.out).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["bytes", "name", "order", "extra directory"])(
  "@req REQ-BG-007 enforces the enrolled publisher PATH on delayed publication with changed %s", change => {
    const f = project("{}");
    const first = join(f.root, "first");
    const second = join(f.root, "second");
    const report = join(f.root, "selected");
    const label = (dir: string, value: string) => put(dir, "fixture-label", `#!/bin/sh\necho ${value} > "${report}"\n`, 0o755);
    label(first, "first");
    label(second, "second");
    const adapter = put(f.fakes, "draft", "#!/bin/sh\n" + draftViewShell(f) + "fixture-label || exit 1\necho https://forge.example/team/fixture/pull/1\n", 0o755);
    f.setConfig({ gh: [adapter] });
    checkedGit(f, "push", "origin", "main");
    const paths = [first, second];
    const env = () => ({ PATH: [...paths, process.env.PATH].join(delimiter) });
    expect(f.run(["run", task], env()).code).toBe(0);
    if (change === "bytes") label(first, "changed");
    if (change === "name") put(second, "another-label", "#!/bin/sh\nexit 0\n", 0o755);
    if (change === "order") paths.reverse();
    if (change === "extra directory") {
      const extra = join(f.root, "late");
      label(extra, "late");
      paths.unshift(extra);
    }
    const r = f.run(["publish", task], env());
    if (change === "extra directory") {
      expect(r.code, r.out).toBe(0);
      expect(readFileSync(report, "utf8").trim()).toBe("first");
    } else {
      expect(r.out).toContain("differs from the pre-worker binding");
      expect(existsSync(report)).toBe(false);
      expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
    }
  }, 90_000);

it.each(["unchanged", "edited", "added", "deleted"])(
  "@req REQ-BG-007 verifies the private Python library on delayed publish when a module is %s", change => {
    const f = project("{}");
    const report = join(f.root, "loaded");
    const lib = "runtime/lib/python3.42";
    put(f.root, lib + "/encodings/__init__.py", "");
    const module = put(f.root, lib + "/fixture.py", "enrolled");
    // A relocatable interpreter fixture reads from the library next to its
    // private executable. Its bytes stay identical for every retry.
    const python = put(f.root, "runtime/bin/python3.42", `#!/bin/sh
${draftViewShell(f)}cat "$(dirname "$0")/../lib/python3.42/fixture.py" > "${report}" || exit 1
echo https://forge.example/team/fixture/pull/1
`, 0o755);
    f.setConfig({ gh: [python] });
    checkedGit(f, "push", "origin", "main");
    expect(f.run(["run", task]).code).toBe(0);
    if (change === "edited") put(f.root, lib + "/fixture.py", "modified");
    if (change === "added") put(f.root, lib + "/additional.py", "added");
    if (change === "deleted") unlinkSync(module);
    const r = f.run(["publish", task]);
    if (change === "unchanged") {
      expect(r.code, r.out).toBe(0);
      expect(readFileSync(report, "utf8")).toBe("enrolled");
    } else {
      expect(r.out).toContain("Python library differs from the pre-worker binding");
      expect(existsSync(report)).toBe(false);
      expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
    }
  }, 90_000);

it("@req REQ-BG-007 uses the enrolled Git and helper PATH for authenticated discovery and push", () => {
  const f = project("{}");
  const enrolled = join(f.root, "enrolled");
  const late = join(f.root, "retry-only");
  const log = join(f.root, "calls");
  put(enrolled, "fixture-label", '#!/bin/sh\necho "enrolled $1" >> "$REPORT"\n', 0o755);
  const ssh = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  put(f.fakes, "local-ssh", ssh.replace('case "$command" in', 'fixture-label "$command" || exit 1\ncase "$command" in'), 0o755);
  const path = enrolled + delimiter + process.env.PATH;
  expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  put(late, "git", '#!/bin/sh\necho late-git >> "$REPORT"\ncommand -p git "$@"\n', 0o755);
  put(late, "fixture-label", '#!/bin/sh\necho late-helper >> "$REPORT"\n', 0o755);
  const r = f.run(["publish", task], { PATH: late + delimiter + path, REPORT: log });
  expect(r.code, r.out).toBe(0);
  const calls = readFileSync(log, "utf8");
  expect(calls).toContain("enrolled git-upload-pack");
  expect(calls).toContain("enrolled git-receive-pack");
  expect(calls).not.toContain("late-");
}, 90_000);

it.each(["unchanged", "changed"])("@req REQ-BG-007 verifies an explicit Python SSH helper's %s private stdlib before discovery", change => {
  const f = project("{}");
  const lib = "runtime/lib/python3.42";
  put(f.root, lib + "/encodings/__init__.py", "");
  put(f.root, lib + "/fixture.py", "enrolled");
  const ssh = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  const program = put(f.root, "runtime/bin/python3.42", ssh.replace('case "$command" in',
    'cat "$(dirname "$0")/../lib/python3.42/fixture.py" >> "$REPORT" || exit 1\ncase "$command" in'), 0o755);
  checkedGit(f, "config", "core.sshCommand", program);
  expect(f.run(["run", task]).code).toBe(0);
  if (change === "changed") put(f.root, lib + "/fixture.py", "changed");
  const report = join(f.root, "helper-used");
  const r = f.run(["publish", task], { REPORT: report });
  if (change === "changed") {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("transport helper contents differ from the pre-worker binding");
    expect(existsSync(report)).toBe(false);
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
  } else {
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(report, "utf8")).toContain("enrolled");
  }
}, 90_000);

it("@req REQ-BG-007 uses enrolled Git for the hook checkout and enrolled commands inside the hook", () => {
  const f = project("{}");
  const log = join(f.root, "hook-log");
  const observed = (label: string) => `#!/bin/sh
case " $* " in *" clone "*) echo "${label} checkout" >> "${log}";; esac
command -p git "$@"
`;
  const enrolled = gitObserver(f, observed("enrolled"));
  const command = (label: string) => `#!/bin/sh\necho "${label} hook" >> "${log}"\n`;
  put(f.root, "observer-bin/check-hook", command("enrolled"), 0o755);
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexec check-hook\n", 0o755);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "install hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(f.run(["run", task], { PATH: enrolled }).code).toBe(0);
  const late = join(f.root, "retry");
  put(late, "git", observed("late"), 0o755);
  put(late, "check-hook", command("late"), 0o755);
  const r = f.run(["publish", task], { PATH: late + delimiter + enrolled });
  expect(r.code, r.out).toBe(0);
  const calls = readFileSync(log, "utf8");
  expect(calls).toContain("enrolled checkout");
  expect(calls).toContain("enrolled hook");
  expect(calls).not.toContain("late");
}, 90_000);

it.each(["during the run", "before retry"])("@req REQ-BG-007 pins a publisher's external shebang interpreter when changed %s", timing => {
  const f = project("{}");
  const interpreter = join(f.root, "interpreter");
  copyFileSync(process.execPath, interpreter);
  chmodSync(interpreter, 0o755);
  const mark = join(f.root, "draft-called");
  const adapter = put(f.fakes, "draft", `#!${interpreter}\n${draftViewNode(f)}require("node:fs").writeFileSync(${JSON.stringify(mark)}, "draft");\nconsole.log("https://forge.example/team/fixture/pull/2");\n`, 0o755);
  f.setConfig({ gh: [adapter] });
  checkedGit(f, "push", "origin", "main");
  const replacement = "#!/bin/sh\nexit 17\n";
  if (timing === "during the run") {
    f.plan(task, [{ write: { "src/changed": "ok" }, writeAbs: { [interpreter]: replacement }, result: "STATUS: done\nSUMMARY: updated\n" }]);
    const r = f.run(["run", task, "--publish"]);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(mark, "utf8").trim()).toBe("draft");
  } else {
    expect(f.run(["run", task]).code).toBe(0);
    put(f.root, "interpreter", replacement, 0o755);
    const r = f.run(["publish", task]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/differ.*pre-worker binding/);
    expect(existsSync(mark)).toBe(false);
  }
}, 90_000);
