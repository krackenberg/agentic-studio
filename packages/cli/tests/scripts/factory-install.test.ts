import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT, cleanEnv, git, put, readReal, scratch } from "./harness-helpers";

const CHECK = resolve("scripts/check-level.mjs");
const SCOPE = resolve("scripts/review-scope.mjs");
const BIN = resolve("bin/factory.mjs");
const EXAMPLE = "examples/invoice-service";
const L5_REVIEWERS = "each reviewer is defined, read-only, and pins its own model";
const L7_LOCKS = "worker permission profile denies publishing and the main settings lock the dispatcher";
// Split so this repository's own traceability check does not read a scratch project's citation as one of ours.
const DEMO_CITE = ["@req", "REQ-DEMO-001"].join(" ");
const DEMO_TEST = `it("${DEMO_CITE} works", () => {});\n`;
const INSTALLED_LOCKS = ["Edit(./factory.config.json)", "Edit(./dispatch.config.json)", "Edit(./.claude/worker-settings.json)", "Edit(./node_modules/**)"];

function node(dir: string, script: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  return { code: r.status, stdout: String(r.stdout), stderr: String(r.stderr) };
}

/** Results of one level of check-level, by check name, with the first detail line of a failure. */
function level(dir: string, n: number): Map<string, { passed: boolean; detail: string }> {
  const lines = node(dir, CHECK, String(n)).stdout.split("\n");
  const out = new Map<string, { passed: boolean; detail: string }>();
  lines.forEach((line, i) => {
    const m = line.match(/^(PASS|FAIL)\s+L(\d)\s+(.+)$/);
    if (m?.[1] && m[3] && Number(m[2]) === n) out.set(m[3].trim(), { passed: m[1] === "PASS", detail: (lines[i + 1] ?? "").trim() });
  });
  return out;
}

const agent = (dir: string, name: string) =>
  put(dir, `.claude/agents/${name}.md`, `---\nname: ${name}\ndescription: reviews\nmodel: sonnet\ntools: Read, Grep\n---\nSee docs/review-contract.md.\n`);

// Every case spawns check-level or git in a scratch directory; under a loaded gate that takes seconds.
const SLOW = { timeout: 60_000 };

