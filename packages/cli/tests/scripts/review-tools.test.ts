import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { findingFingerprint, validateFinding } from "@krackenberg/factory-core";
import { describe, expect, it } from "vitest";

const SCOPE = resolve("scripts/review-scope.mjs");
const GATE = resolve("scripts/review-gate.mjs");

function write(dir: string, rel: string, text: string) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

/** Inside a pre-commit hook git exports GIT_INDEX_FILE and friends; a scratch repo must not inherit them. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_") && k !== "HARNESS_GATE_ACTIVE"));

function git(dir: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: cleanEnv() });
}

/** A project reviewer from factory.config.json, chosen by path (REQ-CFG-004). */
const CUSTOM = { name: "review-services", reason: "service code changed", paths: ["src/services/**"], excludeTests: true };

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "review-tools-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, ".gitignore", ".review/\n");
  write(dir, "factory.config.json", JSON.stringify({ reviewers: [CUSTOM] }));
  write(dir, "src/services/a.ts", "export const a = 1;\n");
  write(dir, "docs/readme.md", "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  return dir;
}

function run(script: string, cwd: string, ...args: string[]) {
  const r = spawnSync("node", [script, ...args], { cwd, encoding: "utf8", env: cleanEnv() });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

interface Scope {
  files: string[];
  reviewers: { name: string; advisory: boolean; files: string[] }[];
}

function scopeOf(dir: string): Scope {
  return JSON.parse(readFileSync(join(dir, ".review/scope.json"), "utf8")) as Scope;
}

function names(dir: string) {
  return scopeOf(dir).reviewers.map((r) => r.name);
}

describe("review-scope", { timeout: 30_000 }, () => {
  it("applies no reviewers to a docs-only change", () => {
    const dir = makeRepo();
    write(dir, "docs/readme.md", "changed\n");
    const res = run(SCOPE, dir, "--base", "main");
    expect(res.code).toBe(0);
    expect(names(dir)).toEqual([]);
    expect(res.out).toContain("no reviewers apply");
  });

  it("@req REQ-CFG-004 applies the core set plus the configured reviewer to a service change, with complexity advisory", () => {
    const dir = makeRepo();
    write(dir, "src/services/a.ts", "export const a = 2;\n");
    run(SCOPE, dir, "--base", "main");
    expect(names(dir)).toEqual([
      "review-security",
      "review-test-quality",
      "review-complexity",
      "review-requirements",
      "review-services",
    ]);
    const complexity = scopeOf(dir).reviewers.find((r) => r.name === "review-complexity");
    expect(complexity?.advisory).toBe(true);
  });

  it("applies only test-quality to a test-only change", () => {
    const dir = makeRepo();
    write(dir, "tests/x.test.ts", "export {};\n");
    run(SCOPE, dir, "--base", "main");
    expect(names(dir)).toEqual(["review-test-quality"]);
  });

  it("@req REQ-CFG-004 does not run a path-scoped project reviewer for a change outside its paths", () => {
    const dir = makeRepo();
    write(dir, "src/lib/util.ts", "export const u = 1;\n");
    run(SCOPE, dir, "--base", "main");
    expect(names(dir)).not.toContain("review-services");
    expect(names(dir)).toContain("review-security");
  });

  it("applies the requirements and security reviewers to build-file and spec changes", () => {
    const dir = makeRepo();
    write(dir, "package.json", "{}\n");
    write(dir, "specs/x/REQUIREMENTS.md", "# x\n");
    run(SCOPE, dir, "--base", "main");
    expect(names(dir)).toEqual(["review-security", "review-requirements"]);
  });

  it("includes untracked files in scope", () => {
    const dir = makeRepo();
    write(dir, "src/services/brand-new.ts", "export const b = 1;\n");
    run(SCOPE, dir, "--base", "main");
    expect(scopeOf(dir).files).toContain("src/services/brand-new.ts");
  });

  it("fails clearly on an unknown base ref", () => {
    const dir = makeRepo();
    const res = run(SCOPE, dir, "--base", "no-such-ref");
    expect(res.code).toBe(2);
    expect(res.out).toContain("not found");
  });
});

function stage(
  dir: string,
  reviewers: { name: string; advisory?: boolean }[],
  results: Record<string, string>,
) {
  write(
    dir,
    ".review/scope.json",
    JSON.stringify({
      base: "main",
      files: ["src/x.ts"],
      reviewers: reviewers.map((r) => ({
        name: r.name,
        advisory: r.advisory ?? false,
        reason: "test",
        files: ["src/x.ts"],
      })),
    }),
  );
  for (const [name, text] of Object.entries(results)) write(dir, `.review/results/${name}.json`, text);
}

const finding = (severity: string, extra: Record<string, unknown> = {}) => ({
  ruleId: "wrong-thing", title: "something is wrong", description: "details", severity, confidence: 0.8,
  file: "src/x.ts", line: 3, recommendation: "fix it", evidence: "const x = 1;", ...extra,
});
const doc = (...findings: object[]) => JSON.stringify({ findings });
const PASS = doc();
const withFinding = (severity: string, extra: Record<string, unknown> = {}) => doc(finding(severity, extra));

describe("review-gate", { timeout: 30_000 }, () => {
  const tmp = () => mkdtempSync(join(tmpdir(), "review-gate-"));

  it("reports NO_REVIEW_NEEDED when no reviewers apply", () => {
    const dir = tmp();
    stage(dir, [], {});
    const res = run(GATE, dir);
    expect(res.code).toBe(0);
    expect(res.out).toContain("DECISION: NO_REVIEW_NEEDED");
  });

  it("approves when every applicable reviewer returns an empty findings list", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }], {
      "review-security": PASS,
      "review-test-quality": "```json\n" + PASS + "\n```\n",
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(0);
    expect(res.out).toContain("DECISION: APPROVE");
    expect(res.out).toContain("RISK: low (score 0)");
  });

  it("treats a reviewer that did not run as INCOMPLETE, never as a pass", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }], {
      "review-security": PASS,
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(2);
    expect(res.out).toContain("DECISION: INCOMPLETE");
    expect(res.out).toContain("review-test-quality");
  });

  it("names a leftover text result instead of reading it", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], {});
    write(dir, ".review/results/review-security.md", "VERDICT: PASS\n");
    const res = run(GATE, dir);
    expect(res.code).toBe(2);
    expect(res.out).toContain("results are JSON now");
  });

  it("requests changes on a high finding from a blocking reviewer", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-services" }], {
      "review-services": withFinding("high"),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(1);
    expect(res.out).toContain("DECISION: REQUEST_CHANGES");
    expect(res.out).toContain("BLOCKING review-services HIGH src/x.ts:3 | something is wrong | fix it");
    expect(res.out).toContain("RISK: high");
  });

  it("requests changes on critical as well, and at any confidence", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], { "review-security": withFinding("critical", { confidence: 0.05 }) });
    expect(run(GATE, dir).code).toBe(1);
  });

  it("does not block on medium, low or info findings", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], {
      "review-security": doc(finding("medium"), finding("low"), finding("info", { file: null, line: null })),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(0);
    expect(res.out).toContain("non-blocking findings: 3");
    expect(res.out).toContain("RISK: medium");
  });

  it("never blocks on an advisory reviewer, even for high", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-complexity", advisory: true }], {
      "review-complexity": withFinding("high"),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(0);
    expect(res.out).toContain("DECISION: APPROVE");
    expect(res.out).toContain("non-blocking findings: 1");
    expect(res.out).not.toContain("BLOCKING");
  });

  it("gives the same fingerprint when only the line moves", () => {
    const at = (line: number) => {
      const dir = tmp();
      stage(dir, [{ name: "review-security" }], { "review-security": withFinding("high", { line }) });
      return /\[([0-9a-f]{12})\]/.exec(run(GATE, dir).out)?.[1];
    };
    expect(at(3)).toMatch(/^[0-9a-f]{12}$/);
    expect(at(3)).toBe(at(90));
  });

  it("rejects text that is not JSON instead of reading a verdict from it", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }], {
      "review-security": "looks fine to me\n",
      "review-test-quality": "Here is my review:\n" + PASS,
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(2);
    expect(res.out).toContain("review-security: result is not valid JSON");
    expect(res.out).toContain("review-test-quality: result is not valid JSON");
  });

  it("rejects a finding outside the schema instead of dropping it", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }, { name: "review-requirements" }], {
      "review-security": withFinding("severe"),
      "review-test-quality": doc(finding("low"), { ...finding("low"), line: undefined }),
      "review-requirements": JSON.stringify({ verdict: "PASS", findings: [] }),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(2);
    expect(res.out).toContain("review-security: finding 1: invalid severity severe");
    expect(res.out).toContain("review-test-quality: finding 2: finding missing line");
    expect(res.out).toContain("review-requirements: unexpected key verdict");
  });

  it("enforces the schema's limits: at most 20 findings, confidence from 0 to 1", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }, { name: "review-requirements" }], {
      "review-security": doc(...Array.from({ length: 21 }, () => finding("low"))),
      "review-test-quality": withFinding("low", { confidence: 1.5 }),
      "review-requirements": withFinding("low", { confidence: -0.1 }),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(2);
    expect(res.out).toContain("review-security: more than 20 findings");
    expect(res.out).toContain("review-test-quality: finding 1: confidence must be between 0 and 1");
    expect(res.out).toContain("review-requirements: finding 1: confidence must be between 0 and 1");
  });

  it("still requests changes when a blocking finding exists alongside a missing reviewer", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }, { name: "review-test-quality" }], {
      "review-security": withFinding("high"),
    });
    const res = run(GATE, dir);
    expect(res.code).toBe(1);
    expect(res.out).toContain("PROBLEM");
  });
});

