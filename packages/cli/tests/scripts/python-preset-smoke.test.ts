import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT } from "./harness-helpers";
import { checked, fixture, read } from "./install-helpers";

// Factory CI can run this exact entry point after provisioning its Python toolchain:
// npm test -- tests/scripts/python-preset-smoke.test.ts
it("@req REQ-PY-002 runs the packed Level 7 consumer on the Python CI fixture", { timeout: 240_000 }, () => {
  const f = fixture();
  cpSync(join(ROOT, "tests/fixtures/py-min"), f.dir, { recursive: true });
  f.command(["init", "--preset", "python", "--level", "7"]);
  expect(checked(f.local("python3.12", ["--version"]))).toMatch(/Python 3\.12\./);
  const declared = Object.keys(f.manifest().files).filter(path => /\.(txt|toml|lock|md)$/.test(path));
  const pins = declared.map(path => read(f.dir, path)).join("\n").toLowerCase();
  for (const tool of ["ruff", "mypy", "pytest"]) {
    const version = checked(f.local("python3.12", ["-c", `from importlib.metadata import version; print(version("${tool}"))`]));
    expect(pins).toContain(tool + "==" + version);
  }
  checked(f.cli(["check", "--level", "7"]));
  checked(f.cli(["gate"]));
});
