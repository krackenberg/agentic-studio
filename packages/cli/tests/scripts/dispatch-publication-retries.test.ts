import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { draftViewShell, checkedGit, project, gitObserver, task } from "./standing-orders-helpers";

it("@req REQ-BG-007 keeps executable Git overrides out of the credential-bearing publisher", () => {
  const f = project("{}");
  const ssh = join(f.fakes, "local-ssh");
  const env = { GIT_SSH: ssh, GIT_SSH_COMMAND: ssh, GIT_ASKPASS: ssh, SSH_ASKPASS: ssh, GH_TOKEN: "fixture-only" };
  const r = f.run(["run", task, "--publish"], env);
  expect(r.code, r.out).toBe(0);
  const publisher = f.ghCalls()[0].env;
  for (const key of ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_ASKPASS", "SSH_ASKPASS"]) expect(publisher).not.toHaveProperty(key);
  expect(publisher.GH_TOKEN).toBe("fixture-only");
}, 90_000);

it("@req REQ-BG-007 records a draft from an HTTPS destination with explicit port 443", () => {
  const f = project("{}");
  const adapter = put(f.fakes, "draft", "#!/bin/sh\n" + draftViewShell(f) + "echo https://forge.example:443/team/fixture/pull/7\n", 0o755);
  f.setConfig({ gh: [adapter] });
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "remote", "set-url", "origin", "https://forge.example:443/team/fixture.git");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" ls-remote "*|*" push "*) export GIT_CONFIG_KEY_0="url.$BARE.insteadOf";; esac\ncommand -p git "$@"\n');
  const r = f.run(["run", task, "--publish"], { PATH: path, BARE: f.origin });
  expect(r.code, r.out).toBe(0);
  expect(f.ledger().at(-1)).toMatchObject({ outcome: "published", pr: "https://forge.example:443/team/fixture/pull/7" });
}, 90_000);

