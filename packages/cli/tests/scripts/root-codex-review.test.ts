import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, it } from "vitest";
import { ROOT, put, scratch } from "./harness-helpers";

it.each(["PASS", "FINDINGS", "missing"])("the root Codex adapter independently reviews a documentation task (%s)", verdict => {
  const cwd = scratch();
  put(cwd, ".review/scope.json", JSON.stringify({ files: ["docs/guide.md"], reviewers: [] }));
  put(cwd, ".review/results/.keep", "");
  put(cwd, ".claude/agents/review-requirements.md", "Check requirements");
  put(cwd, "codex", `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync('invocation.json', JSON.stringify(args));
if (process.env.REPORT !== 'missing')
  fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify({ findings: process.env.REPORT === 'PASS' ? [] : [{
    ruleId: 'wrong-command', title: 'wrong command', description: 'd', severity: 'high', confidence: 0.9,
    file: 'docs/guide.md', line: null, recommendation: 'fix it', evidence: 'npm run nope' }] }));
`);
  chmodSync(join(cwd, "codex"), 0o755);
  const result = spawnSync(process.execPath, [join(ROOT, "tools/codex-review.mjs")], {
    cwd, env: { ...process.env, PATH: cwd + delimiter + process.env.PATH, REPORT: verdict }, encoding: "utf8",
  });
  expect(result.status === 0).toBe(verdict === "PASS");
  expect(result.stdout).toContain({ PASS: "APPROVE", FINDINGS: "REQUEST_CHANGES", missing: "INCOMPLETE" }[verdict]);
  const args: unknown = JSON.parse(readFileSync(join(cwd, "invocation.json"), "utf8"));
  expect(args).toEqual(expect.arrayContaining(["read-only", "gpt-6.2-astra", "--ephemeral"]));
});

it("the root worker uses an ephemeral workspace-write Codex session and an independent review model", () => {
  const cfg = JSON.parse(readFileSync(join(ROOT, "dispatch.config.json"), "utf8")) as {
    worker: { model: string; command: string[]; inheritHome?: boolean }; review: { model: string }; workerEnv: string[];
  };
  expect(cfg.worker.command.join(" ")).toContain("codex exec --ignore-user-config --ephemeral --sandbox workspace-write --model " + cfg.worker.model);
  expect(cfg.review.model).not.toBe(cfg.worker.model);
  expect(cfg.worker.inheritHome).toBeFalsy();
  for (const key of ["CODEX_HOME", "GH_TOKEN", "GITHUB_TOKEN", "SSH_AUTH_SOCK"]) expect(cfg.workerEnv).not.toContain(key);
});
