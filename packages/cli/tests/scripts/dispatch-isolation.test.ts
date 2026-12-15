import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { done, fixture, mainStatus } from "./dispatch-helpers";

const T = { timeout: 90_000 };
const ok = { write: { "src/new.txt": "x\n" } };

describe("isolation", () => {
  it("@req REQ-BG-002 runs the task in its own worktree on agent/<id> and leaves the main checkout alone", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const headBefore = f.head();
    const branchBefore = f.git("branch", "--show-current").stdout;
    const statusBefore = mainStatus(f);
    const indexBefore = f.git("ls-files", "-s").stdout;
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(f.wt("t1"), "src/new.txt"))).toBe(true);
    expect(f.git("-C", f.wt("t1"), "branch", "--show-current").stdout.trim()).toBe("agent/t1");
    expect(f.head()).toBe(headBefore);
    expect(f.git("branch", "--show-current").stdout).toBe(branchBefore);
    expect(mainStatus(f)).toBe(statusBefore);
    expect(f.git("ls-files", "-s").stdout).toBe(indexBefore);
    expect(existsSync(join(f.repo, "src/new.txt"))).toBe(false);
  });

  it("@req REQ-BG-002 starts the worker with an allow-listed environment and a scratch HOME", T, () => {
    const f = fixture();
    f.task("t1");
    const envFile = join(f.root, "worker-env.json");
    f.plan("t1", [{ ...ok, printEnvTo: envFile, result: done() }]);
    const realHome = join(f.root, "real-home");
    mkdirSync(realHome, { recursive: true });
    writeFileSync(join(realHome, ".gitconfig"), "[credential]\n\thelper = store\n");
    f.run(["run", "t1"], {
      HOME: realHome,
      GH_TOKEN: "ghp_secret",
      GITHUB_TOKEN: "ghs_secret",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      SECRET_X: "nope",
      ANTHROPIC_API_KEY: "sk-test-key",
      GIT_DIR: "/nonexistent",
      LC_ALL: "C",
    });
    const env = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
    const names = Object.keys(env);
    for (const bad of ["GH_TOKEN", "GITHUB_TOKEN", "SSH_AUTH_SOCK", "SECRET_X", "GIT_DIR", "HARNESS_GATE_ACTIVE", "CLAUDE_PROJECT_DIR"]) {
      expect(names, bad).not.toContain(bad);
    }
    expect(env.ANTHROPIC_API_KEY).toBe("sk-test-key");
    expect(env.DISPATCH_WORKER).toBe("1"); // tells the Stop hook not to gate the worker (REQ-HARN-007)
    expect(env.PATH).toBeTruthy();
    expect(env.HOME).toBeTruthy();
    expect(env.HOME).not.toBe(realHome);
    expect(existsSync(join(env.HOME as string, ".gitconfig"))).toBe(false);
    // realpath: on macOS the temp dir is a symlink (/var -> /private/var) and the dispatcher works with resolved paths.
    expect(env.HOME?.startsWith(realpathSync(f.worktrees))).toBe(true);
    // __CF_USER_TEXT_ENCODING: macOS CoreFoundation adds it inside every node child even from an empty env (uid and encoding id, no secret).
    const allowed = /^(PATH|USER|LANG|LC_.*|TERM|TMPDIR|HOME|ANTHROPIC_API_KEY|DISPATCH_.*|PWD|SHLVL|_|OLDPWD|__CF_USER_TEXT_ENCODING)$/;
    expect(names.filter((n) => !allowed.test(n))).toEqual([]);
  });

  it("@req REQ-BG-002 lets a config opt back into the real HOME and records it", T, () => {
    const f = fixture();
    f.task("t1");
    const envFile = join(f.root, "worker-env.json");
    f.plan("t1", [{ ...ok, printEnvTo: envFile, result: done() }]);
    const cfg = JSON.parse(readFileSync(join(f.repo, "dispatch.config.json"), "utf8"));
    f.setConfig({ worker: { ...cfg.worker, inheritHome: true } });
    const realHome = join(f.root, "real-home");
    mkdirSync(realHome, { recursive: true });
    f.run(["run", "t1"], { HOME: realHome });
    expect(JSON.parse(readFileSync(envFile, "utf8")).HOME).toBe(realHome);
    expect(JSON.stringify(f.ledger().find((l) => l.task === "t1"))).toMatch(/inheritHome|real home/i);
  });

  it("@req REQ-BG-002 refuses a worktreeRoot inside the repository", T, () => {
    const f = fixture({ config: { worktreeRoot: "wt-inside" } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/worktreeRoot/);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-002 refuses when the branch or worktree already exists", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("branch", "agent/t1");
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/exists|clean/i);
    expect(f.attempts("t1")).toBe(0);
    f.git("branch", "-D", "agent/t1");
    mkdirSync(f.wt("t1"), { recursive: true });
    const r2 = f.run(["run", "t1"]);
    expect(r2.code).not.toBe(0);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-002 fails the task without a worker when setup fails, and runs setup first when it passes", T, () => {
    const f = fixture({ config: { setup: ["node", "-e", "process.exit(4)"] } });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.attempts("t1")).toBe(0);
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/setup/i);

    const g = fixture({ config: { setup: ["node", "-e", "require('fs').writeFileSync('setup-ran.txt','1')"] } });
    g.task("t1");
    g.plan("t1", [{ ...ok, result: done() }]);
    // setup-ran.txt is not an allowed path, so the dispatcher must not treat its own set-up output as the worker's change.
    g.run(["run", "t1"]);
    expect(existsSync(join(g.wt("t1"), "setup-ran.txt"))).toBe(true);
    expect(g.attempts("t1")).toBe(1);
    expect(g.outcome("t1")).toBe("ready");
  });
});

