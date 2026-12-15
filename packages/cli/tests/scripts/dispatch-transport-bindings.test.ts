import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { done } from "./dispatch-helpers";
import { put } from "./harness-helpers";
import { assertLocal, gitObserver, draftViewShell, checkedGit, project, task } from "./standing-orders-helpers";

it.each([
  ["GIT_SSH", "added"], ["GIT_SSH_COMMAND", "changed"], ["GIT_ASKPASS", "removed"], ["SSH_ASKPASS", "added"],
])("@req REQ-BG-007 refuses %s %s after review before remote contact", (key, change) => {
  const f = project("{}");
  const original = join(f.fakes, "local-ssh");
  const before = change === "added" ? {} : { [key]: original };
  const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$CONTACT";; esac\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { ...before, PATH: observerPath }).code).toBe(0);
  const marker = join(f.root, "contact");
  const after = change === "removed" ? {} : { [key]: join(f.fakes, "another-helper") };
  const r = f.run(["publish", task], { ...after, PATH: observerPath, CONTACT: marker });
  expect(r.out).toContain("override differs from its pre-worker binding");
  expect(existsSync(marker)).toBe(false);
  assertLocal(f);
}, 90_000);

it.each(["hash", "file", "changed file", "removed pin"])("@req REQ-BG-007 enforces the bound URL-specific http.pinnedPubkey (%s)", form => {
  const f = project("{}");
  const key = "http.https://reader@forge.example/team/.pinnedPubkey";
  const url = "https://reader@forge.example/team/fixture.git";
  const pin = "sha256//" + Buffer.alloc(32, 2).toString("base64");
  const file = join(f.root, "fixture.pub");
  put(f.root, "fixture.pub", "fixture public key");
  const filePin = form.includes("file");
  checkedGit(f, "config", "http.pinnedPubkey", "sha256//" + Buffer.alloc(32, 1).toString("base64"));
  checkedGit(f, "config", key, filePin ? file : pin);
  checkedGit(f, "remote", "set-url", "origin", url);
  const observerPath = gitObserver(f, `#!/bin/sh
for arg; do
  case "$arg" in ls-remote|fetch|push)
    pin=$(command -p git config --get-urlmatch http.pinnedPubkey https://forge.example/team/fixture.git) || exit 1
    if [ -f "$pin" ]; then
      [ "$pin" != "$ORIGINAL_PIN" ] || exit 1
      pin=$(cat "$pin")
    fi
    echo "$arg $pin" >> "$REPORT"
    export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
    break;;
  esac
done
command -p git "$@"
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  if (form === "changed file") put(f.root, "fixture.pub", "replacement");
  if (form === "removed pin") checkedGit(f, "config", "--unset", key);
  // Observe the effective configuration of real Git at the transport boundary.
  // Route only the network operation to a local bare repository.
  const log = join(f.root, "transport-settings");
  const r = f.run(["publish", task], { PATH: observerPath, REPORT: log, FIXTURE_BARE: f.origin, ORIGINAL_PIN: file });
  if (form === "changed file" || form === "removed pin") {
    expect(r.out).toContain("http.pinnedPubkey differs");
    expect(existsSync(log)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
  } else {
    expect(r.code, r.out).toBe(0);
    const expected = filePin ? "fixture public key" : pin;
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["ls-remote " + expected, "ls-remote " + expected, "push " + expected, "ls-remote " + expected]);
    expect(f.ghCalls()).toHaveLength(1);
  }
}, 90_000);

it.each(["URL match", "remote override", "username changed"])(
  "@req REQ-BG-007 binds proxy and proxy auth to the original HTTPS destination (%s)", scenario => {
    const f = project("{}");
    const scoped = "http.https://reader@forge.example/team/";
    checkedGit(f, "config", "http.proxy", "http://default.invalid");
    checkedGit(f, "config", "http.proxyAuthMethod", "anyauth");
    checkedGit(f, "config", scoped + ".proxy", "http://reader.invalid");
    checkedGit(f, "config", scoped + ".proxyAuthMethod", "digest");
    if (scenario === "remote override") {
      checkedGit(f, "config", "remote.origin.proxy", "");
      checkedGit(f, "config", "remote.origin.proxyAuthMethod", "basic");
    }
    checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
    const observerPath = gitObserver(f, `#!/bin/sh
for arg; do
  case "$arg" in ls-remote|fetch|push) op="$arg";; factory-*) remote="$arg";; esac
done
if [ -n "$op" ]; then
  proxy=$(command -p git config --get "remote.$remote.proxy")
  auth=$(command -p git config --get "remote.$remote.proxyAuthMethod")
  printf '%s|%s|%s\\n' "$op" "$proxy" "$auth" >> "$REPORT"
  export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
fi
command -p git "$@"
`);
    expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
    if (scenario === "username changed")
      checkedGit(f, "remote", "set-url", "origin", "https://other@forge.example/team/fixture.git");

    const log = join(f.root, "observed-proxy");
    const r = f.run(["publish", task], { PATH: observerPath, REPORT: log, FIXTURE_BARE: f.origin });
    if (scenario === "username changed") {
      expect(r.out).toMatch(/proxy.*binding/i);
      expect(existsSync(log)).toBe(false);
      expect(f.ghCalls()).toHaveLength(0);
    } else {
      expect(r.code, r.out).toBe(0);
      const selection = scenario === "remote override" ? "|basic" : "http://reader.invalid|digest";
      expect(readFileSync(log, "utf8").trimEnd().split("\n")).toEqual(["ls-remote|" + selection, "ls-remote|" + selection, "push|" + selection, "ls-remote|" + selection]);
    }
  }, 90_000);

it("@req REQ-BG-007 sends HTTPS discovery to the proxy selected for the original username", async () => {
  const f = project("{}");
  const requests: string[] = [];
  const proxy = createServer();
  proxy.on("connect", (request, socket) => {
    requests.push(request.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });
  proxy.listen(0, "127.0.0.1");
  try {
    await once(proxy, "listening");
    const address = proxy.address();
    if (!address || typeof address === "string") throw Error("expected a loopback proxy port");
    checkedGit(f, "remote", "set-url", "origin", "https://reader@127.0.0.1:1/team/fixture.git");
    checkedGit(f, "config", "http.https://reader@127.0.0.1:1/.proxy", "http://127.0.0.1:" + address.port);
    const env = { https_proxy: "", HTTPS_PROXY: "", no_proxy: "", NO_PROXY: "", all_proxy: "", ALL_PROXY: "" };
    expect(f.run(["run", task], env).code).toBe(0);
    await once(f.start(["publish", task], env), "close");
    expect(requests).toEqual(["127.0.0.1:1"]);
    expect(f.outcome(task)).toBe("publish-failed");
    expect(f.ghCalls()).toHaveLength(0);
  } finally {
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
}, 90_000);

it("@req REQ-BG-007 uses the committed core.askPass executable for a bound run", () => {
  const f = project("{}");
  put(f.repo, "tools/fixture askpass", "#!/bin/sh\necho fixture-answer\n", 0o755);
  checkedGit(f, "add", "tools/fixture askpass");
  checkedGit(f, "commit", "-qm", "register askpass");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.askPass", "./tools/fixture askpass");
  checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
  const observerPath = gitObserver(f, `#!/bin/sh
for arg; do
  case "$arg" in ls-remote|fetch|push)
    printf 'url=https://forge.example/team/fixture.git\\n\\n' | command -p git credential fill | grep -qx 'password=fixture-answer' || exit 1
    export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
    break;;
  esac