describe("reviewers come from the config", SLOW, () => {
  const CORE = ["review-security", "review-test-quality", "review-complexity", "review-requirements"];

  it("@req REQ-CFG-004 a disabled core reviewer is never selected and level 5 does not require its file", () => {
    const dir = scratch();
    put(dir, "factory.config.json", JSON.stringify({ disableReviewers: ["review-complexity"] }));
    for (const name of CORE.filter((n) => n !== "review-complexity")) agent(dir, name);
    expect(level(dir, 5).get(L5_REVIEWERS)?.passed).toBe(true);

    git(dir, "init", "-q", "-b", "main");
    put(dir, "src/a.ts", "export const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    put(dir, "src/a.ts", "export const a = 2;\n");
    expect(node(dir, SCOPE, "--base", "main").code).toBe(0);
    const scope = JSON.parse(readFileSync(join(dir, ".review/scope.json"), "utf8")) as { reviewers: { name: string }[] };
    expect(scope.reviewers.map((r) => r.name)).toEqual(["review-security", "review-test-quality", "review-requirements"]);
  });

  it("@req REQ-CFG-004 a configured reviewer with no agent file fails level 5", () => {
    const dir = scratch();
    put(dir, "factory.config.json", JSON.stringify({ reviewers: [{ name: "review-data", reason: "r", paths: ["src/**"] }] }));
    for (const name of CORE) agent(dir, name);
    expect(level(dir, 5).get(L5_REVIEWERS)).toEqual({ passed: false, detail: "missing: .claude/agents/review-data.md" });
    agent(dir, "review-data");
    expect(level(dir, 5).get(L5_REVIEWERS)?.passed).toBe(true);
  });

  it("@req REQ-CFG-004 a configured reviewer that can write fails level 5", () => {
    const dir = scratch();
    put(dir, "factory.config.json", JSON.stringify({ reviewers: [{ name: "review-data", reason: "r", paths: ["src/**"] }] }));
    for (const name of CORE) agent(dir, name);
    put(dir, ".claude/agents/review-data.md", "---\nname: review-data\ndescription: d\nmodel: sonnet\ntools: Read, Edit\n---\ndocs/review-contract.md\n");
    expect(level(dir, 5).get(L5_REVIEWERS)?.detail).toContain("read-only");
  });
});

describe("a project in a subdirectory of its repository", SLOW, () => {
  function repo() {
    const dir = scratch();
    git(dir, "init", "-q", "-b", "main");
    put(dir, "app/factory.config.json", JSON.stringify({ reviewers: [{ name: "review-services", reason: "r", paths: ["src/services/**"] }] }));
    put(dir, "app/src/services/a.ts", "export const a = 1;\n");
    put(dir, "other/src/services/b.ts", "export const b = 1;\n");
    put(dir, "package.json", "{}\n");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    return dir;
  }
  const scopeOf = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "app/.review/scope.json"), "utf8")) as { files: string[]; reviewers: { name: string; files: string[] }[] };

  it("@req REQ-CFG-005 gets the project's reviewers for a change inside it, with paths relative to the project", () => {
    const dir = repo();
    put(dir, "app/src/services/a.ts", "export const a = 2;\n");
    put(dir, "app/src/services/new.ts", "export const n = 1;\n");
    expect(node(join(dir, "app"), SCOPE, "--base", "main").code).toBe(0);
    const scope = scopeOf(dir);
    expect(scope.files).toEqual(["src/services/a.ts", "src/services/new.ts"]);
    expect(scope.reviewers.find((r) => r.name === "review-services")?.files).toEqual(["src/services/a.ts", "src/services/new.ts"]);
    expect(readFileSync(join(dir, "app/.review/diff.patch"), "utf8")).toContain("+++ b/src/services/a.ts");
  });

  it("@req REQ-CFG-005 ignores changes outside the project", () => {
    const dir = repo();
    put(dir, "other/src/services/b.ts", "export const b = 2;\n");
    put(dir, "other/src/services/c.ts", "export const c = 1;\n");
    put(dir, "package.json", '{ "name": "x" }\n');
    expect(node(join(dir, "app"), SCOPE, "--base", "main").code).toBe(0);
    expect(scopeOf(dir)).toMatchObject({ files: [], reviewers: [] });
    expect(readFileSync(join(dir, "app/.review/diff.patch"), "utf8")).toBe("");
  });
});

describe("level checks in installed mode", SLOW, () => {
  /** A project with no scripts/ of its own: the factory's scripts run from this repository, as from node_modules. */
  function installed(deny = INSTALLED_LOCKS): string {
    const dir = scratch();
    put(dir, ".claude/worker-settings.json", JSON.stringify({ permissions: { deny: ["Bash(git push*)", "Bash(gh *)"] } }));
    put(dir, ".claude/settings.json", JSON.stringify({ permissions: { deny } }));
    put(dir, "dispatch.config.json", JSON.stringify({ worktreeRoot: "../w", worker: { model: "a", command: ["w"] }, review: { model: "b", command: ["r"] } }));
    put(dir, "specs/demo/REQUIREMENTS.md", "## REQ-DEMO-001 first   [confirmed]\n\n## Open questions (blocking)\nNone.\n");
    put(dir, "tests/a.test.ts", DEMO_TEST);
    put(dir, "tasks/t1.md", '---\nid: t1\nrequirements: ["REQ-DEMO-001"]\nallowedPaths: ["src/**"]\n---\nDo it.\n');
    return dir;
  }

  it("@req REQ-CFG-006 passes the lock check with the installed-mode deny rules and no scripts/ directory", () => {
    const dir = installed();
    const l7 = level(dir, 7);
    expect(l7.get(L7_LOCKS)?.passed).toBe(true);
    expect(l7.get("dispatcher, modules and config exist and the models differ")?.passed).toBe(true);
    expect(l7.get("every file in tasks/ passes the dispatcher's own validation")?.passed).toBe(true);
    expect(existsSync(join(dir, "scripts"))).toBe(false);
  });

  it("@req REQ-CFG-006 runs the traceability check from the package", () => {
    const dir = installed();
    expect(level(dir, 4).get("requirements are traceable to tests (strict)")?.passed).toBe(true);
    put(dir, "tests/a.test.ts", 'it("works", () => {});\n');
    expect(level(dir, 4).get("requirements are traceable to tests (strict)")?.passed).toBe(false);
  });

  it("@req REQ-CFG-006 does not require the factory's own review scripts or tests in an installed project", () => {
    const dir = installed();
    put(dir, "docs/review-contract.md", "# contract\n");
    put(dir, "docs/tooling.md", "# tooling\n");
    expect(level(dir, 5).get("review scripts and docs exist")?.passed).toBe(true);
  });

  for (const rule of INSTALLED_LOCKS) {
    it(`@req REQ-CFG-006 fails the lock check naming ${rule} when it is missing`, () => {
      const dir = installed(INSTALLED_LOCKS.filter((d) => d !== rule));
      const check = level(dir, 7).get(L7_LOCKS);
      expect(check?.passed).toBe(false);
      expect(check?.detail).toContain(rule);
    });
  }

  it("@req REQ-CFG-006 the factory itself also needs the scripts/lib/** and dispatcher locks", () => {
    const dir = installed();
    put(dir, "scripts/dispatch.mjs", "// the factory's own dispatcher\n");
    const check = level(dir, 7).get(L7_LOCKS);
    expect(check?.passed).toBe(false);
    expect(check?.detail).toContain("Edit(./scripts/lib/**)");
    expect(check?.detail).toContain("Edit(./scripts/dispatch.mjs)");
  });
});

