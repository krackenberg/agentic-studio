import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { put } from "./harness-helpers";
import { A, B, checked, entry, git, hash, name, offer, read, template, untouched } from "./install-helpers";
import { goFixture } from "./go-fixture";

describe("packed Go consumer", { timeout: 240_000 }, () => {
  for (const level of [3, 4, 5, 6, 7]) {
    it(`@req REQ-GO-001 initializes a fresh Go Level ${level}`, () => {
      const f = goFixture();
      f.command(["init", "--level", String(level), "--preset", "go"]);
      expect(f.manifest()).toMatchObject({ level, preset: "go" });
      expect(JSON.parse(read(f.dir, "factory.config.json")).preset).toBe("go");
      const pkg = JSON.parse(read(f.dir, "package.json"));
      expect(Object.keys(pkg.devDependencies)).toEqual([name]);
      for (const path of ["tsconfig.json", "pyproject.toml"]) expect(existsSync(join(f.dir, path))).toBe(false);
      checked(f.cli(["check", "--level", String(level)]));
      if (level < 6) checked(f.local("golangci-lint", ["run", "./..."]));
      if (level === 7) {
        const dispatcher = JSON.parse(read(f.dir, "dispatch.config.json"));
        expect(dispatcher.worker.model).not.toBe(dispatcher.review.model);
        expect(dispatcher.worker.command).toContain(".claude/worker-settings.json");
        expect(JSON.parse(read(f.dir, ".claude/worker-settings.json")).permissions.deny).toEqual(expect.arrayContaining([
          "Bash(git push*)", "Bash(gh *)", "Edit(./tasks/**)", "Edit(./dispatch.config.json)", "Edit(./factory.config.json)",
        ]));
        expect(checked(f.cli(["dispatch", "status"]))).toContain("no runs recorded yet");
      }
      if (level >= 6) {
        const path = "bad/bad_test.go";
        put(f.dir, path, 'package bad\nimport "testing"\nfunc TestBad(t *testing.T) { t.Fatal("first commit failure") }\n');
        git(f.dir, "add", "-A");
        const commit = () => f.local("git", ["commit", "-qm", "first commit"]);
        const failure = commit();
        expect(failure.code).not.toBe(0);
        expect(failure.stderr + failure.stdout).toContain("first commit failure");
        rmSync(join(f.dir, path));
        git(f.dir, "add", "-A");
        checked(commit());
        const last = read(f.dir, ".harness/log.jsonl").trim().split("\n").at(-1)!;
        expect(JSON.parse(last)).toMatchObject({ ok: true, steps: ["lint", "typecheck", "test", "trace", "level"].map(name => ({ name, ok: true })) });
      }
    });
  }

  it("@req REQ-GO-002 checks Go bans in root and nested packages", () => {
    const f = goFixture();
    f.command(["init", "--preset", "go"]);
    const check = () => f.cli(["check", "--level", "3"]);
    put(f.dir, "example.go", 'package lib\nimport f "fmt"\nfunc Emit() { f.Println("hello") }\n');
    put(f.dir, "api/api.go", "package api\nfunc Get() any { return nil }\ntype API struct { Value interface{} }\n");
    const bad = check();
    expect(bad.code).toBe(1);
    for (const marker of ["example.go", "api/api.go", "fmt.Println", "any"]) expect(bad.stdout).toContain(marker);
    put(f.dir, "example.go", 'package main\nimport "fmt"\nfunc main() { fmt.Println("hello") }\n');
    put(f.dir, "api/api.go", 'package api\n// any interface{} fmt.Println()\nconst Label = "any interface{}"\nfunc private(v any) {}\n');
    put(f.dir, "node_modules/some/dependency.go", "package dep\nfunc Bad() any {return nil}\n");
    checked(check());
    put(f.dir, "factory.config.json", JSON.stringify({ preset: "go", sourceDirs: ["custom"] }));
    put(f.dir, "custom/api.go", "package custom\nfunc Example(v interface{}) {}\n");
    expect(check().stdout).toContain("custom/api.go");
  });

  it("@req REQ-GO-003 traces only leading comments on Go test functions", () => {
    const f = goFixture();
    f.command(["init", "--preset", "go", "--level", "4"]);
    const id = "REQ-SAMPLE-" + "001", cite = "// @req " + id;
    put(f.dir, "specs/sample/REQUIREMENTS.md", "## " + id + " Sample [stated]\n\n## Open questions (blocking)\nNone.\n");
    const path = "sample/sample_test.go", trace = () => f.cli(["trace", "--strict"]);
    const pre = 'package sample\nimport "testing"\n';
    put(f.dir, path, pre + cite + '\nfunc TestSample(t *testing.T) { t.Fatal("trace must not execute tests") }\n');
    checked(trace());
    const rootTest = "root_test.go";
    put(f.dir, rootTest, pre + cite + "\nfunc TestRoot(t *testing.T) {}\n");
    rmSync(join(f.dir, path));
    checked(trace());
    put(f.dir, "factory.config.json", JSON.stringify({ preset: "go", testPatterns: ["internal/**/*_test.go"] }));
    expect(trace()).toMatchObject({ code: 1, stdout: expect.stringContaining(id + " has no test") });
    put(f.dir, "factory.config.json", JSON.stringify({ preset: "go", testPatterns: [rootTest, "internal/**/*_test.go"] }));
    checked(trace());
    rmSync(join(f.dir, rootTest));
    put(f.dir, "factory.config.json", JSON.stringify({ preset: "go" }));
    put(f.dir, "sample/fake.go", pre + cite + "\nfunc TestFake(t *testing.T) {}\n");
    put(f.dir, path, pre + cite + '\nfunc helper() {}\n' + cite + '\n\nfunc TestSample(t *testing.T) { t.Log("' + cite + '") }\n');
    expect(trace()).toMatchObject({ code: 1, stdout: expect.stringContaining(id + " has no test") });
    const unknown = "REQ-SAMPLE-" + "002";
    put(f.dir, path, pre + cite + "\n// @req " + unknown + "\nfunc TestSample(t *testing.T) {}\n");
    expect(trace()).toMatchObject({ code: 1, stdout: expect.stringContaining("unknown " + unknown) });
  });

  it("@req REQ-GO-004 runs vet only in the edited Go package", () => {
    const f = goFixture();
    f.command(["init", "--preset", "go", "--level", "6"]);
    const hook = join(f.dir, "node_modules", name, "scripts/hooks/post-edit.mjs");
    expect(read(f.dir, ".claude/settings.json")).toContain("post-edit.mjs");
    const edit = (file_path: string) => spawnSync(process.execPath, [hook], { env: { ...f.env, CLAUDE_PROJECT_DIR: f.dir },
      cwd: f.dir, input: JSON.stringify({ tool_input: { file_path } }), encoding: "utf8" });
    put(f.dir, "other/error.go", "package other\nvar X = missing\n");
    const path = put(f.dir, "nested/file.go", "package nested\n");
    expect(edit(path)).toMatchObject({ status: 0, stderr: "", stdout: "" });
    put(f.dir, "nested/file_test.go", 'package nested\nimport "fmt"\nfunc example() {fmt.Printf("%d", "wrong")}\n');
    const bad = edit(join(f.dir, "nested/file_test.go"));
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/Printf|format/);
    expect(edit(join(f.dir, "nested/info.md"))).toMatchObject({ status: 0, stderr: "" });
  });

  it("@req REQ-GO-005 keeps edits and baselines on repeat init and promotion", () => {
    const f = goFixture();
    f.command(["init", "--preset", "go"]);
    const original = f.manifest();
    const bootstrap = Object.keys(original.files).find(p => p.endsWith("_test.go"))!;
    const local = read(f.dir, bootstrap) + "// local\n";
    put(f.dir, bootstrap, local);
    expect(f.command(["init"]).entries).toEqual([]);
    expect(f.manifest()).toEqual(original);
    entry(f.command(["init", "--level", "5"], 1, "incomplete"), bootstrap, "conflict");
    expect(read(f.dir, bootstrap)).toBe(local);
    expect(f.manifest().files[bootstrap]?.baseline).toEqual(original.files[bootstrap]?.baseline);
    const candidate = read(f.dir, bootstrap + ".factory-new");
    expect(candidate).toContain("REQ-BOOT-001");
    put(f.dir, bootstrap, candidate);
    f.command(["init"]);
    expect(f.manifest()).toMatchObject({ level: 5, preset: "go" });
    checked(f.cli(["check", "--level", "5"]));
  });

  it("@req REQ-GO-005 leaves module and lint settings project owned on repeated adoption", () => {
    const f = goFixture();
    const files = { "go.mod": "module example.org/local\n\ngo 1.27\n", ".golangci.yml": 'version: "2"\n' };
    for (const [p, bytes] of Object.entries(files)) put(f.dir, p, bytes);
    for (const args of [["--preset", "go", "--adopt"], ["--adopt"]]) {
      f.command(["init", ...args]);
      for (const [path, bytes] of Object.entries(files)) {
        expect(read(f.dir, path)).toBe(bytes);
        expect(f.manifest().files[path]).toBeUndefined();
      }
      checked(f.cli(["check", "--level", "3"]));
      if (args.includes("--preset")) {
        files["go.mod"] += "// Project edit between adoptions.\n";
        files[".golangci.yml"] += "# Project edit between adoptions.\n";
        for (const [path, bytes] of Object.entries(files)) put(f.dir, path, bytes);
      }
    }
  });

  it("@req REQ-GO-006 advances untouched files and keeps edited baselines on upgrade", () => {
    const f = goFixture();
    f.command(["init", "--preset", "go", "--level", "5"]);
    const managed = "internal/factorycheck/config_test.go";
    const installed = read(f.dir, managed);
    const candidate = installed + "\n// Release B\n";
    const baseline = f.manifest().files[managed]!.baseline;
    const local = installed + "\n// local\n";
    put(f.dir, managed, local);
    offer(A, B);
    const report = f.command(["upgrade"], 1, "incomplete");
    entry(report, managed, "pending");
    entry(report, untouched, "updated");
    expect(read(f.dir, managed)).toBe(local);
    expect(read(f.dir, managed + ".factory-new")).toBe(candidate);
    expect(f.manifest().files[managed]).toMatchObject({ baseline, pending: { version: B, hash: hash(candidate) } });
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: B, hash: hash(template(B, untouched)) });
    expect(f.manifest()).toMatchObject({ level: 5, preset: "go", factoryVersion: B });
  });
});