done
command -p git "$@"
`);
  expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
  put(f.repo, "tools/fixture askpass", "#!/bin/sh\necho changed\n", 0o755);
  const r = f.run(["publish", task], { PATH: observerPath, FIXTURE_BARE: f.origin });
  expect(r.code, r.out).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["verified", "CA changed", "redirect removed", "unbound CA", "environment CA"])(
  "@req REQ-BG-007 enforces original-URL CA bytes and redirect policy before remote contact (%s)", scenario => {
    const f = project("{}");
    const scoped = "http.https://reader@forge.example/team/";
    const file = put(f.root, "operator-ca.pem", "operator CA fixture");
    checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
    checkedGit(f, "config", "http.followRedirects", "initial");
    checkedGit(f, "config", scoped + ".followRedirects", "false");
    if (scenario !== "unbound CA")
      checkedGit(f, "config", scoped + ".sslCAInfo", scenario === "environment CA" ? "unused.pem" : file);
    const env: Record<string, string> = scenario === "environment CA" ? { GIT_SSL_CAINFO: file } : {};
    const observerPath = gitObserver(f, `#!/bin/sh
for op; do
  case "$op" in ls-remote|fetch|push)
    echo "$op" >> "$REPORT"
    url=https://forge.example/team/fixture.git
    bundle=$(command -p git config --get-urlmatch http.sslCAInfo "$url") || exit 1
    [ -z "$GIT_SSL_CAINFO" ] && [ "$bundle" != "$ORIGINAL_CA" ] && [ "$(cat "$bundle")" = 'operator CA fixture' ] || exit 1
    [ "$(command -p git config --get-urlmatch http.followRedirects "$url")" = false ] || exit 1
    export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
    break;;
  esac
