import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, cleanEnv, exitIfFile, git, marker, put, readReal, run, scratch, step, writeSteps } from "./harness-helpers";

function spawnShell(dir: string, command: string): number | null {
  return spawnSync("sh", ["-c", command], { cwd: dir, env: cleanEnv() }).status;
}

const GATE = "scripts/gate.mjs";
const gateDir = () => scratch([GATE]);

describe("gate runs steps in order and never passes silently", () => {
  it("@req REQ-HARN-002 stops at the first failing step, names it and shows its output", () => {
    const dir = gateDir();
    writeSteps(dir, [
      step("alpha", marker("ran-alpha")),
      step("bravo", "console.error('boom-output'); process.exitCode = 1"),
      step("charlie", marker("ran-charlie")),
    ]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("bravo");
    expect(r.stderr).toContain("boom-output");
    expect(existsSync(join(dir, "ran-alpha"))).toBe(true);
    expect(existsSync(join(dir, "ran-charlie"))).toBe(false);
  });

  it("@req REQ-HARN-002 exits 0 only when every step passes", () => {
    const dir = gateDir();
    writeSteps(dir, [step("alpha", marker("ran-alpha")), step("bravo", marker("ran-bravo"))]);
    expect(run(dir, GATE).code).toBe(0);
    expect(existsSync(join(dir, "ran-bravo"))).toBe(true);
  });

  it("@req REQ-HARN-002 a step killed by a signal is a failure", () => {
    const dir = gateDir();
    writeSteps(dir, [step("doomed", "process.kill(process.pid, 'SIGKILL')")]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("doomed");
    expect(r.stderr).toMatch(/signal|SIGKILL/i);
  });

  it("@req REQ-HARN-002 a command that cannot start is a failure", () => {
    const dir = gateDir();
    writeSteps(dir, [{ name: "ghost", command: ["definitely-not-a-command-xyz"] }]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("ghost");
    expect(r.stderr).toMatch(/start|ENOENT|spawn/i);
  });

  it("@req REQ-HARN-002 a step that exceeds its timeout is a failure", { timeout: 30000 }, () => {
    const dir = gateDir();
    writeSteps(dir, [step("slowpoke", "setTimeout(() => {}, 60000)", { timeoutSeconds: 1 })]);
    const started = Date.now();
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("slowpoke");
    expect(r.stderr).toMatch(/timed out after 1s/);
    expect(Date.now() - started).toBeLessThan(30000); // killed, not waited out
  });

  it("@req REQ-HARN-002 a step whose output overflows the buffer is a failure", { timeout: 30000 }, () => {
    const dir = gateDir();
    writeSteps(dir, [step("firehose", "process.stdout.write('x'.repeat(70 * 1024 * 1024))")]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("firehose");
    expect(r.stderr).toContain("64 MB");
    expect(r.stderr.length).toBeLessThan(8000);
  });

  it("@req REQ-HARN-002 prints only the last 40 lines of a failing step", () => {
    const dir = gateDir();
    writeSteps(dir, [
      step("chatty", "for (let i = 1; i <= 200; i++) console.log('line-' + i); process.exitCode = 1"),
    ]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("line-200");
    expect(r.stderr).toContain("line-161");
    expect(r.stderr).not.toContain("line-160\n");
  });

  it("@req REQ-HARN-002 prints at most 4000 characters of a failing step's output", () => {
    const dir = gateDir();
    writeSteps(dir, [step("wide", "console.log('y'.repeat(10000)); process.exitCode = 1")]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("wide");
    expect(r.stderr).toContain("y".repeat(4000));
    expect(r.stderr).not.toContain("y".repeat(4001));
  });

  const ok = ["node", "-e", "0"];
  const badConfigs: Array<[string, string | null, RegExp]> = [
    ["a missing file", null, /cannot be read/],
    ["invalid JSON", "{", /not valid JSON/],
    ["an empty array", "[]", /non-empty array/],
    ["a top-level object", JSON.stringify({ steps: [] }), /non-empty array/],
    ["an entry that is not an object", JSON.stringify([1]), /must be an object/],
    ["a step with no command", JSON.stringify([{ name: "a" }]), /"command"/],
    ["an empty command array", JSON.stringify([{ name: "a", command: [] }]), /"command"/],
    ["a command that is a string", JSON.stringify([{ name: "a", command: "node -e 0" }]), /"command"/],
    ["a command with a non-string element", JSON.stringify([{ name: "a", command: ["node", 1] }]), /"command"/],
    ["a step with no name", JSON.stringify([{ command: ok }]), /"name"/],
    ["duplicate names", JSON.stringify([step("a", "0"), step("a", "0")]), /duplicate/],
    ["a zero timeoutSeconds", JSON.stringify([{ name: "a", command: ok, timeoutSeconds: 0 }]), /timeoutSeconds/],
    ["a non-numeric timeoutSeconds", JSON.stringify([{ name: "a", command: ok, timeoutSeconds: "x" }]), /timeoutSeconds/],
  ];
  for (const [label, text, reason] of badConfigs) {
    it(`@req REQ-HARN-002 fails on ${label}`, () => {
      const dir = gateDir();
      if (text !== null) writeSteps(dir, text);
      const r = run(dir, GATE);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("gate.steps.json");
      expect(r.stderr).toMatch(reason);
    });
  }

  it("@req REQ-HARN-002 refuses to start inside another gate run, and sets the flag for its steps", () => {
    const dir = gateDir();
    writeSteps(dir, [step("alpha", marker("ran-alpha"))]);
    const nested = run(dir, GATE, { env: { HARNESS_GATE_ACTIVE: "1" } });
    expect(nested.code).toBe(1);
    expect(nested.stderr).toMatch(/HARNESS_GATE_ACTIVE|nested/i);
    expect(existsSync(join(dir, "ran-alpha"))).toBe(false);
    expect(existsSync(join(dir, ".harness"))).toBe(false); // a refused nested start is not logged
    expect(run(dir, GATE, { env: { HARNESS_GATE_ACTIVE: "" } }).code).toBe(1); // set, even if empty
    expect(existsSync(join(dir, "ran-alpha"))).toBe(false);
    expect(existsSync(join(dir, ".harness"))).toBe(false);

    writeSteps(dir, [step("flag", "require('fs').writeFileSync('flag', process.env.HARNESS_GATE_ACTIVE || '')")]);
    expect(run(dir, GATE).code).toBe(0);
    expect(readFileSync(join(dir, "flag"), "utf8")).toBe("1");
  });
});

describe("gate log", () => {
  const readLog = (dir: string) =>
    readFileSync(join(dir, ".harness", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

  it("@req REQ-HARN-008 appends one structured line per run, omitting skipped steps", () => {
    const dir = gateDir();
    writeSteps(dir, [step("alpha", "0"), step("bravo", "process.exit(1)"), step("charlie", "0")]);
    run(dir, GATE);
    writeSteps(dir, [step("alpha", "0"), step("bravo", "0"), step("charlie", "0")]);
    run(dir, GATE);

    expect(readLog(dir)).toHaveLength(2);
    const [failed, passed] = readLog(dir);
    expect(failed.ok).toBe(false);
    expect(Number.isNaN(Date.parse(failed.ts))).toBe(false);
    expect(failed.ts).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(Number.isInteger(failed.durationMs)).toBe(true);
    expect(failed.steps.map((s: { name: string; ok: boolean }) => [s.name, s.ok])).toEqual([
      ["alpha", true],
      ["bravo", false],
    ]);
    expect(Number.isInteger(failed.steps[0].durationMs)).toBe(true);
    expect(passed.ok).toBe(true);
    expect(passed.steps.map((s: { name: string; ok: boolean }) => [s.name, s.ok])).toEqual([
      ["alpha", true],
      ["bravo", true],
      ["charlie", true],
    ]);
  });

  it("@req REQ-HARN-008 logs a config error with no steps", () => {
    const dir = gateDir();
    expect(run(dir, GATE).code).toBe(1);
    const [line] = readLog(dir);
    expect(line.ok).toBe(false);
    expect(line.steps).toEqual([]);
    expect(line.ts).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(Number.isInteger(line.durationMs)).toBe(true);
  });

  it("@req REQ-HARN-008 an unwritable log never changes the result", () => {
    const dir = gateDir();
    put(dir, ".harness", "a regular file where the directory should be");
    writeSteps(dir, [step("alpha", "0")]);
    expect(run(dir, GATE).code).toBe(0);
    writeSteps(dir, [step("alpha", "process.exit(1)")]);
    const r = run(dir, GATE);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("alpha");
  });

  it("@req REQ-HARN-008 .harness/ is gitignored", () => {
    expect(readReal(".gitignore").split("\n").map((l) => l.trim())).toContain(".harness/");
  });
});

describe("pre-commit hook", () => {
  function hookedRepo() {
    const dir = scratch([GATE, ".githooks/pre-commit"]);
    put(dir, ".githooks/pre-commit", readFileSync(join(dir, ".githooks/pre-commit"), "utf8"), 0o755);
    writeSteps(dir, [step("flagcheck", exitIfFile("fail.flag"))]);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "commit.gpgsign", "false");
    const setup = JSON.parse(readReal("package.json")).scripts?.setup as string | undefined;
    expect(setup, "package.json must define a setup script").toBeTypeOf("string");
    const r = spawnShell(dir, setup as string);
    expect(r).toBe(0);
    return dir;
  }
  const count = (dir: string) => Number(git(dir, "rev-list", "--count", "HEAD").stdout.trim());

  it("@req REQ-HARN-001 rejects a commit while the gate fails and accepts it once it passes", { timeout: 30000 }, () => {
    const dir = hookedRepo();
    put(dir, "README.md", "hello\n");
    git(dir, "add", "README.md");
    expect(git(dir, "commit", "-q", "-m", "initial").code).toBe(0);
    expect(count(dir)).toBe(1);

    put(dir, "a.txt", "a\n");
    git(dir, "add", "a.txt");
    put(dir, "fail.flag", "");
    const rejected = git(dir, "commit", "-q", "-m", "second");
    expect(rejected.code).not.toBe(0);
    expect(rejected.out).toContain("flagcheck");
    expect(count(dir)).toBe(1);

    rmSync(join(dir, "fail.flag"));
    expect(git(dir, "commit", "-q", "-m", "second").code).toBe(0);
    expect(count(dir)).toBe(2);
  });

  it("scratch git calls ignore GIT_* variables inherited from an outer hook", { timeout: 30000 }, () => {
    // Inside a real pre-commit hook git exports GIT_INDEX_FILE; a scratch repo must not write to it.
    const outer = join(scratch(), "outer-index");
    const saved = process.env.GIT_INDEX_FILE;
    process.env.GIT_INDEX_FILE = outer;
    try {
      const dir = hookedRepo();
      put(dir, "README.md", "hello\n");
      git(dir, "add", "README.md");
      expect(git(dir, "commit", "-q", "-m", "initial").code).toBe(0);
      expect(existsSync(outer)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = saved;
    }
  });

  it("@req REQ-HARN-001 npm run setup points core.hooksPath at .githooks", { timeout: 30000 }, () => {
    const dir = scratch();
    git(dir, "init", "-q", "-b", "main");
    const setup = JSON.parse(readReal("package.json")).scripts?.setup as string;
    expect(setup).toBeTypeOf("string");
    expect(spawnShell(dir, setup)).toBe(0);
    expect(git(dir, "config", "core.hooksPath").stdout.trim()).toBe(".githooks");
  });

  it("@req REQ-HARN-001 the hook is tracked with mode 100755", () => {
    const r = git(ROOT, "ls-files", "-s", ".githooks/pre-commit");
    expect(r.stdout).toMatch(/^100755 /);
  });
});
