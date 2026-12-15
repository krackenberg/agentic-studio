import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A, B, C, checked, commit, entry, fixture, git, hash, manifestPath, name, offer, unauthorized, read, template, managed } from "./install-helpers";
import { put } from "./harness-helpers";

const slow = { timeout: 180_000 };
describe("packed releases and public factory init", slow, () => {
  it("serves distinct packed releases and the real TypeScript toolchain locally", () => {
    const f = fixture();
    offer(A, B, C);
    checked(f.local("npm", ["install", "--no-save", name + "@" + B, "typescript", "vitest"]));
    expect(read(f.dir, "node_modules/" + name + "/" + managed)).toBe(template(B, managed));
    expect(template(A, managed)).not.toBe(template(B, managed));
    expect(checked(f.local("node_modules/.bin/tsc", ["--version"]))).toMatch(/Version/);
    expect(checked(f.local("node_modules/.bin/vitest", ["--version"]))).toMatch(/vitest/);
  });

  it("@req REQ-INSTALL-001 retries a failed npm install without partial files and passes the installed Level 3 check", () => {
    const f = fixture();
    unauthorized();
    const failed = f.initScript();
    expect(failed.code, failed.stderr).toBe(1);
    expect(JSON.parse(failed.stdout)).toMatchObject({ status: "error", entries: [{ path: "npm" }] });
    expect(readdirSync(f.dir)).toEqual([".git"]);
    offer(A);
    const report = JSON.parse(checked(f.initScript("--preset", "ts", "--level", "3")));
    expect(report).toMatchObject({ status: "ok", level: 3 });
    checked(f.cli(["check", "--level", "3"]));
    expect(f.manifest().factoryVersion).toBe(A);
    for (const [path, record] of Object.entries(f.manifest().files)) {
      expect(record.baseline.hash).toBe(hash(readFileSync(join(f.dir, path))));
    }
    expect(JSON.parse(checked(f.initScript()))).toEqual({ status: "ok", level: 3, entries: [] });
  });

  for (const [option, value] of [["--level","0"],["--level","2"],["--level","8"],["--level","3.5"],["--preset","unknown"],["--preset","cobol"]] as const) {
    it(`@req REQ-INSTALL-001 rejects ${option} ${value} with a structured error before writing`, () => {
      const f = fixture();
      const r = f.command(["init", option, value], 2, "error");
      entry(r, option, "error");
      expect(readdirSync(f.dir)).toEqual([".git"]);
    });
  }
  it("@req REQ-INSTALL-001 rejects a non-Git directory without creating files", () => {
    const f = fixture(false);
    entry(f.command(["init"], 2, "error"), "git", "error");
    expect(readdirSync(f.dir)).toEqual([]);
  });

  for (const level of [3, 4, 5, 6, 7]) {
    it(`@req REQ-INSTALL-002 boots a fresh consumer at level ${level} from the packed release`, () => {
      const f = fixture();
      expect(f.command(["init", "--preset", "ts", "--level", String(level)]).level).toBe(level);
      checked(f.cli(["check", "--level", String(level)]));
      expect(f.manifest()).toMatchObject({ level, preset: "typescript", factoryVersion: A });
      const pkg = JSON.parse(read(f.dir, "package.json"));
      expect(pkg).toMatchObject({ private: true, devDependencies: { [name]: A } });
      expect(JSON.parse(read(f.dir, "factory.config.json"))).toMatchObject({ preset: "typescript" });
      expect(JSON.parse(read(f.dir, "factory.config.json"))).not.toHaveProperty("$schema");
      expect(JSON.parse(read(f.dir, ".factory/factory-config.schema.json"))).toBeTypeOf("object");
      expect(existsSync(join(f.dir, "package-lock.json"))).toBe(true);
      for (const path of [".githooks/pre-commit", ".github/workflows/ci.yml"]) {
        expect(existsSync(join(f.dir, path)), path).toBe(level >= 6);
      }
      if (level >= 6) {
        expect(statSync(join(f.dir, ".githooks/pre-commit")).mode & 0o111).toBeTruthy();
        expect(git(f.dir, "config", "--local", "--get", "core.hooksPath")).toBe(".githooks");
        expect(existsSync(join(f.dir, ".harness/log.jsonl"))).toBe(false);
        commit(f.dir, "first commit through installed gate");
        expect(git(f.dir, "rev-list", "--count", "HEAD")).toBe("1");
        expect(git(f.dir, "ls-files", "--stage", ".githooks/pre-commit")).toMatch(/^100755/);
        const runs = read(f.dir, ".harness/log.jsonl").trim().split("\n");
        expect(runs).toHaveLength(1);
        expect(JSON.parse(runs[0]!)).toMatchObject({
          ok: true,
          steps: ["typecheck", "test", "trace", "level"].map(name => ({ name, ok: true })),
        });
        expect(git(f.dir, "check-ignore", ".harness/log.jsonl")).toBe(".harness/log.jsonl");
      }
      if (level >= 4) {
        expect(checked(f.local("npm", ["run", "-s", "check:trace", "--", "--strict"]))).toContain("1 requirements, all cited");
        for (const path of ["templates/TASK.md", "templates/REQUIREMENTS.md", ".claude/agents/requirements-analyst.md",
          ".claude/agents/requirements-critic.md", "docs/requirements-workflow.md"]) {
          expect(read(f.dir, path)).toBe(template(A, path));
        }
        const before = read(f.dir, manifestPath);
        expect(f.command(["init"])).toMatchObject({ level, entries: [] });
        expect(f.init(level).entries).toEqual([]);
        entry(f.command(["init", "--level", "3"], 2, "error"), "--level", "error");
        expect(read(f.dir, manifestPath)).toBe(before);
      }
      if (level === 5) {
        const paths = [".claude/agents/review-security.md", ".claude/agents/review-test-quality.md",
          ".claude/agents/review-complexity.md", ".claude/agents/review-requirements.md",
          ".claude/skills/pr-review/SKILL.md", "docs/review-contract.md", "docs/tooling.md"];
        const records = f.manifest().files;
        for (const path of paths) {
          const bytes = template(A, path);
          expect(read(f.dir, path)).toBe(bytes);
          expect(records[path]?.baseline).toEqual({ version: A, hash: hash(bytes) });
        }
        commit(f.dir, "fresh Level 5 consumer");
        put(f.dir, "src/change.ts", "export const change = true;\n");
        const scope = checked(f.local("npm", ["run", "-s", "review:scope", "--", "--base", "HEAD"]));
        expect(scope).toContain("review-security");
        expect(git(f.dir, "check-ignore", ".review/scope.json")).toBe(".review/scope.json");
        const gate = f.local("npm", ["run", "-s", "review:gate"]);
        expect(gate.code).toBe(2);
        expect(gate.stdout).toContain("INCOMPLETE");
      }
      if (level === 3) {
        const next = f.cli(["check", "--level", "4"]);
        expect(next.code).toBe(1);
        expect(next.stdout).toMatch(/FAIL\s+L4.*templates/i);
      }
    });
  }

  it("@req REQ-INSTALL-002 preserves existing active hooks when fresh Level 6 setup would displace them", () => {
    const f = fixture();
    const hook = put(f.dir, ".git/hooks/pre-commit", "#!/bin/sh\nexit 0\n", 0o755);
    entry(f.command(["init", "--level", "6"], 1, "incomplete"), "core.hooksPath", "conflict");
    expect(readFileSync(hook, "utf8")).toBe("#!/bin/sh\nexit 0\n");
    expect(readdirSync(f.dir)).toEqual([".git"]);
    expect(f.local("git", ["config", "--local", "--get", "core.hooksPath"]).code).toBe(1);
  });

  it("@req REQ-INSTALL-004 records raw file hashes and excludes the manifest and dependencies", () => {
    const f = fixture();
    expect(f.command(["init"]).level).toBe(3);
    const manifest = f.manifest();
    expect(manifest).toMatchObject({ schemaVersion: 1, factoryVersion: A });
    const files = git(f.dir, "ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
    expect(Object.keys(manifest.files).sort()).toEqual(files.filter(p => p !== manifestPath).sort());
    for (const path of files.filter(p => p !== manifestPath)) {
      expect(manifest.files[path]?.baseline).toEqual({ version: A, hash: hash(readFileSync(join(f.dir, path))) });
    }
  });

  it("@req REQ-INSTALL-002 repeats default init and promotes 3 to 5 without claiming a local edit", () => {
    const f = fixture();
    f.command(["init"]);
    commit(f.dir, "level three");
    for (let i = 0; i < 2; i++) expect(f.command(["init"]).entries).toEqual([]);
    expect(git(f.dir, "status", "--porcelain")).toBe("");
    const local = put(f.dir, "docs/index.md", "Local context\n");
    const before = f.manifest().files;
    const lock = read(f.dir, "package-lock.json");
    const notes = "# Project instructions\n\n";
    put(f.dir, "AGENTS.md", notes + read(f.dir, "AGENTS.md"));
    f.init(5);
    expect(readFileSync(local, "utf8")).toBe("Local context\n");
    const after = f.manifest().files;
    expect(read(f.dir, "package-lock.json")).toBe(lock);
    expect(read(f.dir, "AGENTS.md")).toBe(notes + template(A, "templates/level-5/AGENTS.md"));
    const changed = ["AGENTS.md", "package.json", ".gitignore", "tests/config.test.ts"];
    for (const [path, record] of Object.entries(before)) {
      if (!changed.includes(path)) expect(after[path], path).toEqual(record);
    }
    for (const path of Object.keys(after).filter(path => changed.includes(path) || !before[path])) {
      expect(after[path]?.baseline, path).toEqual({ version: A, hash: hash(readFileSync(join(f.dir, path))) });
    }
    const promoted = read(f.dir, manifestPath);
    checked(f.cli(["check", "--level", "5"]));
    expect(f.init(5).entries).toEqual([]);
    expect(f.command(["init"]).entries).toEqual([]);
    expect(read(f.dir, manifestPath)).toBe(promoted);
    entry(f.command(["init", "--level", "4"], 2, "error"), "--level", "error");
  });

  it("@req REQ-INSTALL-002 retries promotion after a required managed file was edited", () => {
    const f = fixture();
    f.init(3);
    const path = "tests/config.test.ts";
    const original = f.manifest().files[path]!;
    const edited = read(f.dir, path) + "// local test note\n";
    put(f.dir, path, edited);
    for (const args of [["init", "--level", "5"], ["init"]]) {
      entry(f.command(args, 1, "incomplete"), path, "conflict");
      expect(read(f.dir, path)).toBe(edited);
      expect(f.manifest()).toMatchObject({ level: 5, files: { [path]: {
        baseline: original.baseline, pending: { version: A, hash: hash(read(f.dir, path + ".factory-new")) },
      } } });
    }
    const accepted = read(f.dir, path + ".factory-new");
    put(f.dir, path, accepted);
    expect(f.command(["init"]).level).toBe(5);
    expect(f.manifest().files[path]).toEqual({ baseline: { version: A, hash: hash(accepted) } });
    expect(existsSync(join(f.dir, path + ".factory-new"))).toBe(false);
    checked(f.cli(["check", "--level", "5"]));
  });

  it("@req REQ-INSTALL-003 preserves collisions on plain init and reports skipped files on repeated adoption", () => {
    const f = fixture();
    const files = { "package.json": '{"private":true}\n', "package-lock.json": '{"lockfileVersion":3}\n',
      ".gitignore": "build/\n", "tsconfig.json": "{}\n",
      ".github/workflows/ci.yml": "# project CI\n", ".githooks/pre-commit": "#!/bin/sh\nexit 0\n" };
    for (const [path, bytes] of Object.entries(files)) put(f.dir, path, bytes);
    commit(f.dir, "existing consumer");
    f.command(["init", "--level", "6"], 1, "incomplete");
    expect(git(f.dir, "status", "--porcelain")).toBe("");
    for (let i = 0; i < 2; i++) {
      const r = f.command(["init", "--level", "6", "--adopt"], 1, "incomplete");
      for (const [path, bytes] of Object.entries(files)) {
        expect(read(f.dir, path)).toBe(bytes);
        expect(f.manifest().files[path]).toBeUndefined();
      }
      entry(r, ".githooks/pre-commit", "skipped");
      expect(r.level).toBe(6);
    }
  });
});
