import { expect, it } from "vitest";
import { jvmFixture } from "./jvm-preset-helpers";
import { checked, name, read } from "./install-helpers";

it("@req REQ-JVM-007 reproduces the packed quickstart with the pinned wrapper on the Java and Kotlin CI fixture", { timeout: 360_000 }, () => {
  const f = jvmFixture(true);
  f.command(["init", "--preset", "jvm", "--level", "7"]);
  const readme = read(f.dir, "node_modules/" + name + "/README.md");
  expect(readme).toMatch(/--preset jvm/);
  expect(readme).toMatch(/JDK 21/i);
  const workflow = read(f.dir, ".github/workflows/ci.yml");
  expect(workflow).toContain("actions/setup-java");
  expect(workflow).toContain("npm run gate");
  const ownWorkflow = read(".", ".github/workflows/ci.yml");
  expect(ownWorkflow).toMatch(/jvm-preset-smoke|\$\{\{\s*matrix\.preset\s*\}\}-preset-smoke/);
  const versions = checked(f.local("./gradlew", ["--version"]));
  expect(versions).toContain("Gradle 8.14.3");
  expect(versions).toMatch(/JVM:\s+21/);
  const build = read(f.dir, "build.gradle.kts");
  for (const tool of ["2.1.20", "7.0.3", "5.11.4"]) expect(build).toContain(tool);
  checked(f.cli(["check", "--level", "7"]));
  checked(f.cli(["gate"]));
  for (const klass of ["CounterTest", "CounterFacadeTest"]) {
    expect(read(f.dir, "build/test-results/test/TEST-" + klass + ".xml")).toMatch(/tests="1".*failures="0"/);
  }
});
