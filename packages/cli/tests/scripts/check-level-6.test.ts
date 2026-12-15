import { spawnSync } from "node:child_process";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanEnv, put, scratch } from "./harness-helpers";

const CHECK = resolve("scripts/check-level.mjs");

const HOOKS = {
  PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR"/scripts/hooks/guard-bash.mjs' }] }],
  PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR"/scripts/hooks/post-edit.mjs' }] }],
  Stop: [{ hooks: [{ type: "command", command: 'node "$CLAUDE_PROJECT_DIR"/scripts/hooks/stop-gate.mjs' }] }],
};

/** A directory holding every piece Level 6 asks for, in its smallest valid form. */
function complete(): string {
  const dir = scratch();
  put(dir, "gate.steps.json", '[{"name":"a","command":["node","-e","0"]}]');
  put(dir, "scripts/gate.mjs", "// gate\n");
  put(dir, "scripts/dispatch.mjs", "// the factory itself, so its own gate script is required\n");
  put(dir, "package.json", JSON.stringify({ scripts: { gate: "node scripts/gate.mjs", setup: "git config core.hooksPath .githooks" } }));
  put(dir, ".githooks/pre-commit", "#!/bin/sh\nexec node scripts/gate.mjs\n", 0o755);
  put(dir, ".github/workflows/ci.yml", "name: ci\n");
  put(dir, ".claude/settings.json", JSON.stringify({ hooks: HOOKS }));
  put(dir, ".gitignore", "node_modules/\n.harness/\n");
  put(dir, "docs/harness.md", "# Harness\n");
  put(dir, "AGENTS.md", "# AGENTS\n");
  return dir;
}

const L6 = {
  gate: "gate script and steps exist",
  scripts: "package.json defines gate and setup",
  hook: "pre-commit hook is executable and calls the gate",
  ci: "CI workflow exists",
  settings: "Claude Code settings register the hooks",
  ignore: ".harness/ is gitignored",
  docs: "harness docs exist and AGENTS.md fits in 100 lines",
} as const;

function level6(dir: string): Map<string, boolean> {
  const r = spawnSync("node", [CHECK, "6"], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  const out = new Map<string, boolean>();
  for (const line of `${r.stdout}`.split("\n")) {
    const m = line.match(/^(PASS|FAIL)\s+L6\s+(.+)$/);
    if (m?.[1] && m[2]) out.set(m[2].trim(), m[1] === "PASS");
  }
  return out;
}

/** Asserts that exactly the named check fails and every other Level 6 check passes. */
function expectOnlyFailing(results: Map<string, boolean>, failing: string) {
  expect([...results.keys()].sort()).toEqual(Object.values(L6).sort());
  for (const [name, passed] of results) expect(passed, name).toBe(name !== failing);
}

describe("check-level 6", () => {
  it("@req REQ-HARN-012 passes every Level 6 check on a complete harness", { timeout: 30000 }, () => {
    const results = level6(complete());
    expect([...results.keys()].sort()).toEqual(Object.values(L6).sort());
    for (const [name, passed] of results) expect(passed, name).toBe(true);
  });

  it("@req REQ-HARN-012 accepts an AGENTS.md of exactly 100 lines", { timeout: 30000 }, () => {
    const dir = complete();
    put(dir, "AGENTS.md", "line\n".repeat(100));
    for (const [name, passed] of level6(dir)) expect(passed, name).toBe(true);
  });

  const breakages: Array<[string, string, (dir: string) => void]> = [
    ["missing gate script", L6.gate, (d) => rmSync(join(d, "scripts/gate.mjs"))],
    ["missing gate.steps.json", L6.gate, (d) => rmSync(join(d, "gate.steps.json"))],
    ["no gate script in package.json", L6.scripts, (d) => put(d, "package.json", JSON.stringify({ scripts: { setup: "x" } }))],
    ["no setup script in package.json", L6.scripts, (d) => put(d, "package.json", JSON.stringify({ scripts: { gate: "x" } }))],
    ["missing pre-commit hook", L6.hook, (d) => rmSync(join(d, ".githooks/pre-commit"))],
    ["non-executable pre-commit hook", L6.hook, (d) => chmodSync(join(d, ".githooks/pre-commit"), 0o644)],
    ["pre-commit hook that does not call the gate", L6.hook, (d) => put(d, ".githooks/pre-commit", "#!/bin/sh\nexit 0\n", 0o755)],
    ["missing CI workflow", L6.ci, (d) => rmSync(join(d, ".github/workflows/ci.yml"))],
    ["missing settings.json", L6.settings, (d) => rmSync(join(d, ".claude/settings.json"))],
    ["settings.json that is not JSON", L6.settings, (d) => writeFileSync(join(d, ".claude/settings.json"), "{")],
    ["settings.json without the Stop hook", L6.settings, (d) => put(d, ".claude/settings.json", JSON.stringify({ hooks: { ...HOOKS, Stop: [] } }))],
    ["settings.json without the PreToolUse hook", L6.settings, (d) => put(d, ".claude/settings.json", JSON.stringify({ hooks: { ...HOOKS, PreToolUse: [] } }))],
    ["settings.json without the PostToolUse hook", L6.settings, (d) => put(d, ".claude/settings.json", JSON.stringify({ hooks: { ...HOOKS, PostToolUse: [] } }))],
    ["settings.json with the guard registered only under Stop", L6.settings, (d) => put(d, ".claude/settings.json", JSON.stringify({ hooks: { ...HOOKS, PreToolUse: [], Stop: [...HOOKS.Stop, ...HOOKS.PreToolUse] } }))],
    ["package.json that is not JSON", L6.scripts, (d) => writeFileSync(join(d, "package.json"), "{")],
    ["missing .gitignore", L6.ignore, (d) => rmSync(join(d, ".gitignore"))],
    ["missing AGENTS.md", L6.docs, (d) => rmSync(join(d, "AGENTS.md"))],
    [".gitignore without .harness/", L6.ignore, (d) => put(d, ".gitignore", "node_modules/\n")],
    ["missing docs/harness.md", L6.docs, (d) => rmSync(join(d, "docs/harness.md"))],
    ["AGENTS.md of 101 lines", L6.docs, (d) => put(d, "AGENTS.md", "line\n".repeat(101))],
  ];
  for (const [label, failing, breakIt] of breakages) {
    it(`@req REQ-HARN-012 fails exactly one check for ${label}`, { timeout: 30000 }, () => {
      const dir = complete();
      breakIt(dir);
      expectOnlyFailing(level6(dir), failing);
    });
  }
});