done
command -p git "$@"
`);
    expect(f.run(["run", task], { ...env, PATH: observerPath }).code).toBe(0);
    if (scenario === "CA changed") put(f.root, "operator-ca.pem", "different CA fixture");
    if (scenario === "redirect removed") checkedGit(f, "config", "--unset", scoped + ".followRedirects");
    if (scenario === "unbound CA") checkedGit(f, "config", scoped + ".sslCAInfo", file);
    const log = join(f.root, "transport-contact");
    const r = f.run(["publish", task], { ...env, PATH: observerPath, REPORT: log, ORIGINAL_CA: file, FIXTURE_BARE: f.origin });
    if (scenario === "verified" || scenario === "environment CA") {
      expect(r.code, r.out).toBe(0);
      expect(readFileSync(log, "utf8").trimEnd().split("\n")).toEqual(["ls-remote", "ls-remote", "push", "ls-remote"]);
      expect(f.ghCalls()).toHaveLength(1);
    } else {
      expect(r.out).toContain("differs from its pre-worker binding");
      expect(existsSync(log)).toBe(false);
      expect(f.ghCalls()).toHaveLength(0);
    }
  }, 90_000);

it("@req REQ-BG-007 uses external Git and a project-free PATH for every hook enrollment read", () => {
  const f = project("{}");
  const hookRan = join(f.root, "hook-ran");
  put(f.repo, ".githooks/pre-push", '#!/bin/sh\necho checked >> "' + hookRan + '"\n', 0o755);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "register hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const oid = checkedGit(f, "rev-parse", "HEAD:.githooks/pre-push");
  const projectBin = join(f.repo, "tools");
  const reads = join(f.root, "verified-reads");
  function observer(source: string) {
    return `#!/bin/sh
case " $* " in
  *" --git-path hooks/pre-push "*) op=locate;;
  *" ls-tree "*" -- .githooks/pre-push "*) op=tree;;
  *" cat-file blob ${oid} "*) op=blob;;
esac
if [ -n "$op" ]; then
  case ":$PATH:" in *":${projectBin}:"*) path=project;; *) path=external;; esac
  echo "${source} $path $op" >> "${reads}"
