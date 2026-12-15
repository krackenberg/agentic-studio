import { cpSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, put, run } from "./harness-helpers";
import { A, checked, fixture, name, read, type Fixture } from "./install-helpers";

const specId = (n: number) => "REQ-SAMPLE-" + String(n).padStart(3, "0");
const citation = (n: number) => "@req " + specId(n);

function config(f: Fixture, overrides: Record<string, unknown> = {}) {
  put(f.dir, "factory.config.json", JSON.stringify({ preset: "python", ...overrides }));
}

function fails(r: ReturnType<Fixture["cli"]>, ...messages: (string | RegExp)[]) {
  const output = r.stdout + r.stderr;
  expect(r.code, output).toBe(1);
  for (const message of messages) expect(output).toMatch(message);
}

// These consumers exercise the installed CLI independently of the new init option.
function installed() {
  const f = fixture();
  checked(f.local("npm", ["install", "--no-save", name + "@" + A]));
  config(f);
  return f;
}

describe("Python checks through the packed factory", { timeout: 180_000 }, () => {
  it("@req REQ-PY-003 checks each source ban, test exclusion and source root", () => {
    const f = fixture();
    f.init(3);
    config(f);
    cpSync(join(ROOT, "tests/fixtures/py-min"), f.dir, { recursive: true });
    const check = () => f.cli(["check", "--level", "3"]);
    const path = "src/change.py";
    const clean = "try:\n    value = int('3')\nexcept ValueError:\n    value = 0\n";
    put(f.dir, path, clean);
    // The baseline must pass before a mutation can demonstrate a violation.
    const pkg = JSON.parse(read(f.dir, "package.json"));
    pkg.scripts.typecheck = "mypy --strict src";
    pkg.scripts.test = "python3.12 -m pytest -q";
    put(f.dir, "package.json", JSON.stringify(pkg));
    checked(check());
    for (const [code, label] of [
      ["print(42)\n", /print/i],
      ["import typing\nvalue: typing.Any = 42\n", /Any/],
      ["try:\n    pass\nexcept:\n    pass\n", /except/],
    ] as const) {
      put(f.dir, path, code);
      fails(check(), path, label);
      put(f.dir, path, clean);
      checked(check());
    }
    put(f.dir, path, "print(42)\n");
    config(f, { testPatterns: [path] });
    checked(check());
    config(f, { testPatterns: [] });
    fails(check(), path, /print/i);
    config(f, { sourceDirs: ["app"] });
    put(f.dir, "app/change.py", "print(42)\n");
    fails(check(), "app/change.py", /print/i);
  });

  it("@req REQ-PY-004 traces only collected docstrings and case IDs in matching Python tests", () => {
    const f = installed();
    put(f.dir, "specs/demo/REQUIREMENTS.md", [1, 2].map(n => "## " + specId(n) + " Example   [stated]").join("\n")
      + "\n## Open questions (blocking)\nNone.\n");
    const top = "tests/test_doc.py", nested = "tests/nested/test_case.py";
    const doc = 'def test_ok() -> None:\n    """' + citation(1) + '"""\n    raise AssertionError("trace executed a test")\n';
    const param = 'import pytest\n@pytest.mark.parametrize("n", [1], ids=["' + citation(2) + '"])\ndef test_case(n: int) -> None:\n    assert n == 1\n';
    put(f.dir, top, doc);
    put(f.dir, nested, param);
    const trace = () => f.cli(["trace", "--strict"]);
    const collected = checked(f.local("python3.12", ["-m", "pytest", "--collect-only", "-q"]));
    expect(collected).toContain("test_ok");
    expect(collected).toContain("test_case[" + citation(2) + "]");
    checked(trace());
    put(f.dir, "tests/helper.py", '"""' + citation(1) + '"""\n');
    put(f.dir, "other/test_unselected.py", doc);
    put(f.dir, top, '"""' + citation(1) + '"""\n' + doc.replace(citation(1), "uncited"));
    fails(trace(), specId(1));
    put(f.dir, top, doc);
    put(f.dir, nested, param.replace(citation(2), citation(3)));
    fails(trace(), specId(2), specId(3));
    put(f.dir, nested, param);
    rmSync(join(f.dir, "other/test_unselected.py"));
    config(f, { testPatterns: ["other/**/test_*.py"] });
    fails(trace(), specId(1), specId(2));
    renameSync(join(f.dir, top), join(f.dir, "other/test_doc.py"));
    renameSync(join(f.dir, nested), join(f.dir, "other/test_case.py"));
    checked(trace());
    put(f.dir, "other/test_broken.py", 'raise RuntimeError("broken during collection")\n');
    fails(trace(), /pytest collection failed/, "broken during collection");
  });

  it("@req REQ-PY-005 feeds back an edited Python file's mypy error via the installed hook", () => {
    const f = installed();
    const good = "answer: int = 42\n", bad = 'answer: int = "wrong"\n';
    const target = put(f.dir, "src/edited file.py", good);
    put(f.dir, "src/unrelated.py", bad);
    put(f.dir, "gate.steps.json", JSON.stringify([{ name: "typecheck", command: ["mypy", "--strict", "src"] }]));
    const hook = (input: string) => run(f.dir, join(f.dir, "node_modules", name, "scripts/hooks/post-edit.mjs"),
      { input, env: { CLAUDE_PROJECT_DIR: f.dir } });
    const edit = (file_path: string) => hook(JSON.stringify({ tool_input: { file_path } }));
    expect(edit(target).code).toBe(0);
    put(f.dir, "src/edited file.py", bad);
    const control = f.local("mypy", ["--strict", target]);
    fails(control, /incompatible|assignment/i);
    const failure = edit(target);
    expect(failure.code, failure.stderr).toBe(2);
    expect(failure.stderr).toContain("edited file.py");
    expect(failure.stderr).toMatch(/incompatible|assignment/i);
    put(f.dir, "src/edited file.py", good);
    expect(edit(target).code).toBe(0);
    expect(edit(put(f.dir, "notes.md", "Notes")).code).toBe(0);
    expect(hook("{").code).toBe(0);
  });
});
