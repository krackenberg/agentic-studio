import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

export const language = "C#";
export const scripts = { typecheck: "dotnet build -warnaserror", test: "dotnet test" };
export const ignores = ["bin/", "obj/", "TestResults/"];
export const gateSteps = [{ name: "format", command: ["dotnet", "format", "--verify-no-changes"] }];

export function scaffoldFiles(level, sourceFile) {
  const paths = ["App.slnx", "global.json", "src/App/App.csproj", "tests/App.Tests/App.Tests.csproj",
    "tests/App.Tests/ConfigTests.cs", "docs/index.md"];
  return new Map(paths.map(path => [path, sourceFile("templates/dotnet/level-3/" + path)
    .replace("{{trait}}", level >= 4 ? '    [Trait("req", "REQ-BOOT-001")]\n' : "")
    .replace("{{level}}", String(level))]));
}

// Use the parser bundled with the consumer SDK. A private temporary copy keeps
// compiler artifacts out of the consumer and supports a read-only installation.
let inspector;
function dotnet(args, input) {
  const result = spawnSync("dotnet", args, { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error("C# source inspection failed: " + (result.error?.message ?? result.stdout + result.stderr));
  return result.stdout;
}

function inspect(files) {
  if (!files.length) return [];
  if (!inspector) {
    const scratch = mkdtempSync(join(tmpdir(), "factory-csharp-"));
    process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));
    cpSync(new URL("./dotnet-inspect/", import.meta.url), scratch, { recursive: true });
    const out = join(scratch, "out");
    dotnet(["build", join(scratch, "Inspect.csproj"), "--output", out, "--nologo"]);
    inspector = join(out, "Inspect.dll");
  }
  return JSON.parse(dotnet([inspector], JSON.stringify(files)));
}

function inspectPaths(files) {
  return inspect(files.filter(path => path.endsWith(".cs")).map(path => ({ Path: path, Text: readFileSync(path, "utf8") })));
}

export function sourceViolationsForFiles(files) {
  return inspectPaths(files).flatMap(report => report.violations.map(label => [report.path, label]));
}

export function citations(files) {
  return inspectPaths(files).map(report => [report.path, report.citations.join("\n")]);
}

export function postEdit(root, file) {
  const path = relative(root, file);
  if (!file.endsWith(".cs") || path.split(/[\\/]/).some(part => ["..", "obj", "bin", "node_modules"].includes(part)) || isAbsolute(path)) return null;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const projects = readdirSync(dir, {withFileTypes: true}).filter(entry => entry.isFile() && entry.name.endsWith(".csproj"));
    if (projects.length === 1) return { command: ["dotnet", "build", join(dir, projects[0].name), "-warnaserror"] };
    if (dir === root || projects.length > 1) return null;
  }
}
