import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { draftViewShell, checkedGit, project, gitObserver, task } from "./standing-orders-helpers";

it("@req REQ-BG-007 clears external certificate root overrides before invoking the authenticated publisher", () => {
  const f = project("{}");
  const original = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  put(f.fakes, "local-ssh", original.replace("for command", '[ -z "$SSL_CERT_FILE$SSL_CERT_DIR$REQUESTS_CA_BUNDLE$CURL_CA_BUNDLE" ] || exit 1\nfor command'), 0o755);
  const r = f.run(["run", task, "--publish"], { SSL_CERT_FILE: join(f.root, "ca.pem"), SSL_CERT_DIR: f.root, REQUESTS_CA_BUNDLE: "fixture.pem", CURL_CA_BUNDLE: "fixture.pem", GH_TOKEN: "fixture-only" });
  expect(r.code, r.out).toBe(0);
  const env = f.ghCalls()[0].env;
  expect(env.GH_TOKEN).toBe("fixture-only");
  expect(env).not.toHaveProperty("SSL_CERT_FILE");
  expect(env).not.toHaveProperty("SSL_CERT_DIR");
  expect(env).not.toHaveProperty("REQUESTS_CA_BUNDLE");
  expect(env).not.toHaveProperty("CURL_CA_BUNDLE");
}, 90_000);

