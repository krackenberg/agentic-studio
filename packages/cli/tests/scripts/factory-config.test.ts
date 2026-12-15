import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { cleanEnv, put, scratch } from "./harness-helpers";

const CHECK = resolve("scripts/check-level.mjs");
const SCOPE = resolve("scripts/review-scope.mjs");
const CONFIG_URL = pathToFileURL(resolve("scripts/lib/config.mjs")).href;
const BANNED = "no banned patterns in source";
const CORE = ["review-security", "review-test-quality", "review-complexity", "review-requirements"];

interface Loaded {
  preset: string;
  sourceDirs: string[];
  sourceExtensions: string[];
  testPatterns: string[];
  maxFileLines: number;
  banned: { source: string; flags: string; label: string }[];
  reviewers: { name: string; reason: string; paths: string[]; advisory: boolean; excludeTests: boolean }[];
}

/** The config as the factory reads it for a project directory, with each banned RegExp shown as source and flags. */
function load(dir: string): Loaded {
  const js = `const { loadConfig } = await import(${JSON.stringify(CONFIG_URL)});
    const c = loadConfig(".");
    console.log(JSON.stringify({ ...c, banned: c.banned.map((b) => ({ source: b.re.source, flags: b.re.flags, label: b.label })) }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", js], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as Loaded;
}

function runIn(dir: string, script: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  return { code: r.status, stdout: String(r.stdout), stderr: String(r.stderr) };
}

/** Level 3 results by check name: passed and the first detail line. The nested npm calls fail fast (no package.json). */
function level3(dir: string): Map<string, { passed: boolean; detail: string }> {
  const lines = runIn(dir, CHECK, "3").stdout.split("\n");
  const out = new Map<string, { passed: boolean; detail: string }>();
  lines.forEach((line, i) => {
    const m = line.match(/^(PASS|FAIL)\s+L3\s+(.+)$/);
    if (m?.[1] && m[2]) out.set(m[2].trim(), { passed: m[1] === "PASS", detail: (lines[i + 1] ?? "").trim() });
  });
  return out;
}

const banned = (dir: string) => {
  const r = level3(dir).get(BANNED);
  if (!r) throw new Error(`no "${BANNED}" check in the output`);
  return r;
};

// Every case spawns check-level or git in a scratch directory; under a loaded gate that takes seconds.
const SLOW = { timeout: 60_000 };

describe("factory.config.json loading", SLOW, () => {
  it("@req REQ-CFG-001 a missing file means the typescript preset with no additions", () => {
    const c = load(scratch());
    expect(c.preset).toBe("typescript");
    expect(c.sourceDirs).toEqual(["src"]);
    expect(c.sourceExtensions).toEqual([".ts"]);
    expect(c.testPatterns).toEqual(["**/*.test.ts", "tests/**"]);
    expect(c.maxFileLines).toBe(250);
    expect(c.banned.map((b) => b.label)).toEqual(["console.log", "any", "SELECT *"]);
    expect(c.reviewers.map((r) => r.name)).toEqual(CORE);
  });

  it("@req REQ-CFG-001 a valid file overriding every key is read back exactly", () => {
    const dir = scratch();
    const reviewer = { name: "review-data", reason: "data layer changed", paths: ["lib/data/**", "@specs"], advisory: true, excludeTests: true };
    put(dir, "factory.config.json", JSON.stringify({
      preset: "typescript",
      sourceDirs: ["lib", "app/server"],
      sourceExtensions: [".ts", ".mts"],
      testPatterns: ["**/*.spec.ts"],
      maxFileLines: 120,
      bannedPatterns: [{ pattern: "debugger", flags: "i", label: "no debugger" }],
      reviewers: [reviewer],
      disableReviewers: ["review-complexity"],
    }));
    const c = load(dir);
    expect(c.preset).toBe("typescript");
    expect(c.sourceDirs).toEqual(["lib", "app/server"]);
    expect(c.sourceExtensions).toEqual([".ts", ".mts"]);
    expect(c.testPatterns).toEqual(["**/*.spec.ts"]);
    expect(c.maxFileLines).toBe(120);
    expect(c.banned.at(-1)).toEqual({ source: "debugger", flags: "i", label: "no debugger" });
    expect(c.banned.map((b) => b.label)).toEqual(["console.log", "any", "SELECT *", "no debugger"]);
    expect(c.reviewers.map((r) => r.name)).toEqual(["review-security", "review-test-quality", "review-requirements", "review-data"]);
    expect(c.reviewers.at(-1)).toEqual(reviewer);
  });

  const errors: Array<[string, string, string]> = [
    ["an unknown key", JSON.stringify({ sourceDir: ["src"] }), "sourceDir"],
    ["a wrong type", JSON.stringify({ maxFileLines: "250" }), "maxFileLines"],
    ["an empty source list", JSON.stringify({ sourceDirs: [] }), "sourceDirs"],
    ["an extension without a dot", JSON.stringify({ sourceExtensions: ["ts"] }), "sourceExtensions"],
    ["a source directory outside the project", JSON.stringify({ sourceDirs: ["../x"] }), "sourceDirs"],
    ["a preset supplied as an array", JSON.stringify({ preset: ["go"] }), "preset"],
    ["an unknown preset", JSON.stringify({ preset: "cobol" }), "preset"],
    ["a regular expression that does not compile", JSON.stringify({ bannedPatterns: [{ pattern: "(", label: "x" }] }), "bannedPatterns"],
    ["a banned pattern without a label", JSON.stringify({ bannedPatterns: [{ pattern: "x" }] }), "bannedPatterns"],
    ["a reviewer that reuses a core name", JSON.stringify({ reviewers: [{ name: "review-security", reason: "r", paths: ["src/**"] }] }), "reviewers[0]"],
    ["a reviewer with no paths", JSON.stringify({ reviewers: [{ name: "review-x", reason: "r", paths: [] }] }), "reviewers[0]"],
    ["disabling a reviewer that is not core", JSON.stringify({ disableReviewers: ["review-x"] }), "disableReviewers"],
    ["JSON that does not parse", "{ not json", "not valid JSON"],
  ];
  for (const [label, text, key] of errors) {
    it(`@req REQ-CFG-001 check-level stops with exit 2 naming the key on ${label}`, () => {
      const dir = scratch();
      put(dir, "factory.config.json", text);
      const r = runIn(dir, CHECK, "3");
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("factory.config.json");
      expect(r.stderr).toContain(key);
      expect(r.stdout).not.toMatch(/^(PASS|FAIL)/m);
    });
  }

  it("@req REQ-CFG-001 review-scope also stops with exit 2 on a config error", () => {
    const dir = scratch();
    put(dir, "factory.config.json", JSON.stringify({ preset: "cobol" }));
    for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]]) {
      spawnSync("git", args, { cwd: dir, env: cleanEnv() });
    }
    const r = runIn(dir, SCOPE, "--base", "main");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("preset");
  });
});

describe("level 3 source checks follow the config", SLOW, () => {
  const project = () => {
    const dir = scratch();
    put(dir, "factory.config.json", JSON.stringify({ sourceDirs: ["lib"], maxFileLines: 5, bannedPatterns: [{ pattern: "\\bHACK\\b", label: "no hacks" }] }));
    return dir;
  };

  it("@req REQ-CFG-002 a custom banned pattern in a configured source directory fails, naming the file and label, and passes once removed", () => {
    const dir = project();
    put(dir, "lib/a.ts", "export const a = 1; // HACK\n");
    expect(banned(dir)).toEqual({ passed: false, detail: "lib/a.ts: no hacks" });
    put(dir, "lib/a.ts", "export const a = 1;\n");
    expect(banned(dir).passed).toBe(true);
  });

  it("@req REQ-CFG-002 a directory that is not configured is not checked", () => {
    const dir = project();
    put(dir, "src/a.ts", "console.log(1); // HACK\n");
    expect(banned(dir).passed).toBe(true);
  });

  it("@req REQ-CFG-002 a test file may contain a banned pattern", () => {
    const dir = project();
    put(dir, "lib/a.test.ts", "console.log('HACK');\n");
    expect(banned(dir).passed).toBe(true);
  });

  it("@req REQ-CFG-002 a file one line over maxFileLines fails and one at the limit passes, tests included", () => {
    const dir = project();
    put(dir, "lib/ok.ts", "x\n".repeat(5));
    expect(level3(dir).get("no source file over 5 lines")?.passed).toBe(true);
    put(dir, "lib/long.test.ts", "x\n".repeat(6));
    expect(level3(dir).get("no source file over 5 lines")).toEqual({ passed: false, detail: "too long: lib/long.test.ts" });
    rmSync(join(dir, "lib/long.test.ts"));
    put(dir, "lib/long.ts", "x\n".repeat(6));
    expect(level3(dir).get("no source file over 5 lines")?.passed).toBe(false);
  });

  it("@req REQ-CFG-002 only files with a configured extension are checked", () => {
    const dir = project();
    put(dir, "lib/notes.md", "HACK\n");
    expect(banned(dir).passed).toBe(true);
  });
});

describe("the typescript preset", SLOW, () => {
  const cases: Array<[string, string]> = [
    ["console.log", "console.log('x');\n"],
    ["any", "export const f = (x: any) => x;\n"],
    ["any", "export const g = (x: unknown) => x as any;\n"],
    ["SELECT *", "export const q = 'select * from t';\n"],
  ];
  for (const [label, text] of cases) {
    it(`@req REQ-CFG-003 bans ${label} with no config file (${JSON.stringify(text.trim())})`, () => {
      const dir = scratch();
      put(dir, "src/a.ts", text);
      expect(banned(dir)).toEqual({ passed: false, detail: `src/a.ts: ${label}` });
    });
  }

  it("@req REQ-CFG-003 carries no domain rule: a key joined from strings passes without a project ban", () => {
    const dir = scratch();
    put(dir, "src/a.ts", "export const k = (tenantId: string, id: string) => `${tenantId}:${id}`;\n");
    expect(banned(dir).passed).toBe(true);
  });
});