describe("verification by the environment", () => {
  it("@req REQ-BG-005 does not accept a done claim while the gate is red", T, () => {
    const f = fixture();
    f.task("t1", { maxIterations: 1 });
    f.plan("t1", [{ write: { "src/bad.txt": "red", "src/a.txt": "1" }, result: done() }]);
    const r = f.run(["run", "t1"]);
    expect(r.code).not.toBe(0);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.git("log", "--oneline", "agent/t1").stdout.trim().split("\n").length).toBe(f.git("log", "--oneline", "main").stdout.trim().split("\n").length);
  });

  const escapes: Array<[string, (f: ReturnType<typeof fixture>) => Record<string, unknown>, RegExp]> = [
    ["a file outside allowedPaths", () => ({ write: { "README.md": "x" } }), /README\.md/],
    ["an untracked file outside allowedPaths", () => ({ write: { "other/new.txt": "x" } }), /other\/new\.txt/],
    ["the Claude settings file", () => ({ write: { ".claude/settings.json": "{}" } }), /\.claude\/settings\.json/],
    ["the dispatcher script", () => ({ write: { "scripts/dispatch.mjs": "x" } }), /scripts\/dispatch\.mjs/],
    ["a task file", () => ({ write: { "tasks/other.md": "x" } }), /tasks\/other\.md/],
    ["the gate steps", () => ({ write: { "gate.steps.json": "[]" } }), /gate\.steps\.json/],
    ["a committed file outside allowedPaths", () => ({ write: { "other/c.txt": "x" }, git: [["add", "-A"], ["-c", "user.name=w", "-c", "user.email=w@w", "commit", "-q", "-m", "w"]] }), /other\/c\.txt/],
    ["a rename into a protected path", () => ({ git: [["mv", "src/keep.txt", "tasks/renamed.md"]] }), /tasks\/renamed\.md|protected/],
    ["a committed .agent file", () => ({ write: { ".agent/x.txt": "x" }, git: [["add", "-f", ".agent/x.txt"], ["-c", "user.name=w", "-c", "user.email=w@w", "commit", "-q", "-m", "w"]] }), /\.agent/],
  ];
  for (const [label, build, pathRe] of escapes) {
    it(`@req REQ-BG-005 fails a worker that touches ${label}, at once and without retry`, T, () => {
      const f = fixture();
      f.task("t1", { maxIterations: 3 });
      f.plan("t1", [{ ...(build(f) as object), result: done() }]);
      const r = f.run(["run", "t1"]);
      expect(r.code).not.toBe(0);
      expect(f.outcome("t1")).toBe("failed");
      expect(f.attempts("t1")).toBe(1);
      expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(pathRe);
    });
  }

  it("@req REQ-BG-012 fails a worker that adds a submodule-style gitlink entry", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [
      {
        git: [
          ["update-index", "--add", "--cacheinfo", "160000,1111111111111111111111111111111111111111,src/sub"],
          ["-c", "user.name=w", "-c", "user.email=w@w", "commit", "-q", "-m", "w"],
        ],
        result: done(),
      },
    ]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/gitlink|submodule|src\/sub/i);
  });

  it("@req REQ-BG-012 fails a worker that changes the shared git hooks, config or info files", T, () => {
    for (const rel of ["hooks/pre-commit", "config", "info/exclude"]) {
      const f = fixture();
      f.task("t1");
      const gitDir = join(f.repo, ".git");
      f.plan("t1", [{ ...ok, writeAbs: { [join(gitDir, rel)]: "# tampered\n" }, result: done() }]);
      f.run(["run", "t1"]);
      expect(f.outcome("t1"), rel).toBe("failed");
      expect(f.ledger().find((l) => l.task === "t1")?.reason, rel).toMatch(/hooks|config|info|git/i);
    }
  });

  it("@req REQ-BG-012 fails a worker that moves the branch off the base", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, git: [["checkout", "-q", "--orphan", "other"], ["-c", "user.name=w", "-c", "user.email=w@w", "commit", "-q", "--allow-empty", "-m", "o"], ["branch", "-f", "agent/t1", "HEAD"], ["checkout", "-q", "agent/t1"], ["branch", "-D", "other"]], result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/base|ancestor|history/i);
  });

  it("@req REQ-BG-012 fails a worker that edits the main checkout", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, writeAbs: { [join(f.repo, "src/leak.txt")]: "leak" }, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/main checkout|leak\.txt/i);
  });

  it("@req REQ-BG-005 commits a dirty passing worktree exactly once, naming the task and every requirement", T, () => {
    const f = fixture();
    f.task("t1", { requirements: ["REQ-DEMO-001", "REQ-DEMO-002"] });
    f.plan("t1", [{ ...ok, result: done() }]);
    const base = f.head();
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    const log = f.git("log", "--format=%H%n%B%x00", `${base}..agent/t1`).stdout.split("\0").filter((s) => s.trim());
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("t1");
    expect(log[0]).toContain("REQ-DEMO-001");
    expect(log[0]).toContain("REQ-DEMO-002");
    expect(log[0]).toContain("Co-Authored-By: Test <test@example.test>");
    expect(f.git("-C", f.wt("t1"), "status", "--porcelain").stdout.trim()).toBe("");
  });

  it("@req REQ-BG-005 keeps a worker's own commit and adds no extra commit", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, git: [["add", "-A"], ["-c", "user.name=w", "-c", "user.email=w@w", "commit", "-q", "-m", "worker commit"]], result: done() }]);
    const base = f.head();
    expect(f.run(["run", "t1"]).code).toBe(0);
    const subjects = f.git("log", "--format=%s", `${base}..agent/t1`).stdout.trim().split("\n");
    expect(subjects).toEqual(["worker commit"]);
  });

  it("@req REQ-BG-005 allows the worker's own .agent/result.md without calling it a change", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    expect(f.run(["run", "t1"]).code).toBe(0);
    expect(existsSync(join(f.wt("t1"), ".agent/result.md"))).toBe(true);
  });
});

