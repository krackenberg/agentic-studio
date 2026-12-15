import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, put } from "./harness-helpers";
import { A, B, checked, commit, entry, fixture, git, hash, offer, read, template, untouched, type Fixture } from "./install-helpers";

function init(f: Fixture, level?: number) {
  const args = ["init", "--preset", "python"];
  if (level !== undefined) args.push("--level", String(level));
  return f.command(args);
}
const min = join(ROOT, "tests/fixtures/py-min");

function snapshot(f: Fixture) {
  const paths = git(f.dir, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
  return Object.fromEntries(paths.map(path => [path, hash(readFileSync(join(f.dir, path)))]));
}

function gateFails(f: Fixture, diagnostic: RegExp) {
  const r = f.cli(["gate"]);
  expect(r.code, r.stdout + r.stderr).toBe(1);
  expect(r.stdout + r.stderr).toMatch(diagnostic);
}

describe("Python consumer install and lifecycle", { timeout: 240_000 }, () => {
  for (const level of [3, 4, 5, 6, 7]) {
    it(`@req REQ-PY-001 initializes a fresh Python Level ${level} from the packed release`, () => {
      const f = fixture();
      expect(init(f, level).level).toBe(level);
      const config = JSON.parse(read(f.dir, "factory.config.json"));
      expect(config.preset).toBe("python");
      const schema = JSON.parse(read(f.dir, ".factory/factory-config.schema.json"));
      expect(schema.properties.preset.enum ?? [schema.properties.preset.const]).toContain(config.preset);
      expect(f.manifest()).toMatchObject({ level, preset: "python", factoryVersion: A });
      checked(f.cli(["check", "--level", String(level)]));
      if (level === 4) {
        expect(checked(f.local("python3.12", ["-m", "pytest", "--collect-only", "-q"]))).toMatch(/test_.*\.py::/);
        checked(f.cli(["trace", "--strict"]));
      }
      if (level === 5) {
        commit(f.dir, "fresh Python Level 5 consumer");
        put(f.dir, "src/change.py", "answer: int = 42\n");
        const scope = checked(f.local("npm", ["run", "-s", "review:scope", "--", "--base", "HEAD"]));
        expect(scope).toContain("review-security");
        const gate = f.local("npm", ["run", "-s", "review:gate"]);
        expect(gate.code).toBe(2);
        expect(gate.stdout).toContain("INCOMPLETE");
      }
      if (level === 7) {
        const worker = JSON.parse(read(f.dir, ".claude/worker-settings.json"));
        const dispatcher = JSON.parse(read(f.dir, "dispatch.config.json"));
        expect(dispatcher.worker.model).not.toBe(dispatcher.review.model);
        expect(dispatcher.worker.command).toEqual(expect.arrayContaining(["--settings", ".claude/worker-settings.json"]));
        expect(worker.permissions.deny).toEqual(expect.arrayContaining([
          "Bash(git push*)", "Bash(gh *)", "Bash(git remote*)", "Bash(git config*)",
          "Edit(./tasks/**)", "Edit(./factory.config.json)", "Edit(./dispatch.config.json)",
          "Edit(./.claude/worker-settings.json)", "Edit(./node_modules/**)",
        ]));
        expect(checked(f.local("npm", ["run", "-s", "dispatch", "--", "status"]))).toContain("no runs recorded yet");
      }
    });
  }

  it("@req REQ-PY-001 retains the TypeScript default and rejects unknown presets atomically", () => {
    const f = fixture();
    entry(f.command(["init", "--preset", "unknown"], 2, "error"), "--preset", "error");
    expect(readdirSync(f.dir)).toEqual([".git"]);
    f.command(["init"]);
    expect(f.manifest().preset).toBe("typescript");
  });

  it.each([6, 7])("@req REQ-PY-002 runs the Level %i gate on first commit and rejects isolated tool failures", (level) => {
    const f = fixture();
    cpSync(min, f.dir, { recursive: true });
    init(f, level);
    checked(f.cli(["gate"]));
    const before = read(f.dir, ".harness/log.jsonl").trim().split("\n").length;
    git(f.dir, "add", "-A");
    checked(f.local("git", ["commit", "-qm", "first gated commit"]));
    const head = git(f.dir, "rev-parse", "HEAD");
    const runs = read(f.dir, ".harness/log.jsonl").trim().split("\n");
    expect(runs).toHaveLength(before + 1);
    expect(JSON.parse(runs.at(-1)!)).toMatchObject({
      ok: true, steps: ["lint", "typecheck", "test", "trace", "level"].map(name => ({ name, ok: true })),
    });
    for (const [path, code, diagnostic] of [
      ["src/change.py", "import math\n", /ruff|F401|lint/i],
      ["src/change.py", "def identity(value):\n    return value\n", /mypy|typecheck|no-untyped-def/i],
      ["tests/test_failing.py", "def test_fails() -> None:\n    assert False\n", /pytest|test_fails/i],
      ["src/change.py", 'print("debug")\n', /print/i],
      ["src/change.py", "import typing\nvalue: typing.Any = 1\n", /Any/],
      ["src/change.py", "try:\n    pass\nexcept:\n    pass\n", /except|E722/i],
    ] as const) {
      put(f.dir, path, code);
      gateFails(f, diagnostic);
      if (path.startsWith("tests/")) {
        git(f.dir, "add", path);
        expect(f.local("git", ["commit", "-qm", "red gate"]).code).not.toBe(0);
        expect(git(f.dir, "rev-parse", "HEAD")).toBe(head);
        git(f.dir, "restore", "--staged", path);
      }
      rmSync(join(f.dir, path));
      checked(f.cli(["gate"]));
    }
  });

  it("@req REQ-PY-005 invokes the generated Edit hook in its consumer project", () => {
    const f = fixture();
    init(f, 6);
    const settings: { hooks: { PostToolUse: { matcher: string; hooks: { command: string }[] }[] } } =
      JSON.parse(read(f.dir, ".claude/settings.json"));
    const commands = settings.hooks.PostToolUse.filter(group => new RegExp(group.matcher).test("Edit"))
      .flatMap(group => group.hooks.map(hook => hook.command));
    const file = put(f.dir, "src/edited.py", 'count: int = "invalid"\n');
    const results = commands.map(command => spawnSync("sh", ["-c", command], {
      cwd: f.dir, env: { ...f.env, CLAUDE_PROJECT_DIR: f.dir }, encoding: "utf8",
      input: JSON.stringify({ tool_name: "Edit", tool_input: { file_path: file } }), timeout: 120_000,
    }));
    expect(results.some(r => r.status === 2 && r.stderr.includes("edited.py"))).toBe(true);
  });

  it("@req REQ-PY-006 retains Python and a local baseline during repeat init and promotion", () => {
    const f = fixture(true, B);
    expect(init(f).level).toBe(3);
    const edits = ["src/runtime.py", "pyproject.toml"].map(path => {
      const original = read(f.dir, path);
      const baseline = { version: B, hash: hash(original) };
      expect(f.manifest().files[path]?.baseline).toEqual(baseline);
      const local = original + "\n# Project customization\n";
      put(f.dir, path, local);
      return { path, baseline, local };
    });
    const before = snapshot(f);
    expect(f.command(["init"])).toMatchObject({ level: 3, entries: [] });
    expect(snapshot(f)).toEqual(before);
    f.init(5);
    expect(f.manifest()).toMatchObject({ preset: "python", level: 5, factoryVersion: B });
    expect(JSON.parse(read(f.dir, "factory.config.json")).preset).toBe("python");
    for (const { path, baseline, local } of edits) {
      expect(f.manifest().files[path]).toEqual({ baseline });
      expect(read(f.dir, path)).toBe(local);
    }
    checked(f.cli(["check", "--level", "5"]));
  });

  it("@req REQ-PY-006 preserves a customized bootstrap test until its Level 5 candidate is accepted", () => {
    const f = fixture();
    init(f, 3);
    const path = "tests/test_config.py";
    const baseline = f.manifest().files[path]!.baseline;
    const local = read(f.dir, path) + "\n# Local bootstrap check\n";
    put(f.dir, path, local);
    entry(f.command(["init", "--level", "5"], 1, "incomplete"), path, "conflict");
    expect(read(f.dir, path)).toBe(local);
    expect(f.manifest().files[path]?.baseline).toEqual(baseline);
    const candidate = read(f.dir, path + ".factory-new");
    expect(candidate).toContain("REQ-BOOT-001");
    put(f.dir, path, candidate);
    f.command(["init"]);
    expect(f.manifest()).toMatchObject({ preset: "python", level: 5 });
    expect(f.manifest().files[path]).toEqual({ baseline: { version: A, hash: hash(candidate) } });
    checked(f.cli(["check", "--level", "5"]));
  });

  for (const [from, to] of [["python", "ts"], ["ts", "python"]] as const) {
    it(`@req REQ-PY-006 rejects switching ${from} to ${to} at the same or higher level`, () => {
      const f = fixture();
      f.command(["init", "--preset", from]);
      const before = snapshot(f);
      for (const level of ["3", "5"]) {
        entry(f.command(["init", "--preset", to, "--level", level], 2, "error"), "--preset", "error");
        expect(snapshot(f)).toEqual(before);
      }
    });
  }

  it("@req REQ-PY-006 preserves compatible project-owned tool settings on both adoptions", () => {
    const reference = fixture();
    init(reference, 3);
    const settings = "pyproject.toml";
    const pins = "requirements-dev.txt";
    const originalPins = read(reference.dir, pins);
    let local = read(reference.dir, settings) + "\n[tool.ruff]\nline-length = 100\n";
    const f = fixture();
    put(f.dir, pins, originalPins);
    for (const args of [["--preset", "python", "--adopt"], ["--adopt"]]) {
      put(f.dir, settings, local);
      const report = f.command(["init", ...args]);
      entry(report, settings, "skipped");
      entry(report, pins, "skipped");
      checked(f.cli(["check", "--level", "3"]));
      expect(read(f.dir, settings)).toBe(local);
      expect(read(f.dir, pins)).toBe(originalPins);
      const manifest = f.manifest();
      expect(manifest).toMatchObject({ preset: "python", adopted: true });
      expect(manifest.files[settings]).toBeUndefined();
      expect(manifest.files[pins]).toBeUndefined();
      local += "# Edited between adoptions\n";
    }
  });

  it("@req REQ-PY-006 upgrades a Python consumer from A to B with an edited candidate", () => {
    const f = fixture();
    init(f, 5);
    const paths = Object.keys(f.manifest().files);
    const managed = paths.find(path => path.endsWith(".py"));
    expect(managed, "an installed Python file").toBeDefined();
    if (!managed) throw new Error("Python inventory is empty");
    const prior = f.manifest().files[managed]!.baseline;
    const installed = read(f.dir, managed);
    const local = installed + "\n# Local customization\n";
    put(f.dir, managed, local);
    offer(A, B);
    const report = f.command(["upgrade"], 1, "incomplete");
    entry(report, managed, "pending");
    entry(report, untouched, "updated");
    expect(read(f.dir, managed)).toBe(local);
    expect(read(f.dir, managed + ".factory-new")).toBe(installed + "\n# Release B\n");
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: B, hash: hash(template(B, untouched)) });
    const candidate = read(f.dir, managed + ".factory-new");
    const target = { version: B, hash: hash(candidate) };
    expect(f.manifest().files[managed]).toEqual({ baseline: prior, pending: target });
    expect(f.manifest()).toMatchObject({ preset: "python", level: 5, factoryVersion: B });
    const beforeRetry = snapshot(f);
    entry(f.command(["upgrade"], 1, "incomplete"), managed, "pending");
    expect(snapshot(f)).toEqual(beforeRetry);
    put(f.dir, managed, candidate);
    entry(f.command(["upgrade"]), managed, "updated");
    expect(f.manifest().files[managed]).toEqual({ baseline: target });
    expect(() => read(f.dir, managed + ".factory-new")).toThrow(/ENOENT/);
    expect(f.command(["upgrade"]).entries).toEqual([]);
    checked(f.cli(["check", "--level", "5"]));
  });
});
