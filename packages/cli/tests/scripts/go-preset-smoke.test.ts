import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ROOT, put } from "./harness-helpers";
import { checked, name, read } from "./install-helpers";
import { goFixture } from "./go-fixture";

it("@req REQ-GO-007 gates the Go fixture with the published tool versions", { timeout: 600_000 }, () => {
  const f = goFixture();
  cpSync(join(ROOT, "tests/fixtures/go-min"), f.dir, { recursive: true });
  f.command(["init", "--preset", "go", "--level", "7"]);
  const workflow = read(f.dir, ".github/workflows/ci.yml");
  const readme = read(f.dir, join("node_modules", name, "README.md"));
  for (const text of [workflow, readme]) {
    expect(text).toContain("1.27.4");
    expect(text).toContain("2.15.0");
  }
  expect(readme).toContain("--preset go");
  expect(checked(f.local("go", ["version"]))).toContain("go1.27.4 ");
  expect(checked(f.local("golangci-lint", ["version"]))).toContain("version 2.15.0 ");
  checked(f.cli(["gate"]));
  for (const [body, marker] of [
    ['import "fmt"\nfunc Print() { fmt.Println("diagnostic") }', "fmt.Println"],
    ["func Accept(v any) {}", "exported Go API"],
    ["func Accept(v interface{}) {}", "exported Go API"],
  ]) {
    const planted = put(f.dir, "value/violation.go", "package value\n" + body + "\n");
    const rejected = f.cli(["gate"]);
    expect(rejected.code, rejected.stderr).toBe(1);
    expect(rejected.stderr).toContain(marker);
    rmSync(planted);
  }
  const unused = put(f.dir, "value/unused.go", "package value\nfunc unusedProbe() {}\n");
  const lintFailure = f.cli(["gate"]);
  expect(lintFailure.code).toBe(1);
  expect(lintFailure.stderr).toContain('step "lint" failed');
  expect(lintFailure.stderr).toContain("unusedProbe");
  rmSync(unused);
  put(f.dir, "value/value.go", "package value\nfunc Double(x int) int { return x }\n");
  const failure = f.cli(["gate"]);
  expect(failure.code).toBe(1);
  expect(failure.stdout + failure.stderr).toContain("expected twice the input");
});
