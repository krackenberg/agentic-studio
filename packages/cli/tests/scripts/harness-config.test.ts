import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { put, readReal, scratch } from "./harness-helpers";

const settings = () => JSON.parse(readReal(".claude/settings.json"));

describe("one gate definition", () => {
  it("@req REQ-HARN-003 the root gate exposes typecheck for post-edit feedback, runs the cumulative Level 7 check once and then the example gate", () => {
    const steps = JSON.parse(readReal("gate.steps.json")) as Array<{ name: string; command: string[] }>;
    expect(steps.map(s => [s.name, s.command])).toEqual([
      ["typecheck", ["npm", "run", "-s", "typecheck"]],
      ["level", ["npm", "run", "-s", "check:level", "--", "7"]],
      ["example", ["env", "-u", "HARNESS_GATE_ACTIVE", "npm", "--prefix", "examples/invoice-service", "run", "-s", "gate"]],
    ]);
  });

  for (const file of [".githooks/pre-commit", ".github/workflows/ci.yml", "scripts/hooks/stop-gate.mjs"]) {
    it(`@req REQ-HARN-003 ${file} runs the gate and defines no checks of its own`, () => {
      const text = readReal(file);
      expect(text).toContain("gate.mjs");
      expect(text).not.toMatch(/\b(vitest|tsc|check-level)\b/);
    });
  }
});

describe("CI workflow", () => {
  const text = () => readReal(".github/workflows/ci.yml");
  const lines = () => text().split("\n");

  it("@req REQ-HARN-004 triggers on push and pull_request, never pull_request_target", () => {
    const start = lines().indexOf("on:");
    expect(start).toBeGreaterThanOrEqual(0);
    const triggers: string[] = [];
    for (const l of lines().slice(start + 1)) {
      if (l !== "" && !/^\s/.test(l)) break; // next top-level key
      const m = l.match(/^ {2}(\w+):/);
      if (m?.[1]) triggers.push(m[1]);
    }
    expect(triggers).toContain("push");
    expect(triggers).toContain("pull_request");
    expect(text()).not.toContain("pull_request_target");
  });

  it("@req REQ-HARN-004 keeps the gate read-only and grants package writes only to the publish job", () => {
    const [gate, publish] = text().split("\n  publish:\n");
    expect(gate).toContain("\npermissions:\n  contents: read\n\njobs:\n");
    expect(gate).not.toMatch(/^ +permissions:|secrets\.|^\s*secrets:/m);
    expect(gate).toMatch(/timeout-minutes:\s*\d+/);
    expect(publish).toContain("    permissions:\n      contents: read\n      packages: write\n    steps:");
    expect(publish?.match(/secrets\./g)).toHaveLength(1);
    expect(publish).toContain("      - run: npm publish --registry=https://npm.pkg.github.com\n        env:\n          NODE_AUTH_TOKEN: ${{ secrets.GITHUB_TOKEN }}");
  });

  it("@req REQ-INSTALL-007 connects publication to the gate output for a non-deleted tag push", () => {
    const workflow = text();
    expect(workflow).toContain("if: github.event_name == 'push' && github.ref_type == 'tag' && !github.event.deleted");
    expect(workflow).toContain("publish: ${{ steps.release.outputs.publish }}");
    expect(workflow).toContain("  publish:\n    needs: gate\n    if: needs.gate.outputs.publish == 'true'");
    expect(workflow.indexOf("run: node scripts/gate.mjs")).toBeLessThan(workflow.indexOf("id: release"));
    expect(workflow).toContain("ref: ${{ github.sha }}\n          persist-credentials: false");
  });

  it("@req REQ-INSTALL-007 the release step enables only canonical stable tags matching this package", () => {
    const block = text().split("        id: release\n")[1]?.match(/        run: \|\n((?:          [^\n]*\n|\n)+)/)?.[1];
    expect(block).toBeDefined();
    const script = block!.replace(/^ {10}/gm, "");
    const cwd = scratch(["package.json"]);
    const pkg = JSON.parse(readReal("package.json")) as { name: string; version: string };
    function decision(tag: string, status: number, output: string) {
      const file = put(cwd, "output", "");
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
        cwd, env: { ...process.env, GITHUB_REF_NAME: tag, GITHUB_OUTPUT: file }, encoding: "utf8",
      });
      expect(result.status, tag + " " + result.stderr).toBe(status);
      expect(readFileSync(file, "utf8"), tag).toBe(output);
    }
    decision("v" + pkg.version, 0, "publish=true\n");
    for (const invalid of ["main", "1.2.3", "v1.2", "v1.2.3.4", "v01.2.3", "v1.02.3", "v1.2.03", "v1.2.3-rc.1", "v1.2.3+build.1"]) {
      decision(invalid, 0, "");
    }
    put(cwd, "package.json", JSON.stringify({ ...pkg, version: "12.0.34" }));
    decision("v12.0.34", 0, "publish=true\n");
    decision("v12.0.35", 1, "");
    put(cwd, "package.json", JSON.stringify({ name: "other-package", version: "12.0.34" }));
    decision("v12.0.34", 1, "");
  });

  it("@req REQ-HARN-004 pins every action to a commit SHA or a first-party version tag", () => {
    const uses = lines().flatMap((l) => {
      const m = l.match(/^\s*(?:-\s+)?uses:\s*(\S+)/);
      return m?.[1] ? [m[1]] : [];
    });
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const u of uses) {
      expect(u, u).toMatch(/^([\w.-]+\/[\w.-]+@[0-9a-f]{40}|actions\/[\w.-]+@v\d+(\.\d+)*)$/);
    }
    expect(uses.some((u) => u.startsWith("actions/setup-node@"))).toBe(true);
  });

  it("@req REQ-HARN-004 the checkout step does not persist the token", () => {
    const i = lines().findIndex((l) => /uses:\s*actions\/checkout@/.test(l));
    expect(i).toBeGreaterThanOrEqual(0);
    const indent = (lines()[i] ?? "").search(/\S/);
    const block: string[] = [];
    for (const l of lines().slice(i + 1)) {
      if (l.trim() !== "" && l.search(/\S/) <= indent && l.trimStart().startsWith("- ")) break;
      block.push(l);
    }
    expect(block.join("\n")).toMatch(/persist-credentials:\s*false/);
  });

  it("@req REQ-HARN-004 uses Node 22, npm ci and the gate", () => {
    expect(text()).toMatch(/node-version:\s*["']?22/);
    expect(text()).toMatch(/run:\s*npm ci\b/);
    expect(text()).toMatch(/run:\s*node scripts\/gate\.mjs\b/);
  });
});