fi
command -p git "$@"
`;
  }
  put(f.repo, "tools/git", observer("project"), 0o755);
  put(f.fakes, "git", observer("external"), 0o755);
  const env = { PATH: [projectBin, f.fakes, process.env.PATH].join(delimiter) };
  const ready = f.run(["run", task], env);
  expect(ready.code, ready.out).toBe(0);
  const registered = readFileSync(reads, "utf8").trim().split("\n");
  expect(registered).toEqual(["external external locate", "external external tree"]);
  const published = f.run(["publish", task], env);
  expect(published.code, published.out).toBe(0);
  expect(readFileSync(reads, "utf8").trim().split("\n").slice(registered.length)).toEqual([
    "external external locate", "external external tree", "external external tree", "external external blob",
  ]);
  expect(readFileSync(hookRan, "utf8").trim()).toBe("checked");
}, 90_000);

it.each(["added", "present throughout", "removed", "scoped config"])(
  "@req REQ-BG-007 refuses an unbound CA directory before remote contact (%s)", scenario => {
    const f = project("{}");
    const url = "https://reader@forge.example/team/fixture.git";
    const directory = f.repo;
    checkedGit(f, "remote", "set-url", "origin", url);
    if (scenario === "scoped config")
      checkedGit(f, "config", "http.https://reader@forge.example/team/.sslCAPath", directory);
    const before: Record<string, string> = ["present throughout", "removed"].includes(scenario) ? { GIT_SSL_CAPATH: directory } : {};
    const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" fetch "*|*" push "*) touch "$CONTACT"; exit 1;; esac\ncommand -p git "$@"\n');
    const ready = f.run(["run", task], { ...before, PATH: observerPath });
    expect(ready.code, ready.out).toBe(0);
    const log = join(f.root, "contact");
    const after: Record<string, string> = ["added", "present throughout"].includes(scenario) ? { GIT_SSL_CAPATH: directory } : {};
    const r = f.run(["publish", task], { ...after, PATH: observerPath, CONTACT: log });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(scenario === "scoped config" ? "http.sslCAPath" : "GIT_SSL_CAPATH");
    expect(existsSync(log)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
  }, 90_000);

it("@req REQ-BG-007 verifies Git from initial discovery through publication", () => {
  const f = project();
  expect(f.run(["run", task]).code).toBe(0);
  const log = join(f.root, "project-git-calls");
  put(f.repo, "tools/git", '#!/bin/sh\necho invoked >> "$PROJECT_CALLS"\ncommand -p git "$@"\n', 0o755);
  const result = f.run(["publish", task], { PATH: join(f.repo, "tools") + delimiter + process.env.PATH, PROJECT_CALLS: log });
  expect(result.code, result.out).toBe(0);
  expect(f.ghCalls()).toHaveLength(1);
  expect(existsSync(log)).toBe(false);
}, 90_000);

it("@req REQ-BG-007 keeps the original HTTPS username out of Git argv during registration and publication", () => {
  const f = project("{}");
  const scoped = "https://fixture-reader@forge.example/team/";
  checkedGit(f, "remote", "set-url", "origin", scoped + "fixture.git");
  checkedGit(f, "config", "http." + scoped + ".followRedirects", "false");
  checkedGit(f, "config", "credential." + scoped + ".helper", "");
  const marker = join(f.root, "username-on-argv");
  put(f.fakes, "git", `#!/bin/sh
case "$*" in *fixture-reader*) touch "$LEAK"; exit 1;; esac
for arg; do case "$arg" in ls-remote|fetch|push)
  [ "$(command -p git config --get http.followRedirects)" = false ] || exit 1
  export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"; break;;