describe("review-gate rulings", { timeout: 30_000 }, () => {
  const tmp = () => mkdtempSync(join(tmpdir(), "review-gate-rulings-"));
  const fingerprint = findingFingerprint(validateFinding(finding("high"), "review-security"));
  const rulingsFile = (dir: string, disposition: string) => {
    const file = join(dir, "rulings.json");
    writeFileSync(file, JSON.stringify([{ fingerprint, disposition, reason: "checked against the code", ruledBy: "maintainer", ruledAt: "2026-12-10T00:00:00Z" }]));
    return file;
  };

  it("merges repeated blocking claims by fingerprint and reports them once", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], { "review-security": doc(finding("high"), finding("high", { line: 40 })) });
    const res = run(GATE, dir);
    expect(res.code).toBe(1);
    expect(res.out.match(/^BLOCKING /gm)).toHaveLength(1);
    expect(res.out).toContain(`(2 reports) [${fingerprint.slice(0, 12)}]`);
  });

  it("does not block on a claim a person already dismissed", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], { "review-security": doc(finding("high"), finding("high", { line: 40 })) });
    const res = run(GATE, dir, "--rulings", rulingsFile(dir, "dismissed"));
    expect(res.code).toBe(0);
    expect(res.out).toContain("RULED dismissed review-security HIGH");
    expect(res.out).toContain("blocking reports: 2; distinct: 1; cleared by earlier rulings: 1");
    expect(res.out).toContain("DECISION: APPROVE");
  });

  it("still blocks on an upheld claim and on a new claim next to a dismissed one", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], { "review-security": doc(finding("high")) });
    const upheld = run(GATE, dir, "--rulings", rulingsFile(dir, "upheld"));
    expect(upheld.code).toBe(1);
    expect(upheld.out).toContain("(previously upheld)");
    stage(dir, [{ name: "review-security" }], { "review-security": doc(finding("high"), finding("high", { evidence: "a different claim" })) });
    const mixed = run(GATE, dir, "--rulings", rulingsFile(dir, "dismissed"));
    expect(mixed.code).toBe(1);
    expect(mixed.out).toContain("cleared by earlier rulings: 1");
  });

  it("refuses an unreadable or invalid rulings file instead of ignoring it", () => {
    const dir = tmp();
    stage(dir, [{ name: "review-security" }], { "review-security": PASS });
    write(dir, "bad.json", JSON.stringify([{ fingerprint, disposition: "ignored" }]));
    const bad = run(GATE, dir, "--rulings", join(dir, "bad.json"));
    expect(bad.code).toBe(2);
    expect(bad.out).toContain("disposition must be one of");
    expect(run(GATE, dir, "--rulings", join(dir, "missing.json")).code).toBe(2);
    expect(run(GATE, dir, "--other").code).toBe(2);
  });
});
