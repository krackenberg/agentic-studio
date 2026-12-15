import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, symlinkSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { it, expect } from "vitest";
import { dispatchEnv } from "./dispatch-helpers";
import { ROOT, put } from "./harness-helpers";
import { checkedGit, project, gitObserver, task } from "./standing-orders-helpers";

it("@req REQ-BG-007 refuses disabled Node TLS at both publication entry points and discards extra CA overrides", () => {
  const f = project("{}");
  const unsafe = { NODE_TLS_REJECT_UNAUTHORIZED: "0" };
  const immediate = f.run(["run", task, "--publish"], unsafe);
  expect(immediate.out).toContain("NODE_TLS_REJECT_UNAUTHORIZED");
  expect(f.ledger()).toHaveLength(0);
  expect(f.run(["run", task]).code).toBe(0);
  const delayed = f.run(["publish", task], unsafe);
  expect(delayed.out).toContain("NODE_TLS_REJECT_UNAUTHORIZED");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.run(["clean", task]).code).toBe(0);
  const ok = f.run(["run", task, "--publish"], { NODE_EXTRA_CA_CERTS: join(f.root, "absent.pem") });
  expect(ok.code, ok.out).toBe(0);
  expect(f.ghCalls()[0].env).not.toHaveProperty("NODE_EXTRA_CA_CERTS");
}, 90_000);

it.each(["path", "file URL"])("@req REQ-BG-007 binds the directory behind a local mirror %s", form => {
  const f = project("{}");
  const mirror = join(f.root, "mirror");
  symlinkSync(f.origin, mirror);
  checkedGit(f, "remote", "set-url", "--push", "origin", form === "path" ? mirror : pathToFileURL(mirror).href);
  expect(f.run(["run", task]).code).toBe(0);
  const other = join(f.root, "other.git");
  checkedGit(f, "clone", "--bare", f.origin, other);
  unlinkSync(mirror);
  symlinkSync(other, mirror);
  const result = f.run(["publish", task]);
  expect(result.out).toContain("local mirror differs");
  expect(checkedGit(f, "--git-dir", other, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 leaves an unborn remote default branch untouched", () => {
  const f = project("{}");
  checkedGit(f, "--git-dir", f.origin, "symbolic-ref", "HEAD", "refs/heads/agent/change");
  const r = f.run(["run", task, "--publish"]);
  expect(r.out).toContain("distinct remote default branch");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-007 supplies isolated SSH options and reserves API tokens for the draft publisher", () => {
  const f = project("{}");
  const report = join(f.root, "ssh-observation");
  const adapter = readFileSync(join(f.fakes, "local-ssh"), "utf8").replace("for command",
    '[ -z "$GH_TOKEN$GH_ENTERPRISE_TOKEN" ] && [ "$SSH_AUTH_SOCK" = /fixture/socket ] && [ "$1 $2" = "-F /dev/null" ] || exit 1\ntouch "' + report + '"\nfor command');
  const ssh = put(f.fakes, "ssh", adapter, 0o755);
  checkedGit(f, "config", "core.sshCommand", ssh);
  const r = f.run(["run", task, "--publish"], { GH_TOKEN: "fixture-only", GH_ENTERPRISE_TOKEN: "fixture-enterprise", SSH_AUTH_SOCK: "/fixture/socket" });
  expect(r.code, r.out).toBe(0);
  expect(existsSync(report)).toBe(true);
  expect(f.ghCalls()[0].env.GH_TOKEN).toBe("fixture-only");
}, 90_000);

it.each([
  ["immediate", "symlink"], ["delayed", "copy"], ["immediate", "custom adapter"],
  ["immediate", "unsupported options"], ["delayed", "unsupported options"],
])("@req REQ-BG-007 verifies SSH identity for %s publication with %s", (mode, form) => {
  const f = project("{}");
  const contact = join(f.root, "git-contact");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) touch "' + contact + '";; esac\ncommand -p git "$@"\n');
  const bin = join(f.root, "observer-bin");
  const body = readFileSync(join(f.fakes, "local-ssh"), "utf8");
  const observed = join(f.root, "observed");
  const instrument = (check: string) => body.replace("for command", check + ' || exit 1\ntouch "' + observed + '"\nfor command');
  const ssh = put(bin, "ssh", instrument('[ "$1 $2" = "-F /dev/null" ]'), 0o755);
  const alias = join(bin, "team-client");
  if (form === "copy") copyFileSync(ssh, alias);
  else if (form === "custom adapter") put(bin, "team-client", instrument('[ "$1" = "custom-option" ]'), 0o755);
  else symlinkSync(ssh, alias);
  const option = form === "custom adapter" ? " custom-option" : form === "unsupported options" ? " unused-option" : "";
  checkedGit(f, "config", "core.sshCommand", "team-client" + option);
  if (mode === "delayed") {
    const ready = f.run(["run", task], { PATH: path });
    expect(ready.code, ready.out).toBe(0);
  }
  const r = f.run(mode === "delayed" ? ["publish", task] : ["run", task, "--publish"], { PATH: path });
  if (form === "unsupported options") {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("explicit SSH adapter");
    expect(existsSync(contact)).toBe(false);
    expect(existsSync(observed)).toBe(false);
    expect(checkedGit(f, "--git-dir", f.origin, "for-each-ref", "refs/heads/agent")).toBe("");
    expect(f.ghCalls()).toHaveLength(0);
  } else {
    expect(r.code, r.out).toBe(0);
    expect(existsSync(observed)).toBe(true);
    expect(f.ghCalls()).toHaveLength(1);
  }
}, 90_000);

it.each(["nonzero", "truncated"])("@req REQ-BG-004 refuses incomplete policy-free change enumeration (%s)", failure => {
  const f = project("{}");
  const fault = failure === "nonzero" ? "exit 1" : "printf partial; exit 0";
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-files --others --exclude-standard -z -- "*) ' + fault + ';; esac\ncommand -p git "$@"\n');
  const r = f.run(["run", task, "--publish"], { PATH: path });
  expect(r.code, r.out).not.toBe(0);
  expect(f.outcome(task)).toBe("failed");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["script", "library"])("@req REQ-BG-007 rejects changed private %s bytes on a second same-process verification", kind => {
  const f = project("{}");
  const runtime = put(f.root, "runtime/bin/python3.42", "#!/bin/sh\nexit 0\n", 0o755);
  const program = put(f.root, "bin/custom-script", "#!" + runtime + "\n# fixture\n", 0o755);
  put(f.root, "runtime/lib/python3.42/encodings/__init__.py", "");
  const probe = put(f.root, "probe.mjs", `import { dispatcherHelpers } from ${JSON.stringify(pathToFileURL(join(ROOT, "scripts/lib/helper-path.mjs")).href)};
import { chmodSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
const tools = dispatcherHelpers();
const expected = tools.publisherTools().manifest;
const copy = process.argv[2] === "script" ? tools.pin(process.argv[3]) : join(dirname(tools.pin(process.argv[4])), "../lib/python3.42/encodings/__init__.py");
chmodSync(copy, 0o700);
appendFileSync(copy, "# edited fixture\\n");
tools.publisherTools(expected);`);
  const r = spawnSync(process.execPath, [probe, kind, program, runtime], {
    cwd: f.repo, env: dispatchEnv({ PATH: join(f.root, "bin") + delimiter + join(f.root, "runtime/bin") + delimiter + process.env.PATH }), encoding: "utf8",
  });
  expect(r.status).toBe(1);
  expect(r.stderr).toMatch(/private (script|Python library).*changed/);
});