it("@req REQ-BG-007 runs a mutable hook interpreter with an unchanged run-base checkout", () => {
  const f = project("{}");
  const runtime = put(f.root, "runtime", '#!/bin/sh\nexec /bin/sh "$@"\n', 0o755);
  put(f.repo, ".githooks/pre-push", "#!" + runtime + '\ntest -z "$(git status --porcelain)" && git diff --exit-code HEAD -- .githooks/pre-push\n', 0o755);
  checkedGit(f, "add", ".githooks");
  checkedGit(f, "commit", "-qm", "install clean-checkout hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const r = f.run(["run", task, "--publish"]);
  expect(r.code, r.out).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["publisher", "transport"])("@req REQ-BG-007 verifies nested %s helpers before remote contact, including pinned submodules", role => {
  const f = project("{}");
  const runtime = put(f.root, "runtime", '#!/bin/sh\nexec /bin/sh "$@"\n', 0o755);
  const module = join(f.root, "helpers");
  checkedGit(f, "init", "-q", module);
  put(module, "child", "#!" + runtime + "\nexit 0\n", 0o755);
  checkedGit(f, "-C", module, "add", "child");
  checkedGit(f, "-C", module, "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-qm", "record helper");
  checkedGit(f, "-c", "protocol.file.allow=always", "submodule", "add", module, "tools/module");
  const transport = readFileSync(join(f.fakes, "local-ssh"), "utf8").replace("for command", 'dir=$(dirname "$0")\n"$dir/module/child" || exit 1\nfor command');
  put(f.repo, "tools/adapter", role === "publisher" ? "#!/bin/sh\n" + draftViewShell(f) + "tools/module/child && echo https://forge.example/team/fixture/pull/9\n" : transport, 0o755);
  checkedGit(f, "add", ".");
  checkedGit(f, "commit", "-qm", "install project adapter");
  if (role === "publisher") f.setConfig({ gh: ["./tools/adapter"] });
  checkedGit(f, "push", "origin", "main");
  if (role === "transport") checkedGit(f, "config", "core.sshCommand", "./tools/adapter");
  const contact = join(f.root, "contact");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + contact + '";; esac\ncommand -p git "$@"\n');
  const ready = f.run(["run", task], { PATH: path });
  expect(ready.code, ready.out).toBe(0);
  put(f.root, "runtime", "#!/bin/sh\nexit 19\n", 0o755);
  const r = f.run(["publish", task], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("interpreter differs");
  expect(existsSync(contact)).toBe(false);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  put(f.root, "runtime", '#!/bin/sh\nexec /bin/sh "$@"\n', 0o755);
  const retry = f.run(["publish", task], { PATH: path });
  expect(retry.code, retry.out).toBe(0);
  expect(f.outcome(task)).toBe("published");
}, 90_000);

it("@req REQ-BG-005 checks the paths of intermediate policy-free commits before issuing a receipt", () => {
  const f = project("{}");
  f.plan(task, [{ write: { "notes.txt": "transient", "src/change": "ok" }, git: [
    ["add", "notes.txt"], ["commit", "-qm", "scratch note"], ["rm", "notes.txt"], ["commit", "-qm", "remove scratch note"],
  ], result: "STATUS: done\nSUMMARY: finished\n" }]);
  const r = f.run(["run", task, "--publish"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("notes.txt is outside allowedPaths");
  expect(f.outcome(task)).toBe("failed");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["ordinary change", "setup only", "modified setup"])("@req REQ-BG-005 preserves quoted setup output for %s", mode => {
  const file = "src/setup\t[cache].txt";
  const f = project("{}", { config: { setup: ["node", "-e", "require('node:fs').writeFileSync(" + JSON.stringify(file) + ", 'setup')"] } });
  const write: Record<string, string> = mode === "setup only" ? {} : { "src/change": "ok" };
  if (mode === "modified setup") write[file] = "changed";
  f.plan(task, [{ write, result: "STATUS: done\nSUMMARY: finished\n" }]);
  const r = f.run(["run", task, "--publish"]);
  if (mode === "ordinary change") {
    expect(r.code, r.out).toBe(0);
    expect(checkedGit(f, "diff", "--name-only", f.head(), "agent/change")).toBe("src/change");
  } else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(mode === "setup only" ? "no change" : "setup file changed");
    expect(f.ghCalls()).toHaveLength(0);
  }
}, 90_000);

it.each(["missing", "lagging"])("@req REQ-SO-010 preserves a reviewed policy receipt when the base is %s before draft creation", kind => {
  const f = project();
  const target = kind === "missing" ? "update-ref -d refs/heads/main" : "update-ref refs/heads/main refs/heads/main^";
  const path = gitObserver(f, '#!/bin/sh\ncommand -p git "$@" || exit 1\ncase " $* " in *" push "*) command -p git --git-dir="' +
    f.origin + '" ' + target + ';; esac\n');
  const ready = f.run(["run", task], { PATH: path });
  expect(ready.code, ready.out).toBe(0);
  const tip = checkedGit(f, "rev-parse", "agent/change");
  const file = join(f.repo, ".git/info/factory-reviewed/change.json");
  const receipt = readFileSync(file, "utf8");
  const refused = f.run(["publish", task], { PATH: path });
  expect(refused.code).not.toBe(0);
  expect(f.outcome(task)).toBe("publish-failed");
  expect(readFileSync(file, "utf8")).toBe(receipt);
  expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", "agent/change")).toBe(tip);
  expect(f.ghCalls()).toHaveLength(0);
  checkedGit(f, "--git-dir", f.origin, "update-ref", "refs/heads/main", f.head());
  const retry = f.run(["publish", task], { PATH: path });
  expect(retry.code, retry.out).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-005 refuses an incomplete commit traversal before issuing a reviewed receipt", () => {
  const f = project("{}");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" rev-list --parents "*) command -p git "$@" | sed "s/ .*//"; exit;; esac\ncommand -p git "$@"\n');
  const r = f.run(["run", task, "--publish"], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("incomplete task commit history");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 requires fresh policy-free evidence for a receipt without complete history verification", () => {
  const f = project("{}");
  const contact = join(f.root, "contact");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + contact + '";; esac\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  const record = ".git/info/factory-reviewed/change.json.base";
  const receipt: Record<string, unknown> = JSON.parse(readFileSync(join(f.repo, record), "utf8"));
  delete receipt.historyVerified;
  put(f.repo, record, JSON.stringify(receipt));
  const r = f.run(["publish", task], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("missing reviewed commit history");
  expect(existsSync(contact)).toBe(false);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each([[true, false], [false, false], [true, true], [false, true]])(
  "@req REQ-BG-005 refuses a quoted setup file in intermediate history (policy=%s, ignored=%s)", (policy, ignored) => {
  const file = "src/setup\tcache";
  const setup = ["node", "-e", "require('node:fs').writeFileSync(" + JSON.stringify(file) + ", 'setup')"];
  const f = project(policy ? undefined : "{}", { config: { setup } });
  if (ignored) {
    put(f.repo, "src/.gitignore", "setup*\n");
    checkedGit(f, "add", "src/.gitignore");
    checkedGit(f, "commit", "-qm", "ignore setup output");
    checkedGit(f, "push", "origin", "main");
  }
  f.plan(task, [{ write: { "src/change": "ready" }, git: [
    ["add", "-f", "--", file], ["commit", "-qm", "stage setup file"], ["rm", "--cached", "--", file], ["commit", "-qm", "unstage setup file"],
  ], result: "STATUS: done\nSUMMARY: finished\n" }]);
  const run = f.run(["run", task, "--publish"]);
  expect(run.code).not.toBe(0);
  expect(run.out).toContain("setup output entered the gate-verified candidate");
  expect(f.run(["publish", task]).code).not.toBe(0);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);
