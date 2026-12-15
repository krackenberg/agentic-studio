import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Rule 10 of AGENTS.md is enforced by two bannedPatterns in this project's factory.config.json, run by the installed factory.
const CHECK = resolve("node_modules/@krackenberg/agentic-factory/scripts/check-level.mjs");
const CONFIG = resolve("factory.config.json");
const CHECK_NAME = "no banned patterns in source";

const made: string[] = [];
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs check-level in a scratch dir holding this project's factory.config.json and the given src files, and returns the
 * result of the banned-pattern check. Other level-3 checks fail there (no AGENTS.md, no package.json) and are ignored;
 * the scratch dir has no package.json, so the nested npm calls exit at once.
 */
function lint(files: Record<string, string>, withConfig = true) {
  const dir = mkdtempSync(join(tmpdir(), "check-level-lint-"));
  made.push(dir);
  if (withConfig) copyFileSync(CONFIG, join(dir, "factory.config.json"));
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== "HARNESS_GATE_ACTIVE" && !k.startsWith("GIT_")));
  const r = spawnSync("node", [CHECK, "3"], { cwd: dir, encoding: "utf8", env });
  const lines = `${r.stdout}`.split("\n");
  const i = lines.findIndex((l) => l.includes(CHECK_NAME));
  if (i < 0) throw new Error(`check "${CHECK_NAME}" missing from output:\n${r.stdout}${r.stderr}`);
  const passed = (lines[i] ?? "").startsWith("PASS");
  return { passed, detail: passed ? "" : (lines[i + 1] ?? "").trim() };
}

const JOINED = [
  ["template, tenant first, colon", "`${tenantId}:${id}`"],
  ["template, tenant first, pipe", "`${tenantId}|${id}`"],
  ["template, tenant first, slash", "`${tenantId}/${id}`"],
  ["template, tenant first, multi-char separator", "`${tenantId}::${id}`"],
  ["template, tenant last", "`${id}:${tenantId}`"],
  ["template, member access", "`${invoice.tenantId}:${invoice.id}`"],
  ["concatenation, double quotes", 'tenantId + ":" + id'],
  ["concatenation, single quotes", "tenantId + '|' + id"],
  ["concatenation, backticks", "tenantId + `/` + id"],
] as const;

describe("factory.config.json flags tenant keys built by joining strings", () => {
  for (const [name, expr] of JOINED) {
    it(`flags ${name}`, () => {
      const r = lint({ "src/key.ts": `export const key = (tenantId: string, id: string) => ${expr};\n` });
      expect(r.passed).toBe(false);
      expect(r.detail).toContain("tenant key built by joining strings");
      expect(r.detail).toContain("src/key.ts");
    });
  }

  it("accepts a key built with tenantKey()", () => {
    const r = lint({
      "src/key.ts": [
        'import { tenantKey } from "./lib/tenant-key";',
        "export const key = (tenantId: string, id: string) => tenantKey(tenantId, id);",
        "",
      ].join("\n"),
    });
    expect(r).toEqual({ passed: true, detail: "" });
  });

  it("accepts joins that do not involve a tenant value", () => {
    const r = lint({
      "src/label.ts": "export const label = (first: string, last: string) => `${last}:${first}`;\n",
    });
    expect(r).toEqual({ passed: true, detail: "" });
  });

  it("accepts a tenant value used alone in a template", () => {
    const r = lint({
      "src/msg.ts": "export const msg = (tenantId: string) => `tenant ${tenantId} not found`;\n",
    });
    expect(r).toEqual({ passed: true, detail: "" });
  });

  it("does not scan test files", () => {
    const r = lint({
      "src/key.test.ts": "const naive = (tenantId: string, id: string) => `${tenantId}:${id}`;\n",
    });
    expect(r).toEqual({ passed: true, detail: "" });
  });

  it("gets the ban from this project's config, not from the factory", () => {
    const r = lint({ "src/key.ts": "export const key = (tenantId: string, id: string) => `${tenantId}:${id}`;\n" }, false);
    expect(r).toEqual({ passed: true, detail: "" });
  });
});
