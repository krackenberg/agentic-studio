import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { A, B, checked, entry, git, hash, offer, read, template, untouched } from "./install-helpers";
import { dotnetFixture } from "./dotnet-fixture";

it.each([3, 4, 5, 6, 7])("@req REQ-NET-001 initializes a packed C# Level %i", { timeout: 180_000 }, level => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet", ...(level === 3 ? [] : ["--level", String(level)])]);
  expect(f.manifest()).toMatchObject({ level, preset: "dotnet", factoryVersion: A });
  expect(JSON.parse(read(f.dir, "factory.config.json")).preset).toBe("dotnet");
  expect(JSON.parse(read(f.dir, ".factory/factory-config.schema.json")).properties.preset.enum).toContain("dotnet");
  checked(f.cli(["check", "--level", String(level)]));
  if (level >= 4) checked(f.cli(["trace", "--strict"]));
  if (level >= 6) {
    git(f.dir, "add", "-A");
    const logs = () => read(f.dir, ".harness/log.jsonl").trim().split("\n");
    const before = existsSync(join(f.dir, ".harness/log.jsonl")) ? logs().length : 0;
    checked(f.local("git", ["commit", "-qm", "First commit"]));
    expect(logs()).toHaveLength(before + 1);
    expect(JSON.parse(logs().at(-1)!)).toMatchObject({ok: true});
  }
  if (level === 7) {
    const config = JSON.parse(read(f.dir, "dispatch.config.json"));
    expect(config.worker.model).not.toBe(config.review.model);
    expect(config.worker.command).toContain(".claude/worker-settings.json");
    expect(JSON.parse(read(f.dir, ".claude/worker-settings.json")).permissions.deny).toEqual(expect.arrayContaining([
      "Bash(git push*)", "Bash(gh *)", "Edit(./tasks/**)", "Edit(./factory.config.json)",
    ]));
    expect(checked(f.cli(["dispatch", "status"]))).toContain("no runs recorded yet");
  }
});

it("@req REQ-NET-001 rejects an unsupported level before writing", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  entry(f.command(["init", "--preset", "dotnet", "--level", "8"], 2, "error"), "--level", "error");
  expect(readdirSync(f.dir)).toEqual([".git"]);
});

it("@req REQ-NET-005 checks the project containing the edited C# file", { timeout: 120_000 }, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet", "--level", "6"]);
  const groups: {matcher: string; hooks: {command: string}[]}[] = JSON.parse(read(f.dir, ".claude/settings.json")).hooks.PostToolUse;
  const command = groups.find(group => new RegExp(group.matcher).test("Edit"))!.hooks[0]!.command;
  const edit = (path: string) => spawnSync("sh", ["-ec", command], { encoding: "utf8", cwd: f.dir,
    env: {...f.env, CLAUDE_PROJECT_DIR: f.dir}, input: JSON.stringify({tool_input: {file_path: join(f.dir, path)}}) });
  const path = "src/App/Edited File.cs";
  put(f.dir, "other/Broken.csproj", read(f.dir, "src/App/App.csproj"));
  put(f.dir, "other/Broken.cs", "compile error!");
  put(f.dir, path, "internal record Edit(int N);");
  expect(edit(path).status).toBe(0);
  put(f.dir, path, "compile error!");
  const bad = edit(path);
  expect(bad.status, bad.stderr).toBe(2);
  expect(bad.stderr).toContain("Edited File.cs");
  put(f.dir, path, "internal record Edit(int N);");
  expect(edit(path).status).toBe(0);
  put(f.dir, "unowned.cs", "compile error!");
  expect(edit("unowned.cs").status).toBe(0);
  expect(edit("docs/index.md").status).toBe(0);
});

it("@req REQ-NET-006 repeats init, promotes, and retains local file baselines", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet"]);
  const path = "src/App/App.csproj";
  const local = read(f.dir, path) + "\n<!-- Local -->\n";
  const before = f.manifest().files[path];
  put(f.dir, path, local);
  expect(f.command(["init"]).entries).toEqual([]);
  f.init(5);
  expect(f.manifest()).toMatchObject({ preset: "dotnet", level: 5 });
  expect(f.manifest().files[path]).toEqual(before);
  expect(read(f.dir, path)).toBe(local);
  checked(f.cli(["check", "--level", "5"]));
});

it("@req REQ-NET-006 preserves SDK settings across repeated adoption", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  for (const spaces of [2, 4]) {
    const local = JSON.stringify({ sdk: {version: "10.0.404", rollForward: "disable"} }, null, spaces);
    put(f.dir, "global.json", local);
    const report = f.command(["init", "--adopt", ...(spaces === 2 ? ["--preset", "dotnet"] : [])]);
    entry(report, "global.json", "skipped");
    expect(read(f.dir, "global.json")).toBe(local);
    expect(f.manifest().files["global.json"]).toBeUndefined();
  }
});

it("@req REQ-NET-006 upgrades edited and pristine files and accepts the release candidate", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet", "--level", "5"]);
  const managed = "tests/App.Tests/ConfigTests.cs";
  const before = f.manifest().files[managed]!.baseline;
  const original = read(f.dir, managed);
  const candidate = original + "\n// Release B\n";
  const local = original + "\n// Local customization\n";
  put(f.dir, managed, local);
  offer(A, B);
  const report = f.command(["upgrade"], 1, "incomplete");
  entry(report, managed, "pending");
  entry(report, untouched, "updated");
  expect(read(f.dir, untouched)).toBe(template(B, untouched));
  expect(f.manifest().files[untouched]?.baseline).toEqual({version: B, hash: hash(template(B, untouched))});
  expect(read(f.dir, managed)).toBe(local);
  expect(f.manifest().files[managed]?.baseline).toEqual(before);
  expect(read(f.dir, managed + ".factory-new")).toBe(candidate);
  put(f.dir, managed, candidate);
  entry(f.command(["upgrade"]), managed, "updated");
  expect(f.manifest().files[managed]).toEqual({baseline: {version: B, hash: hash(candidate)}});
  expect(f.command(["upgrade"]).entries).toEqual([]);
});
