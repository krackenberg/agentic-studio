import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { put, run } from "./harness-helpers";
import { checked, name, read } from "./install-helpers";
import { jvmFixture } from "./jvm-preset-helpers";

describe("JVM checks", { timeout: 600_000 }, () => {
  it("@req REQ-JVM-003 rejects each source ban through the installed check and gate", () => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm", "--level", "7"]);
    const path = "src/main/java/Api.java";
    const config = (options: Record<string, unknown>) => put(f.dir, "factory.config.json", JSON.stringify({ preset: "jvm", ...options }));
    const check = () => f.cli(["check", "--level", "3"]);
    for (const [body, label] of [
      ["void debug() { System.out.println(42); }", "System.out.println"],
      ["void debug(Exception e) { e.printStackTrace(); }", "printStackTrace"],
      ["public Object value() { return null; }", "Object"],
      ["public void take(Object value) {}", "Object"],
    ] as const) {
      put(f.dir, path, "class Api { " + body + " }\n");
      for (const result of [check(), f.cli(["gate"])]) {
        expect(result.code).toBe(1);
        expect(result.stdout + result.stderr).toContain(path);
        expect(result.stdout + result.stderr).toContain(label);
      }
    }
    const kt = "src/main/kotlin/KotlinApi.kt";
    put(f.dir, kt, "fun leak(value: java.lang.Object): String = value.toString()\n");
    expect(check().stdout).toContain(kt + ": Object");
    put(f.dir, kt, "private fun keep(value: java.lang.Object): String = value.toString()\n");
    config({ testPatterns: [path] });
    checked(check());
    config({ sourceDirs: ["app"] });
    put(f.dir, "app/Api.java", "class Api { public Object get() { return null; } }\n");
    expect(check().stdout).toContain("app/Api.java");
    config({});
    put(f.dir, path, "class Api { public String get() { return null; } }\n");
    checked(check());
  });

  it("@req REQ-JVM-003 distinguishes public Java and Kotlin APIs from private and local declarations", () => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm", "--level", "6"]);
    const java = "src/main/java/", kt = "src/main/kotlin/";
    const examples = new Map([
      [java + "Fields.java", "class Fields { public Object value; }"],
      [java + "Contract.java", "interface Contract { Object get(); }"],
      [kt + "Property.kt", "val exposed: Any? = null"],
      [kt + "Getter.kt", "val getter get(): Any = 42"],
      [kt + "Arguments.kt", "class Arguments(val exposed: Any?)"],
      [kt + "Return.kt", "fun expose(): kotlin.Any = 42"],
      [kt + "Parameter.kt", "fun consume(value: Any?) = value.toString()"],
    ]);
    for (const [file, contents] of examples) put(f.dir, file, contents + "\n");
    const check = () => f.cli(["check", "--level", "3"]);
    for (const result of [check(), f.cli(["gate"])]) {
      expect(result.code, result.stdout + result.stderr).toBe(1);
      for (const file of examples.keys()) expect(result.stdout + result.stderr).toContain(file + ": Object");
    }
    for (const file of examples.keys()) rmSync(join(f.dir, file));
    put(f.dir, java + "Safe.java", "class Safe { private Object hidden; private class Hidden { public Object value; } public String label() { Object local = 1; return local.toString(); } }\n");
    put(f.dir, kt + "SafeValues.kt", [
      "class SafeValues(input: Any?, private val hidden: Any?) {",
      "    val label: String = input.toString()",
      "    private val getter get(): Any = 42",
      "    fun size(): Int { val local: Any? = hidden; return local.toString().length }",
      "}",
    ].join("\n") + "\n");
    checked(check());
  });

  it("@req REQ-JVM-004 traces JUnit DisplayName and adjacent test comments only in configured files", () => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm"]);
    const id = (i: number) => "REQ-DEMO-" + String(i).padStart(3, "0");
    const marker = (n: number) => "@req " + id(n);
    put(f.dir, "specs/demo/REQUIREMENTS.md", [1, 2].map(i => "## " + id(i) + " Example   [stated]").join("\n") + "\n## Open questions (blocking)\nNone.\n");
    const java = 'import org.junit.jupiter.api.*;\nclass ApiTest {\n @Test\n @DisplayName("' + marker(1) + '")\n void checks() {}\n}\n';
    const kotlin = "import org.junit.jupiter.api.Test\nclass ValueTest {\n // " + marker(2) + "\n @Test\n fun checks() {}\n}\n";
    const a = "src/test/java/ApiTest.java", b = "src/test/kotlin/nested/ValueTest.kt";
    put(f.dir, a, java); put(f.dir, b, kotlin);
    const trace = () => f.cli(["trace", "--strict"]);
    checked(trace());
    put(f.dir, a, java.replace(marker(1), "checks").replace("\n}", '\n @DisplayName("' + marker(1) + '")\n void helper() {}\n}'));
    put(f.dir, "src/test/java/Unused.java", java);
    expect(trace().stdout).toContain(id(1) + " has no test");
    put(f.dir, a, java);
    const unrelated = "// " + marker(2) + "\n\n";
    put(f.dir, b, kotlin.replace(" // " + marker(2) + "\n", unrelated)
      .replace("class ValueTest {", 'val example = """@Test @DisplayName("' + marker(2) + '") fun f() {}"""\nclass ValueTest {'));
    expect(trace().stdout).toContain(id(2) + " has no test");
    put(f.dir, b, kotlin.replace(marker(2), marker(3)));
    const missing = trace();
    expect(missing.code).toBe(1);
    expect(missing.stdout).toContain(id(2));
    expect(missing.stdout).toContain("unknown " + id(3));
    put(f.dir, b, kotlin);
    put(f.dir, "factory.config.json", JSON.stringify({ preset: "jvm", testPatterns: ["custom/**/*Test.java", "custom/**/*Test.kt"] }));
    expect(trace().code).toBe(1);
    put(f.dir, "custom/ApiTest.java", java);
    put(f.dir, "custom/ValueTest.kt", kotlin);
    checked(trace());
  });

  it("@req REQ-JVM-005 checks Java and Kotlin edits through the installed post-edit hook", () => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm", "--level", "6"]);
    const hook = (input: string) => run(f.dir, join(f.dir, "node_modules", name, "scripts/hooks/post-edit.mjs"), {
      input, env: { ...f.env, CLAUDE_PROJECT_DIR: f.dir },
    });
    const edit = (path: string) => hook(JSON.stringify({ tool_input: { file_path: join(f.dir, path) } }));
    for (const [path, bad, good] of [
      ["src/main/java/Edited.java", "class Edited { int n = false; }", "class Edited { int n = 1; }"],
      ["src/test/kotlin/EditedTest.kt", "val number: Int = false", "val number: Int = 1"],
    ] as const) {
      put(f.dir, path, bad + "\n");
      const result = edit(path);
      expect(result.code, result.stderr).toBe(2);
      expect(result.stderr).toContain(path.split("/").at(-1)!);
      put(f.dir, path, good + "\n");
      expect(edit(path).code).toBe(0);
    }
    expect(edit("notes.md").code).toBe(0);
    expect(hook("{").code).toBe(0);
  });

  it("@req REQ-JVM-002 rejects compiler, Spotless and JUnit failures and blocks the commit", () => {
    const f = jvmFixture(true);
    f.command(["init", "--preset", "jvm", "--level", "7"]);
    checked(f.local("git", ["add", "-A"]));
    checked(f.local("git", ["commit", "-qm", "baseline"]));
    const head = checked(f.local("git", ["rev-parse", "HEAD"]));
    for (const [path, code, task] of [
      ["src/main/java/Bad.java", "class Bad { int n = false; }\n", /compileJava/],
      ["src/main/kotlin/Bad.kt", "val bad: Int = false\n", /compileKotlin/],
      ["src/main/java/Bad.java", "class Bad {}   \n", /spotless/i],
      ["src/test/java/CounterTest.java", read(f.dir, "src/test/java/CounterTest.java").replace("assertEquals(2", "assertEquals(9"), /:test/],
    ] as const) {
      put(f.dir, path, code);
      const result = f.cli(["gate"]);
      expect(result.code, result.stderr + result.stdout).toBe(1);
      expect(result.stderr + result.stdout).toMatch(task);
      if (path.endsWith("CounterTest.java")) {
        checked(f.local("git", ["add", path]));
        expect(f.local("git", ["commit", "-qm", "bad assertion"]).code).not.toBe(0);
        expect(checked(f.local("git", ["rev-parse", "HEAD"]))).toBe(head);
        checked(f.local("git", ["restore", "--source=HEAD", "--staged", "--worktree", path]));
      } else rmSync(join(f.dir, path));
    }
    checked(f.cli(["gate"]));
  });
});
