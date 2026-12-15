import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT, put, readReal } from "./harness-helpers";
import { checked, git, read, template, A } from "./install-helpers";
import { dotnetFixture } from "./dotnet-fixture";

it("@req REQ-NET-007 provisions the SDK and xUnit versions from the published quickstart and workflow", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet", "--level", "7"]);
  const readme = template(A, "README.md");
  expect(readme).toMatch(/Node(?:\.js)?\s*(?:>=|v)?22/i);
  expect(readme).toContain("10.0.404");
  const sdk = JSON.parse(read(f.dir, "global.json")).sdk.version;
  expect(checked(f.local("dotnet", ["--version"]))).toBe(sdk);
  const consumerCI = read(f.dir, ".github/workflows/ci.yml");
  expect(consumerCI).toMatch(/actions\/setup-dotnet@/);
  expect(consumerCI).toMatch(/global-json-file:\s*global\.json|dotnet-version:\s*'?(?:10\.0\.404)/);
  expect(consumerCI).toMatch(/run:\s*npm run gate/);
  expect(readReal(".github/workflows/ci.yml")).toContain("tests/scripts/dotnet-preset-smoke.test.ts");
  checked(f.local("dotnet", ["restore"]));
  const listing = checked(f.local("dotnet", ["list", "tests/App.Tests/App.Tests.csproj", "package", "--no-restore"]));
  for (const [pkg, version] of [["Microsoft.NET.Test.Sdk","17.14.1"], ["xunit","2.9.3"], ["xunit.runner.visualstudio","3.1.4"]]) {
    const row = listing.split("\n").find(line => line.trim().split(/\s+/)[1] === pkg);
    expect(row?.trim().split(/\s+/).at(-1)).toBe(version);
  }
  expect(checked(f.local("dotnet", ["test", "--no-restore"]))).toMatch(/Passed:\s*[1-9]/);
});

it("@req REQ-NET-002 @req REQ-NET-003 runs the Level 7 fixture and rejects isolated compiler, format, test and source-rule failures", {timeout: 480_000}, () => {
  const f = dotnetFixture();
  cpSync(join(ROOT, "tests/fixtures/dotnet-min"), f.dir, {recursive: true});
  f.command(["init", "--preset", "dotnet", "--level", "7"]);
  git(f.dir, "add", "-A");
  checked(f.local("git", ["commit", "-qm", "Baseline"]));
  const head = git(f.dir, "rev-parse", "HEAD");
  for (const [path, text, diagnostic, repairedCheck] of [
    ["src/App/Change.cs", "#warning Unexpected warning\n", "CS1030", ["build", "-warnaserror", "--no-restore"]],
    ["src/App/Change.cs", "internal    record Change(int X);\n", "format", ["format", "--verify-no-changes", "--no-restore"]],
    ["tests/App.Tests/Change.cs", "using Xunit;\n\npublic class Change\n{\n    [Fact]\n    public void Fails() => Assert.Equal(42, App.Answer.Value + 1);\n}\n", "Fails", ["test", "--no-restore"]],
    ["src/App/Change.cs", "internal record Change(dynamic X);\n", "dynamic", null],
    ["src/App/Change.cs", 'internal class Change\n{\n    public static void Log() => System.Console.WriteLine("debug");\n}\n', "Console.WriteLine", null],
  ] as const) {
    put(f.dir, path, text);
    const commitMutation = path.startsWith("tests");
    if (commitMutation) git(f.dir, "add", path);
    const failed = commitMutation ? f.local("git", ["commit", "-m", "Reject failure"]) : f.cli(["gate"]);
    expect(failed.code, failed.stdout + failed.stderr).toBe(1);
    expect((failed.stdout + failed.stderr).toLowerCase()).toContain(diagnostic.toLowerCase());
    if (commitMutation) {
      expect(git(f.dir, "rev-parse", "HEAD")).toBe(head);
      git(f.dir, "restore", "--staged", path);
    }
    rmSync(join(f.dir, path));
    if (repairedCheck) checked(f.local("dotnet", [...repairedCheck]));
  }
  checked(f.cli(["gate"]));
});