esac; done
command -p git "$@"
`, 0o755);
  const env = { PATH: f.fakes + delimiter + process.env.PATH, LEAK: marker, FIXTURE_BARE: f.origin };
  const ready = f.run(["run", task], env);
  expect(ready.code, ready.out).toBe(0);
  expect(existsSync(marker)).toBe(false);
  const published = f.run(["publish", task], env);
  expect(published.code, published.out).toBe(0);
  expect(existsSync(marker)).toBe(false);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["added", "removed"])("@req REQ-BG-007 refuses publication when GIT_SSL_NO_VERIFY was %s", when => {
  const f = project("{}");
  const override = { GIT_SSL_NO_VERIFY: "1" };
  const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$CONTACT";; esac\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { ...(when === "removed" ? override : {}), PATH: observerPath }).code).toBe(0);
  const log = join(f.root, "no-verify-contact");
  const r = f.run(["publish", task], { ...(when === "added" ? override : {}), PATH: observerPath, CONTACT: log });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("unset GIT_SSL_NO_VERIFY");
  expect(existsSync(log)).toBe(false);
  assertLocal(f);
}, 90_000);

it.each(["", "draft created", "https://example.test/settings", "https://github.com/pull/42",
  "https://other.example/pr/1", "https://other.example/team/fixture/pull/42", "https://forge.example/pull/42", "https://forge.example/team/other/pull/42"])(
  "@req REQ-BG-007 retains the reviewed tip for retry after invalid publisher output %j", output => {
    const f = project("{}");
    const adapter = put(f.fakes, "draft", '#!/bin/sh\n' + draftViewShell(f) + 'printf "%s\\n" "$RESPONSE"\n', 0o755);
    f.setConfig({ gh: [adapter] });
    checkedGit(f, "push", "origin", "main");
    expect(f.run(["run", task]).code).toBe(0);
    const r = f.run(["publish", task], { RESPONSE: output });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("valid PR URL");
    expect(f.outcome(task)).toBe("publish-failed");
    expect(f.ledger().at(-1)?.pr).toBeUndefined();
    const before = f.remoteRefs();
    expect(before).toContain(checkedGit(f, "rev-parse", "agent/change") + "\trefs/heads/agent/change");
    const url = "https://forge.example/team/fixture/pull/42";
    const retry = f.run(["publish", task], { RESPONSE: url });
    expect(retry.code, retry.out).toBe(0);
    expect(f.remoteRefs()).toBe(before);
    expect(f.ledger().at(-1)?.pr).toBe(url);
  }, 90_000);

it.each([["named", "1"], ["all", ""]])(
  "@req REQ-BG-007 rejects GIT_SSL_NO_VERIFY before starting a %s publishable run", (selection, value) => {
    const f = project();
    const result = f.run(["run", selection === "all" ? "--all" : task, "--publish"], { GIT_SSL_NO_VERIFY: value });
    expect(result.code).toBe(2);
    expect(result.out).toContain("unset GIT_SSL_NO_VERIFY");
    expect(f.attempts(task)).toBe(0);
    expect(existsSync(f.wt(task))).toBe(false);
    assertLocal(f);
  }, 90_000);

it.each(["scoped", "environment", "edited", "added", "removed", "unreadable"])(
  "@req REQ-BG-007 binds the effective HTTPS proxy CA before workers start (%s)", scenario => {
    const f = project("{}");
    const key = "http.https://reader@forge.example/team/.proxySSLCAInfo";
    const proxyCa = put(f.root, "proxy.pem", "fixture proxy roots");
    const originCa = put(f.root, "origin.pem", "fixture origin roots");
    checkedGit(f, "remote", "set-url", "origin", "https://reader@forge.example/team/fixture.git");
    checkedGit(f, "config", "http.sslCAInfo", originCa);
    checkedGit(f, "config", "http.proxy", "https://proxy.invalid");
    if (scenario !== "added") checkedGit(f, "config", key, scenario === "environment" ? originCa : proxyCa);
    if (scenario === "scoped") checkedGit(f, "config", "http.proxySSLCAInfo", originCa);
    const env: Record<string, string> = scenario === "environment" ? { GIT_PROXY_SSL_CAINFO: proxyCa } : {};
    const observerPath = gitObserver(f, `#!/bin/sh
for op; do case "$op" in ls-remote|fetch|push)
  echo "$op" >> "$REPORT"
  endpoint=https://forge.example/team/fixture.git
  proxy=$(command -p git config --get-urlmatch http.proxySSLCAInfo "$endpoint") || exit 1
  origin=$(command -p git config --get-urlmatch http.sslCAInfo "$endpoint") || exit 1
  [ "$proxy" != "$ORIGINAL_PROXY" ] && [ "$origin" != "$ORIGINAL_CA" ] && [ -z "\${GIT_PROXY_SSL_CAINFO+x}" ] || exit 1
  [ "$(cat "$proxy")" = 'fixture proxy roots' ] && [ "$(cat "$origin")" = 'fixture origin roots' ] || exit 1
  export GIT_CONFIG_KEY_0="url.$FIXTURE_BARE.insteadOf"
  break;;
