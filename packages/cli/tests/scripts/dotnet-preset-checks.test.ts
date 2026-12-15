import { renameSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./harness-helpers";
import { checked } from "./install-helpers";
import { dotnetFixture } from "./dotnet-fixture";

it("@req REQ-NET-003 identifies C# source violations outside entry points and selected tests", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet"]);
  const path = "code/Program.cs";
  const cfg = (patterns: string[]) => put(f.dir, "factory.config.json", JSON.stringify({preset: "dotnet", sourceDirs: ["code"], testPatterns: patterns}));
  const check = () => f.cli(["check", "--level", "3"]);
  cfg([]);
  put(f.dir, path, 'System.Console.WriteLine("top level");');
  checked(check());
  const entryPoint = 'static void Main() { System.Console.WriteLine("entry"); }';
  const harmless = 'static string Text() { string dynamic = "dynamic Console.WriteLine()"; /* Console.WriteLine() */ return dynamic; }';
  put(f.dir, path, "class Program { " + entryPoint + harmless + " }");
  checked(check());
  put(f.dir, path, "using Terminal = System.Console; class Program { " + entryPoint + harmless
    + ' static dynamic Read() => 42; static void Other() { Terminal.WriteLine("helper"); } }');
  const bad = check();
  expect(bad.code).toBe(1);
  expect(bad.stdout).toContain(path + ": dynamic");
  expect(bad.stdout).toContain(path + ": Console.WriteLine");
  cfg([path]);
  checked(check());
});

it("@req REQ-NET-004 traces req traits and displayed Fact/Theory names only on selected tests", {timeout: 180_000}, () => {
  const f = dotnetFixture();
  f.command(["init", "--preset", "dotnet"]);
  const id = (n: number) => "REQ-DEMO-00" + n;
  put(f.dir, "specs/demo/REQUIREMENTS.md", [1, 2].map(n => "## " + id(n) + " Demo   [stated]").join("\n") + "\n## Open questions (blocking)\nNone.\n");
  const path = "tests/App.Tests/Nested/Trace.cs";
  const trait = '[Trait("req", "' + id(1) + '")]';
  const display = '[Theory(DisplayName = "@req ' + id(2) + '")]';
  const source = 'using Xunit; public class Trace { ' + trait + ' [Fact] public void A() => throw new Exception(); '
    + display + ' [InlineData(1)] public void B(int i) {} }';
  const trace = () => f.cli(["trace", "--strict"]);
  put(f.dir, path, source);
  checked(trace());
  for (const [remove, expected] of [[trait, id(1)], [display, id(2)]]) {
    put(f.dir, path, source.replace(remove!, "") + '\n// @req ' + expected + '\nclass Helper { ' + trait
      + ' public void Help() {} [Fact, Trait("owner", "' + id(1) + '")] public void Other() {} }');
    put(f.dir, "ignored/Unselected.cs", source);
    const missing = trace();
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain(expected);
  }
  put(f.dir, path, source.replace(id(2), id(3)));
  const unknown = trace();
  expect(unknown.code).toBe(1);
  expect(unknown.stdout).toContain(id(2));
  expect(unknown.stdout).toContain(id(3));
  put(f.dir, path, source);
  put(f.dir, "factory.config.json", JSON.stringify({preset: "dotnet", testPatterns: ["custom/**/*.cs"]}));
  expect(trace().code).toBe(1);
  put(f.dir, "custom/placeholder", "");
  renameSync(join(f.dir, path), join(f.dir, "custom/Trace.cs"));
  checked(trace());
});
