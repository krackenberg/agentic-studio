import { cpSync, existsSync, readdirSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, readReal } from "./harness-helpers";
import { A, checked, fixture, name, read, type Fixture } from "./install-helpers";

const tools = ["ruff", "mypy", "pytest"] as const;

// Exercise the documented venv and pip arguments in a disposable consumer. Treat
// prose and workflow text as data; never execute a Markdown or YAML line as shell.
function projectEnvironment(f: Fixture, instructions: string) {
  const environment = instructions.match(/-m venv\s+([.\w/-]+)/)?.[1];
  expect(environment, "documented project-local venv").toBeDefined();
  const prefix = resolve(f.dir, environment!);
  expect(prefix.startsWith(f.dir + "/"), prefix).toBe(true);
  const python = checked(f.local("python3.12", ["-c", "import sys; print(sys._base_executable)"]));
  checked(f.local(python, ["-m", "venv", prefix]));
  const cleanPath = f.env.PATH.split(delimiter).filter(dir => !tools.some(tool => existsSync(join(dir, tool))));
  f.env.PATH = [join(prefix, "bin"), ...cleanPath].join(delimiter);
  Object.assign(f.env, { VIRTUAL_ENV: prefix, PYTHONNOUSERSITE: "1", PIP_REQUIRE_VIRTUALENV: "1" });
  expect(checked(f.local("python", ["-c", "import sys; print(sys.prefix)"]))).toBe(prefix);
  const installLines = instructions.split("\n").filter(line => /\bpip\s+install\b/.test(line));
  const install = () => {
    expect(installLines.length, "documented pip installation commands").toBeGreaterThan(0);
    for (const line of installLines) {
      const requirements = line.match(/(?:-r\s+|--requirement[= ])([.\w/-]+)/)?.[1];
      const pins: string[] = line.match(/\b(?:ruff|mypy|pytest)==[\w.+-]+/gi) ?? [];
      if (requirements) {
        const file = relative(f.dir, resolve(f.dir, requirements));
        expect(file.startsWith("..")).toBe(false);
        pins.push("-r", file);
      }
      expect(pins.length, line).toBeGreaterThan(0);
      checked(f.local("python", ["-m", "pip", "install", ...pins]));
    }
  };
  install();
  return install;
}

function versions(f: Fixture, pins: string) {
  return tools.map(tool => {
    const version = checked(f.local("python", ["-c", `from importlib.metadata import version; print(version("${tool}"))`]));
    expect(pins.toLowerCase(), "exact release pin for " + tool).toContain(tool + "==" + version);
    return version;
  });
}

describe("reproducible Python consumer environment", { timeout: 300_000 }, () => {
  it("@req REQ-PY-002 wires the Python fixture into factory CI", () => {
    const workflow = readReal(".github/workflows/ci.yml");
    const jobs = workflow.split(/^  (?=[\w-]+:\s*$)/m);
    const python = jobs.find(job => /uses:\s*actions\/setup-python@/.test(job) && /matrix:/.test(job));
    expect(python, "factory CI matrix job provisioning Python").toBeDefined();
    expect(python).toMatch(/3\.12/);
    // This same packed-consumer smoke suite is executable locally and in the matrix.
    expect(python).toMatch(/run:\s*(?:npm test --|npx vitest run)\s+tests\/scripts\/python-preset-smoke\.test\.ts\b/);
  });

  it("@req REQ-PY-007 provisions the published quickstart and CI independently with identical pinned tools", () => {
    const local = fixture();
    checked(local.local("npm", ["pack", "--silent", name + "@" + A, "--pack-destination", local.tools]));
    const tar = readdirSync(local.tools).find(p => p.endsWith(".tgz"))!;
    const listing = checked(local.local("tar", ["-tzf", join(local.tools, tar)]));
    const doc = listing.split("\n").find(p => /^package\/readme\.md$/i.test(p));
    expect(doc, "packed README documenting Python bootstrap prerequisites").toBeDefined();
    const readme = checked(local.local("tar", ["-xOf", join(local.tools, tar), doc!]));
    expect(readme).toMatch(/Node(?:\.js)?\s*(?:>=|v)?22/i);
    expect(readme).toMatch(/(?:C?Python)\s*3\.12/i);
    const reinstall = projectEnvironment(local, readme);
    cpSync(join(ROOT, "tests/fixtures/py-min"), local.dir, { recursive: true });
    local.command(["init", "--preset", "python", "--level", "7"]);
    checked(local.cli(["check", "--level", "7"]));
    checked(local.cli(["gate"]));
    const declared = Object.keys(local.manifest().files).filter(path => /\.(txt|toml|lock|md)$/.test(path));
    const pins = [readme, ...declared.map(path => read(local.dir, path))].join("\n");
    const localVersions = versions(local, pins);

    const ci = fixture();
    const files = [...Object.keys(local.manifest().files), ".factory/manifest.json"];
    for (const path of files) cpSync(join(local.dir, path), join(ci.dir, path), { recursive: true });
    cpSync(join(ROOT, "tests/fixtures/py-min"), ci.dir, { recursive: true });
    const workflow = read(ci.dir, ".github/workflows/ci.yml");
    expect(workflow).toMatch(/actions\/setup-python@/);
    expect(workflow).toMatch(/3\.12/);
    projectEnvironment(ci, workflow.replace(/^(\s*-?\s*run:\s*)/gm, ""));
    checked(ci.local("npm", ["ci"]));
    expect(versions(ci, pins)).toEqual(localVersions);
    const gateCommand = workflow.match(/run:\s*(npm run(?: -s)? gate|(?:npx )?factory gate)\s*$/m)?.[1];
    expect(gateCommand, "generated CI gate command").toBeDefined();
    checked(ci.local("sh", ["-ec", gateCommand!]));

    checked(local.local("python", ["-m", "pip", "uninstall", "-y", "mypy"]));
    const missing = local.cli(["gate"]);
    expect(missing.code, missing.stdout + missing.stderr).toBe(1);
    expect(missing.stdout + missing.stderr).toMatch(/mypy/i);
    reinstall();
    checked(local.cli(["gate"]));
  });
});