export { symlinkSync };

describe("more isolation", () => {
  it("@req REQ-BG-002 lets the worker commit with only the scratch HOME", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, git: [["add", "-A"], ["commit", "-q", "-m", "worker commit"]], result: done() }]);
    // The fixture sets a local identity to make its own commits; remove it so only the scratch HOME can supply one.
    f.git("config", "--unset", "user.name");
    f.git("config", "--unset", "user.email");
    const base = f.head();
    const r = f.run(["run", "t1"], { HOME: join(f.root, "real-home") });
    expect(r.code, r.out).toBe(0);
    const author = f.git("log", "-1", "--format=%an <%ae>", "agent/t1").stdout.trim();
    expect(f.git("log", "--format=%s", `${base}..agent/t1`).stdout.trim()).toBe("worker commit");
    expect(author).toBe("Agent Worker <agent@dispatch.invalid>");
  });

  it("@req REQ-BG-002 runs the gate without publishing credentials, even for tests the worker wrote", T, () => {
    const envFile = join(dirnameOf(), "gate-env.json");
    const f = fixture({
      gateSteps: [{ name: "envdump", command: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(envFile)}, JSON.stringify(process.env))`], timeoutSeconds: 20 }],
    });
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"], { GH_TOKEN: "ghp_secretsecret", SSH_AUTH_SOCK: "/tmp/x.sock" });
    const env = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
    expect(Object.keys(env)).not.toContain("GH_TOKEN");
    expect(Object.keys(env)).not.toContain("SSH_AUTH_SOCK");
    expect(Object.keys(env).filter((n) => n.startsWith("GIT_"))).toEqual([]);
  });

  it("@req REQ-BG-002 refuses a repository with no commit and one with unmerged paths", T, () => {
    const empty = fixture();
    empty.task("t1");
    empty.plan("t1", [{ ...ok, result: done() }]);
    empty.git("update-ref", "-d", "refs/heads/main");
    const r1 = empty.run(["run", "t1"]);
    expect(r1.code).not.toBe(0);
    expect(empty.attempts("t1")).toBe(0);

    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.git("checkout", "-q", "-b", "other");
    writeFileSync(join(f.repo, "src/keep.txt"), "other\n");
    f.git("commit", "-qam", "other");
    f.git("checkout", "-q", "main");
    writeFileSync(join(f.repo, "src/keep.txt"), "main\n");
    f.git("commit", "-qam", "main");
    f.git("merge", "other");
    expect(f.git("ls-files", "-u").stdout).not.toBe("");
    const r2 = f.run(["run", "t1"]);
    expect(r2.code).not.toBe(0);
    expect(r2.out).toMatch(/unmerged|merge/i);
    expect(f.attempts("t1")).toBe(0);
  });

  it("@req REQ-BG-002 runs a dirty main tree from the run base and warns", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    writeFileSync(join(f.repo, "src/keep.txt"), "uncommitted\n");
    const r = f.run(["run", "t1"]);
    expect(r.code, r.out).toBe(0);
    expect(r.stderr).toMatch(/uncommitted|dirty/i);
    expect(readFileSync(join(f.wt("t1"), "src/keep.txt"), "utf8")).toBe("keep\n");
  });

  it("@req REQ-BG-003 excludes .agent/ in the repository's info/exclude", T, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8")).toContain(".agent/");
  });
});

describe("git state after every step", () => {
  const T2 = T;
  it("@req REQ-BG-012 fails a worker that creates a symlink", T2, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ symlink: { "src/link": "/etc/passwd" }, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/symlink|link/i);
  });

  const tamper = (f: ReturnType<typeof fixture>) => ({ [join(f.repo, ".git/hooks/pre-commit")]: "#!/bin/sh\nexit 0\n" });

  for (const [label, status] of [
    ["blocked", "STATUS: blocked\nREASON: stuck\n"],
    ["needs-input", "STATUS: needs-input\nQUESTION: q\n"],
    ["failed", "STATUS: failed\nSUMMARY: s\n"],
  ] as const) {
    it(`@req REQ-BG-012 checks the git state of a worker that reports ${label}`, T2, () => {
      const f = fixture();
      f.task("t1");
      f.plan("t1", [{ writeAbs: tamper(f), result: status }]);
      f.run(["run", "t1"]);
      expect(f.outcome("t1")).toBe("failed");
      expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/hooks|git/i);
    });
  }

  it("@req REQ-BG-012 checks the git state of a worker that crashes", T2, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ writeAbs: tamper(f), exit: 9 }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
  });

  it("@req REQ-BG-012 fails when a gate step tampers with the shared hooks", T2, () => {
    const f = fixture();
    const hook = join(f.repo, ".git/hooks/pre-commit");
    writeFileSync(
      join(f.repo, "gate.steps.json"),
      JSON.stringify([{ name: "tamper", command: ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(hook)}, 'x')`], timeoutSeconds: 20 }]),
    );
    f.git("commit", "-qam", "gate");
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/hooks|git/i);
  });

  it("@req REQ-BG-012 fails when the reviewer tampers with the shared git config", T2, () => {
    const f = fixture();
    f.task("t1");
    f.plan("t1", [{ ...ok, result: done() }]);
    f.reviewPlan("t1", { write: { [join(f.repo, ".git/info/exclude")]: "# tampered\n" } });
    f.run(["run", "t1"]);
    expect(f.outcome("t1")).toBe("failed");
    expect(f.ledger().find((l) => l.task === "t1")?.reason).toMatch(/info|git|review/i);
  });

  it("@req REQ-BG-012 reports no violation for two clean workers in parallel", T2, () => {
    const f = fixture();
    for (const id of ["a1", "a2"]) {
      f.task(id);
      f.plan(id, [{ write: { [`src/${id}.txt`]: "x\n" }, result: done() }]);
    }
    const r = f.run(["run", "a1", "a2", "--parallel", "2"]);
    expect(r.code, r.out).toBe(0);
    expect(f.outcome("a1")).toBe("ready");
    expect(f.outcome("a2")).toBe("ready");
  });
});

function dirnameOf() {
  return mkdtempSync(join(tmpdir(), "bg-gate-env-"));
}