describe("the factory carries no demo knowledge", SLOW, () => {
  // The rule's own definition and this test necessarily name the terms; the history files record the past.
  const EXEMPT = ["docs/codify-log.md", "docs/roadmap.md", "docs/factory-plan.md", "specs/factory-config/REQUIREMENTS.md", "tests/scripts/factory-install.test.ts"];
  const TERMS: Array<[string, RegExp]> = [
    ["invoice", /invoice/i],
    ["tenantKey", /tenantKey/],
    ["tenant-key", /tenant-key/i],
    ["review-tenant-isolation", /review-tenant-isolation/],
    ["REQ-SEND-", /REQ-SEND-/],
    ["REQ-ISO-", /REQ-ISO-/],
  ];

  it("@req REQ-CFG-008 no file outside examples/ and the history docs names the demo or its tenant rules", () => {
    const files = git(ROOT, "ls-files", "--cached", "--others", "--exclude-standard", "-z").stdout.split("\0").filter(Boolean);
    expect(files.length).toBeGreaterThan(50);
    const hits: string[] = [];
    for (const f of files) {
      // Untracked entries can be directories or links to them (a nested repo, a virtualenv's lib64): only files hold text.
      if (f.startsWith("examples/") || EXEMPT.includes(f) || !existsSync(join(ROOT, f)) || !statSync(join(ROOT, f)).isFile()) continue;
      // The example's location is a path, not knowledge of the demo: the gate and docs must be able to point at it.
      const text = readReal(f).replaceAll(EXAMPLE, "examples/<example>");
      for (const [term, re] of TERMS) if (re.test(text)) hits.push(`${f}: ${term}`);
    }
    expect(hits).toEqual([]);
  });
});