it("@req REQ-BG-007 requires a new run to select another local mirror", () => {
  const f = project("{}");
  const mirror = join(f.root, "other.git");
  checkedGit(f, "clone", "--bare", f.origin, mirror);
  expect(f.run(["run", task]).code).toBe(0);
  checkedGit(f, "remote", "set-url", "--push", "origin", mirror);
  const r = f.run(["publish", task]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("push destination differs");
  expect(checkedGit(f, "--git-dir", mirror, "for-each-ref", "refs/heads/agent")).toBe("");
  expect(f.ghCalls()).toHaveLength(0);
  expect(f.run(["clean", task]).code).toBe(0);
  const fresh = f.run(["run", task, "--publish"], { FIXTURE_PR_REPO: mirror });
  expect(fresh.code, fresh.out).toBe(0);
  expect(checkedGit(f, "--git-dir", mirror, "rev-parse", "agent/change")).toBe(checkedGit(f, "rev-parse", "agent/change"));
}, 90_000);

it.each(["base", "missing", "default"])("@req REQ-BG-007 checks the remote %s after the pre-push hook and before writing", ref => {
  const f = project();
  const command = ref === "base" ? "update-ref refs/heads/main refs/heads/main^" : ref === "missing" ? "update-ref -d refs/heads/main" : "symbolic-ref HEAD refs/heads/alternate";
  checkedGit(f, "--git-dir", f.origin, "update-ref", "refs/heads/alternate", "main");
  const once = join(f.root, "hook-ran");
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\n[ -f " + JSON.stringify(once) + " ] && exit 0\ntouch " + JSON.stringify(once) + "\ngit --git-dir=" + JSON.stringify(f.origin) + " " + command + "\n", 0o755);
  checkedGit(f, "add", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "install hook");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  const r = f.run(["run", task, "--publish"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain(ref === "base" ? "behind the run base" : ref === "missing" ? "does not exist" : "changed before push");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
  if (ref !== "default") {
    const tip = checkedGit(f, "rev-parse", "agent/change");
    checkedGit(f, "--git-dir", f.origin, "update-ref", "refs/heads/main", f.head());
    const retry = f.run(["publish", task]);
    expect(retry.code, retry.out).toBe(0);
    expect(checkedGit(f, "--git-dir", f.origin, "rev-parse", "agent/change")).toBe(tip);
  }
}, 90_000);

it("@req REQ-BG-005 refuses a policy-free commit when its tree differs from the gated candidate", () => {
  const f = project("{}");
  put(f.repo, ".git/hooks/pre-commit", "#!/bin/sh\necho formatted > src/new.txt\ngit add src/new.txt\n", 0o755);
  const r = f.run(["run", task, "--publish"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("commit changed the gate-verified candidate");
  expect(f.outcome(task)).toBe("failed");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-005 refuses staging that transforms a gated file through a clean filter", () => {
  const f = project("{}");
  put(f.repo, ".gitattributes", "src/new.txt filter=fixture\n");
  checkedGit(f, "add", ".gitattributes");
  checkedGit(f, "commit", "-qm", "configure fixture filter");
  checkedGit(f, "config", "filter.fixture.clean", "sed s/new/formatted/g");
  checkedGit(f, "push", "origin", "main");
  const r = f.run(["run", task, "--publish"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("gate-verified candidate");
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each(["filter", "assume-unchanged", "skip-worktree"])("@req REQ-BG-005 refuses a tracked gate input hidden by %s", kind => {
  const f = project("{}");
  put(f.repo, "src/input", "original\n");
  if (kind === "filter") {
    put(f.repo, ".gitattributes", "src/input filter=fixture\n");
    checkedGit(f, "config", "filter.fixture.clean", "sed s/altered/original/g");
  }
  checkedGit(f, "add", ".");
  checkedGit(f, "commit", "-qm", "add gate input");
  checkedGit(f, "push", "origin", "main");
  f.plan(task, [{ write: { "src/input": "altered\n", "src/feature": "change" },
    git: kind === "filter" ? [] : [["update-index", "--" + kind, "src/input"]], result: "STATUS: done\nSUMMARY: change\n" }]);
  const r = f.run(["run", task, "--publish"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toMatch(/gate-verified candidate|index prevents worktree verification/);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it.each([true, false])("@req REQ-BG-005 keeps setup output outside the published delta (staged=%s)", staged => {
  const f = project("{}", { config: { setup: ["node", "-e", "require('node:fs').writeFileSync('setup-cache','cached')"] } });
  f.plan(task, [{ write: { "src/change": "ready" }, git: staged ? [["add", "setup-cache"]] : [], result: "STATUS: done\nSUMMARY: change\n" }]);
  const r = f.run(["run", task, "--publish"]);
  if (staged) {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("gate-verified candidate");
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
    expect(f.ghCalls()).toHaveLength(0);
  } else {
    expect(r.code, r.out).toBe(0);
    expect(checkedGit(f, "diff", "--name-only", f.head(), "agent/change")).toBe("src/change");
  }
}, 90_000);

it.each(["forward", "reverse"])("@req REQ-SO-010 @req REQ-BG-007 retains the policy receipt after an indeterminate %s ancestry check", direction => {
  const f = project();
  const remote = f.head();
  checkedGit(f, "commit", "--allow-empty", "-qm", "run base");
  const base = f.head();
  const pair = direction === "forward" ? base + " " + remote : remote + " " + base;
  const fault = join(f.root, "indeterminate");
  const path = gitObserver(f, '#!/bin/sh\ncase " $* " in *" merge-base --is-ancestor ' + pair + ' "*) [ ! -f "' + fault + '" ] || exit 128;; esac\ncommand -p git "$@"\n');
  expect(f.run(["run", task], { PATH: path }).code).toBe(0);
  const receipt = join(f.repo, ".git/info/factory-reviewed/change.json");
  const original = readFileSync(receipt, "utf8");
  put(f.root, "indeterminate", "fixture");
  const r = f.run(["publish", task], { PATH: path });
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("cannot verify remote base ancestry");
  expect(readFileSync(receipt, "utf8")).toBe(original);
  expect(f.ghCalls()).toHaveLength(0);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  unlinkSync(fault);
  checkedGit(f, "push", "origin", "main");
  const retry = f.run(["publish", task], { PATH: path });
  expect(retry.code, retry.out).toBe(0);
  expect(f.outcome(task)).toBe("published");
}, 90_000);

it("@req REQ-BG-007 verifies the direct interpreter of a nested hook helper", () => {
  const f = project("{}");
  const interpreter = put(f.root, "tool-runtime", "#!/bin/sh\nexec /bin/sh \"$@\"\n", 0o755);
  const marker = join(f.root, "helper-ran");
  put(f.repo, "tools/helper", "#!" + interpreter + "\ntouch " + JSON.stringify(marker) + "\n", 0o755);
  put(f.repo, ".githooks/pre-push", "#!/bin/sh\nexec tools/helper\n", 0o755);
  checkedGit(f, "add", "tools/helper", ".githooks/pre-push");
  checkedGit(f, "commit", "-qm", "install nested hook helper");
  checkedGit(f, "push", "origin", "main");
  checkedGit(f, "config", "core.hooksPath", ".githooks");
  expect(f.run(["run", task]).code).toBe(0);
  put(f.root, "tool-runtime", "#!/bin/sh\n# changed runtime\nexec /bin/sh \"$@\"\n", 0o755);
  const r = f.run(["publish", task]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("interpreter differs");
  expect(existsSync(marker)).toBe(false);
  expect(f.remoteRefs()).not.toContain("refs/heads/agent/");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);
