import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanEnv, put, scratch } from "./harness-helpers";

const CHECK = resolve("scripts/check-level.mjs");
const LIBS = ["env", "git", "glob", "ledger", "lock", "loop", "proc", "publish", "result", "task", "text"];
const CONFIG = {
  worktreeRoot: "../w",
  worker: { model: "a", command: ["claude", "-p"] },
  review: { model: "b", command: ["node", "review.mjs"] },
};
const LOCKS = [
  "Edit(./scripts/dispatch.mjs)",
  "Edit(./scripts/lib/**)",
  "Edit(./dispatch.config.json)",
  "Edit(./.claude/worker-settings.json)",
  "Edit(./factory.config.json)",
  "Edit(./node_modules/**)",
];

/** A directory holding every piece Level 7 asks for, using the real task module so task validation is real. */
function complete(): string {
  const dir = scratch(["scripts/dispatch.mjs", ...LIBS.map((m) => `scripts/lib/${m}.mjs`)]);
  put(dir, "dispatch.config.json", JSON.stringify(CONFIG));
  put(dir, ".claude/worker-settings.json", JSON.stringify({ permissions: { deny: ["Bash(git push*)", "Bash(gh *)"] } }));
  put(dir, ".claude/settings.json", JSON.stringify({ permissions: { deny: LOCKS } }));
  put(dir, "package.json", JSON.stringify({ scripts: { dispatch: "node scripts/dispatch.mjs" } }));
  put(dir, ".gitignore", ".agent/\n");
  put(dir, "templates/TASK.md", "---\nid: x\nrequirements: []\nallowedPaths: []\n---\n# Task\n");
  put(dir, "docs/background-agents.md", "# Background agents\n");
  put(dir, "AGENTS.md", "# AGENTS\n13. The dispatcher publishes.\n");
  put(dir, "specs/demo/REQUIREMENTS.md", "## REQ-DEMO-001 first   [confirmed]\n");
  put(dir, "tasks/t1.md", '---\nid: t1\nrequirements: ["REQ-DEMO-001"]\nallowedPaths: ["src/**"]\n---\nDo it.\n');
  return dir;
}

const L7 = {
  files: "dispatcher, modules and config exist and the models differ",
  profile: "worker permission profile denies publishing and the main settings lock the dispatcher",
  pkg: "package.json defines dispatch and .agent/ is gitignored",
  tasks: "every file in tasks/ passes the dispatcher's own validation",
  docs: "task template, background-agents docs and the AGENTS.md rule exist",
} as const;

function level7(dir: string): Map<string, boolean> {
  const r = spawnSync("node", [CHECK, "7"], { cwd: dir, encoding: "utf8", env: cleanEnv() });
  const out = new Map<string, boolean>();
  for (const line of r.stdout.split("\n")) {
    const m = line.match(/^(PASS|FAIL)\s+L7\s+(.+)$/);
    if (m?.[1] && m[2]) out.set(m[2].trim(), m[1] === "PASS");
  }
  return out;
}

function expectOnlyFailing(results: Map<string, boolean>, failing: string) {
  expect([...results.keys()].sort()).toEqual(Object.values(L7).sort());
  for (const [name, passed] of results) expect(passed, name).toBe(name !== failing);
}

describe("check-level 7", () => {
  it("passes every Level 7 check on a complete setup", { timeout: 30000 }, () => {
    const results = level7(complete());
    expect([...results.keys()].sort()).toEqual(Object.values(L7).sort());
    for (const [name, passed] of results) expect(passed, name).toBe(true);
  });

  const breakages: Array<[string, string, (dir: string) => void]> = [
    ["a missing dispatcher module", L7.files, (d) => rmSync(join(d, "scripts/lib/proc.mjs"))],
    ["a missing config", L7.files, (d) => rmSync(join(d, "dispatch.config.json"))],
    ["equal model labels", L7.files, (d) => put(d, "dispatch.config.json", JSON.stringify({ ...CONFIG, review: { ...CONFIG.review, model: "a" } }))],
    ["a review command that is not an argument vector", L7.files, (d) => put(d, "dispatch.config.json", JSON.stringify({ ...CONFIG, review: { model: "b", command: "node x" } }))],
    ["a missing worker profile", L7.profile, (d) => rmSync(join(d, ".claude/worker-settings.json"))],
    ["a worker profile that allows gh", L7.profile, (d) => put(d, ".claude/worker-settings.json", JSON.stringify({ permissions: { deny: ["Bash(git push*)"] } }))],
    ["main settings that do not lock the dispatcher", L7.profile, (d) => put(d, ".claude/settings.json", JSON.stringify({ permissions: { deny: LOCKS.slice(1) } }))],
    ["no dispatch script", L7.pkg, (d) => put(d, "package.json", JSON.stringify({ scripts: {} }))],
    ["an ungitignored .agent/", L7.pkg, (d) => put(d, ".gitignore", "node_modules/\n")],
    ["a task with no allowedPaths", L7.tasks, (d) => put(d, "tasks/t1.md", '---\nid: t1\nrequirements: ["REQ-DEMO-001"]\n---\nDo it.\n')],
    ["a task naming an unknown requirement", L7.tasks, (d) => put(d, "tasks/t1.md", '---\nid: t1\nrequirements: ["REQ-NOPE-001"]\nallowedPaths: ["src/**"]\n---\nDo it.\n')],
    ["a template without the front matter", L7.docs, (d) => put(d, "templates/TASK.md", "# Task\n")],
    ["missing background-agents docs", L7.docs, (d) => rmSync(join(d, "docs/background-agents.md"))],
    ["an AGENTS.md without the dispatcher rule", L7.docs, (d) => put(d, "AGENTS.md", "# AGENTS\n")],
    ["an AGENTS.md over 100 lines", L7.docs, (d) => writeFileSync(join(d, "AGENTS.md"), `${"dispatcher\n".repeat(101)}`)],
  ];
  for (const [label, check, breakIt] of breakages) {
    it(`fails only "${check.slice(0, 30)}…" with ${label}`, { timeout: 30000 }, () => {
      const dir = complete();
      breakIt(dir);
      expectOnlyFailing(level7(dir), check);
    });
  }

  it("accepts a repository with no tasks yet", { timeout: 30000 }, () => {
    const dir = complete();
    rmSync(join(dir, "tasks"), { recursive: true });
    const results = [...level7(dir)];
    expect(results.length).toBeGreaterThan(0);
    for (const [name, passed] of results) expect(passed, name).toBe(true);
  });
});