describe("Claude Code settings", () => {
  const denyRead = ["Read(./.env)", "Read(./.env.*)", "Read(~/.ssh/**)", "Read(./**/*.pem)"];
  const denyBash = [
    "Bash(git push --force*)",
    "Bash(git push * --force*)",
    "Bash(git push -f*)",
    "Bash(git push * -f*)",
    "Bash(git reset --hard*)",
    "Bash(rm -rf *)",
    "Bash(rm -fr *)",
  ];
  const denyEdit = [
    "Edit(./.claude/settings.json)",
    "Edit(./.claude/settings.local.json)",
    "Edit(./.githooks/**)",
    "Edit(./scripts/gate.mjs)",
    "Edit(./gate.steps.json)",
    "Edit(./scripts/hooks/**)",
    "Edit(./.github/workflows/**)",
    "Edit(./package.json)",
    "Edit(./tsconfig.json)",
    "Edit(./scripts/check-level.mjs)",
    "Edit(./scripts/check-traceability.mjs)",
    "Edit(./.npmrc)",
    "Edit(./vitest.config.*)",
    "Edit(./vite.config.*)",
  ];

  it("@req REQ-HARN-006 denies reads of secrets and the destructive commands", () => {
    const deny: string[] = settings().permissions?.deny ?? [];
    for (const rule of [...denyRead, ...denyBash]) expect(deny, rule).toContain(rule);
  });

  it("@req REQ-HARN-010 denies edits to every harness file", () => {
    const deny: string[] = settings().permissions?.deny ?? [];
    for (const rule of denyEdit) expect(deny, rule).toContain(rule);
  });

  const allowed = [
    "Bash(npm test)",
    "Bash(npm run typecheck)",
    "Bash(npm run check:level *)",
    "Bash(npm run check:trace *)",
    "Bash(npm run gate)",
    "Bash(node scripts/gate.mjs)",
    "Bash(node scripts/review-scope.mjs *)",
    "Bash(node scripts/review-gate.mjs)",
  ];

  it("@req REQ-HARN-011 allows only the named commands and is not in a bypass mode", () => {
    const perms = settings().permissions ?? {};
    const allow: string[] = perms.allow ?? [];
    expect(allow.length).toBeGreaterThan(0);
    for (const rule of allow) expect(allowed, rule).toContain(rule);
    expect(allow).not.toContain("Bash");
    expect(allow).not.toContain("Bash(*)");
    expect(perms.defaultMode).not.toBe("bypassPermissions");
  });

  type Hook = { type: string; command: string; timeout?: number };
  const hooksFor = (event: string, matcher?: string): Hook[] =>
    ((settings().hooks?.[event] ?? []) as Array<{ matcher?: string; hooks: Hook[] }>)
      .filter((g) => matcher === undefined || g.matcher === matcher)
      .flatMap((g) => g.hooks);

  const registrations: Array<[string, string | undefined, string, (t: number) => boolean, string]> = [
    ["PreToolUse", "Bash", "guard-bash.mjs", (t) => t <= 30, "at most 30"],
    ["PostToolUse", "Edit|Write", "post-edit.mjs", (t) => t >= 120, "at least 120"],
    ["Stop", undefined, "stop-gate.mjs", (t) => t >= 600, "at least 600"],
  ];
  for (const [event, matcher, script, timeoutOk, bound] of registrations) {
    it(`@req REQ-HARN-011 registers ${script} on ${event} from the project root with a timeout (${bound})`, () => {
      const hook = hooksFor(event, matcher).find((h) => h.command.includes(script));
      expect(hook, `${event} hook for ${script}`).toBeDefined();
      expect(hook?.type).toBe("command");
      expect(hook?.command.startsWith('node "$CLAUDE_PROJECT_DIR"/scripts/hooks/')).toBe(true);
      expect(typeof hook?.timeout).toBe("number");
      expect(timeoutOk(hook?.timeout as number)).toBe(true);
    });
  }
});