describe("the example is a real consumer", SLOW, () => {
  const example = (rel: string) => readReal(`${EXAMPLE}/${rel}`);

  it("@req REQ-CFG-009 the factory's gate runs the example's gate as a step", () => {
    const steps = JSON.parse(readReal("gate.steps.json")) as Array<{ name: string; command: string[] }>;
    const step = steps.find((s) => s.command.includes(EXAMPLE));
    expect(step?.command.slice(-3)).toEqual(["run", "-s", "gate"]);
    expect(step?.command).toContain("--prefix");
  });

  it("@req REQ-CFG-009 the example depends on the package by file: and has its own config with project rules", () => {
    const pkg = JSON.parse(example("package.json")) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
    const name = (JSON.parse(readReal("package.json")) as { name: string }).name;
    const spec = pkg.devDependencies[name] ?? "";
    expect(spec.startsWith("file:")).toBe(true);
    expect(realpathSync(resolve(EXAMPLE, spec.slice("file:".length)))).toBe(realpathSync(ROOT));
    for (const s of ["gate", "check:level", "check:trace", "dispatch", "review:scope", "review:gate"]) expect(pkg.scripts[s], s).toMatch(/^factory /);
    const config = JSON.parse(example("factory.config.json")) as { bannedPatterns?: unknown[]; reviewers?: unknown[] };
    expect(config.bannedPatterns?.length).toBeGreaterThan(0);
    expect(config.reviewers?.length).toBeGreaterThan(0);
  });

  it("@req REQ-CFG-009 the example's hooks and pre-commit run the installed package, and it locks it", () => {
    const pkgDir = "node_modules/@krackenberg/agentic-factory";
    expect(example(".githooks/pre-commit")).toContain(`${pkgDir}/scripts/gate.mjs`);
    const settings = JSON.parse(example(".claude/settings.json")) as { permissions: { deny: string[] }; hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
    const commands = Object.values(settings.hooks).flat().flatMap((g) => g.hooks.map((h) => h.command));
    expect(commands).toHaveLength(3);
    for (const c of commands) expect(c.startsWith(`node "$CLAUDE_PROJECT_DIR"/${pkgDir}/scripts/hooks/`), c).toBe(true);
    for (const rule of INSTALLED_LOCKS) expect(settings.permissions.deny).toContain(rule);
    expect(existsSync(join(ROOT, EXAMPLE, "scripts"))).toBe(false);
  });

  it("@req REQ-CFG-009 the example tests its own bans through its config", () => {
    const files = git(ROOT, "ls-files", "--cached", "--others", "--exclude-standard", `${EXAMPLE}/tests`).stdout.split("\n").filter(Boolean);
    expect(files.some((f) => f.endsWith(".test.ts") && readReal(f).includes("factory.config.json"))).toBe(true);
  });

  // Phase 2's init/upgrade will write these; until then the example carries copies that must not drift.
  const MANAGED = [
    ".claude/agents/requirements-analyst.md",
    ".claude/agents/requirements-critic.md",
    ".claude/agents/review-complexity.md",
    ".claude/agents/review-requirements.md",
    ".claude/agents/review-security.md",
    ".claude/agents/review-test-quality.md",
    ".claude/skills/pr-review/SKILL.md",
    "docs/background-agents.md",
    "docs/harness.md",
    "docs/requirements-workflow.md",
    "docs/review-contract.md",
    "docs/tooling.md",
    "templates/REQUIREMENTS.md",
    "templates/TASK.md",
  ];
  for (const rel of MANAGED) {
    it(`the example's copy of ${rel} matches the factory's`, () => {
      expect(example(rel)).toBe(readReal(rel));
    });
  }
});

describe("bin/factory.mjs", SLOW, () => {
  it("rejects an unknown subcommand with exit 2 and the usage", () => {
    const r = node(scratch(), BIN, "deploy");
    expect(r.code).toBe(2);
    const commands = r.stderr.match(/usage: factory <([^>]+)>/)?.[1]?.split("|");
    expect(commands).toEqual(expect.arrayContaining(["gate", "check", "trace", "dispatch", "review-scope", "review-gate", "init", "upgrade"]));
  });

  it("runs the mapped script in the current directory and passes its exit code through", () => {
    const dir = scratch();
    put(dir, "specs/demo/REQUIREMENTS.md", "## REQ-DEMO-001 first   [confirmed]\n\n## Open questions (blocking)\nNone.\n");
    const failing = node(dir, BIN, "trace", "--strict");
    expect(failing.code).toBe(1);
    expect(failing.stdout).toContain(`REQ-DEMO-001 has no test citing "${DEMO_CITE}"`);
    put(dir, "tests/a.test.ts", DEMO_TEST);
    expect(node(dir, BIN, "trace", "--strict").code).toBe(0);
  });

  it("accepts check --level N as check N", () => {
    const dir = scratch();
    put(dir, "factory.config.json", "{ nope");
    const r = node(dir, BIN, "check", "--level", "3");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("not valid JSON");
    rmSync(join(dir, "factory.config.json"));
    expect(node(dir, BIN, "check", "--level", "3").stdout).toContain("checks passed for level 3");
  });
});