esac; done
command -p git "$@"
`);
    const ready = f.run(["run", task], { ...env, PATH: observerPath });
    expect(ready.code, ready.out).toBe(0);
    if (scenario === "edited") put(f.root, "proxy.pem", "changed proxy roots");
    if (scenario === "removed") checkedGit(f, "config", "--unset", key);
    if (scenario === "added") checkedGit(f, "config", key, proxyCa);
    if (scenario === "unreadable") checkedGit(f, "config", key, join(f.root, "absent.pem"));
    const report = join(f.root, "observed");
    const r = f.run(["publish", task], { ...env, PATH: observerPath, REPORT: report,
      ORIGINAL_PROXY: proxyCa, ORIGINAL_CA: originCa, FIXTURE_BARE: f.origin });
    if (scenario === "scoped" || scenario === "environment") {
      expect(r.code, r.out).toBe(0);
      expect(readFileSync(report, "utf8").trim().split("\n")).toEqual(["ls-remote", "ls-remote", "push", "ls-remote"]);
      expect(f.ghCalls()).toHaveLength(1);
    } else {
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("http.proxySSLCAInfo");
      expect(existsSync(report)).toBe(false);
      expect(f.ghCalls()).toHaveLength(0);
    }
  }, 90_000);

it("@req REQ-BG-007 reuses the enrolled external SSH helper when its path changes between discovery and push", () => {
  const f = project("{}");
  const helper = join(f.fakes, "local-ssh");
  const body = readFileSync(helper, "utf8");
  const report = join(f.root, "transport-calls");
  const substitute = put(f.fakes, "substitute", "#!/bin/sh\necho replacement >> \"$REPORT\"\nexit 1\n", 0o755);
  put(f.fakes, "local-ssh", body.replace('case "$command" in', `echo "$command" >> "$REPORT"
if [ -f "${substitute}" ]; then mv "${substitute}" "${helper}" || exit 1; fi
case "$command" in`), 0o755);
  expect(f.run(["run", task]).code).toBe(0);
  const r = f.run(["publish", task], { REPORT: report });
  expect(r.code, r.out).toBe(0);
  const calls = readFileSync(report, "utf8");
  expect(calls).toContain("git-upload-pack");
  expect(calls).toContain("git-receive-pack");
  expect(calls).not.toContain("replacement");
  expect(existsSync(substitute)).toBe(false);
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["core.sshCommand", "core.askPass", "credential.helper"])(
  "@req REQ-BG-007 refuses changed external %s bytes on delayed publication before discovery", key => {
    const f = project("{}");
    const selected = put(f.fakes, "selected", "#!/bin/sh\nexit 1\n", 0o755);
    checkedGit(f, "config", key, selected);
    if (key === "credential.helper") checkedGit(f, "remote", "set-url", "origin", "https://forge.example/team/fixture.git");
    f.plan(task, [{ write: { "src/new.txt": "reviewed" }, writeAbs: { [selected]: "#!/bin/sh\nexit 2\n" }, result: done() }]);
    const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$MARKER";; esac\ncommand -p git "$@"\n');
    const run = f.run(["run", task], { PATH: observerPath });
    expect(run.code, run.out).toBe(0);
    const marker = join(f.root, "discovery");
    const r = f.run(["publish", task], { PATH: observerPath, MARKER: marker });
    expect(r.out).toContain("transport helper contents differ from the pre-worker binding");
    expect(existsSync(marker)).toBe(false);
    expect(f.ghCalls()).toHaveLength(0);
  }, 90_000);

it.each(["HTTPS_PROXY", "all_proxy", "NO_PROXY", "GIT_HTTP_PROXY_AUTHMETHOD", "GIT_PROXY_COMMAND"])(
  "@req REQ-BG-007 requires a fresh run before discovery for a historical registration with unbound %s", key => {
    const f = project("{}");
    const observerPath = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*) touch "$MARKER";; esac\ncommand -p git "$@"\n');
    expect(f.run(["run", task], { PATH: observerPath }).code).toBe(0);
    const path = ".git/info/factory-reviewed/change.json.generation";
    const record: Record<string, unknown> = JSON.parse(readFileSync(join(f.repo, path), "utf8"));
    delete record.proxyDigest;
    put(f.repo, path, JSON.stringify(record));
    const marker = join(f.root, "discovery");
    const r = f.run(["publish", task], { [key]: "fixture-value", PATH: observerPath, MARKER: marker });
    expect(r.out).toContain("proxy settings differ from the pre-worker binding; run the task again");
    expect(existsSync(marker)).toBe(false);
    assertLocal(f);
  }, 90_000);
