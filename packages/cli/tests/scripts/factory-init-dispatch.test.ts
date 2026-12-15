import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { expect, it } from "vitest";
import { caseDir, checked, commit, fixture, git, read } from "./install-helpers";
import { put } from "./harness-helpers";

// 600 s: on a CI runner the full suite runs alongside the preset builds, and one dispatch run can take minutes.
it("@req REQ-INSTALL-002 fresh Level 7 runs the installed dispatcher with restricted workers", { timeout: 600_000 }, () => {
  const f = fixture();
  f.init(7);
  const profile = ".claude/worker-settings.json";
  const config = JSON.parse(read(f.dir, "dispatch.config.json"));
  expect(config.worker.model).toBeTruthy();
  expect(config.review.model).toBeTruthy();
  expect(config.worker.model).not.toBe(config.review.model);
  expect(config.worker.command).toContain("claude");
  expect(config.worker.command[config.worker.command.indexOf("--settings") + 1]).toBe(profile);
  expect(config.worker.command[config.worker.command.indexOf("--model") + 1]).toBe(config.worker.model);
  expect(config.review.command.join(" ")).toContain("--model " + config.review.model);
  expect(config.review.command.join(" ")).toContain("--settings " + profile);
  expect(config.review.prepare).toContain("review:scope");
  expect(config.review.command.join(" ")).toContain("review:gate");
  expect(config.worker.inheritHome).not.toBe(true);
  const outside = relative(f.dir, resolve(f.dir, config.worktreeRoot));
  expect(isAbsolute(outside) || outside.startsWith(`..${sep}`)).toBe(true);

  const primary = JSON.parse(read(f.dir, ".claude/settings.json"));
  const worker = JSON.parse(read(f.dir, profile));
  for (const path of ["factory.config.json", "dispatch.config.json", profile, "node_modules/**"]) {
    expect(primary.permissions.deny).toContain("Edit(./" + path + ")");
  }
  expect(worker.hooks).toEqual(primary.hooks);
  expect(worker.permissions.deny).toEqual(expect.arrayContaining([...primary.permissions.deny,
    "Bash(git push*)", "Bash(gh *)", "Bash(git remote*)", "Bash(git config*)", "Read(~/.config/gh/**)", "Edit(./tasks/**)"]));
  expect(git(f.dir, "check-ignore", ".agent/result.md")).toBe(".agent/result.md");
  expect(checked(f.local("npm", ["run", "-s", "dispatch", "--", "status"]))).toContain("no runs recorded");

  // Isolate sibling worktrees and install dependencies from the same loopback registry in the scratch HOME.
  put(f.dir, "dispatch.config.json", JSON.stringify({ ...config, worktreeRoot: caseDir() }));
  put(f.dir, ".npmrc", "registry=" + f.env.npm_config_registry + "\naudit=false\nfund=false\n");
  put(f.dir, "tasks/probe.md", ['---', 'id: probe', 'requirements: ["REQ-BOOT-001"]',
    'allowedPaths: ["docs/**"]', '---', 'Check the handoff.'].join("\n"));
  const base = commit(f.dir, "Level 7 worker fixture");

  // Exercise the real dispatcher, setup and task validation with a local stand-in for the model.
  const observed = join(f.tools, "observed.json");
  put(f.tools, "claude", `#!/usr/bin/env node
const fs = require("node:fs");
const env = process.env;
fs.writeFileSync(${JSON.stringify(observed)}, JSON.stringify({ args: process.argv.slice(2), home: env.HOME,
  worker: env.DISPATCH_WORKER, publishing: ["GH_TOKEN", "GITHUB_TOKEN", "SSH_AUTH_SOCK"].filter(k => k in env) }));
fs.appendFileSync("dispatch.config.json", "\\n");
fs.writeFileSync(".agent/result.md", "STATUS: done\\nSUMMARY: fixture change\\n");
`, 0o755);
  const deniedTask = read(f.dir, "tasks/probe.md").replace("id: probe", "id: denied").replace("docs/**", profile);
  put(f.dir, "tasks/denied.md", deniedTask);
  const refusal = f.cli(["dispatch", "run", "denied"]);
  expect(refusal.code).toBe(1);
  expect(refusal.stdout).toMatch(/refused.*protected path/);
  expect(existsSync(observed)).toBe(false);

  const result = f.cli(["dispatch", "run", "probe"], {
    GH_TOKEN: "fixture-gh", GITHUB_TOKEN: "fixture-github", SSH_AUTH_SOCK: "fixture-socket",
  });
  expect(result.code).toBe(1);
  expect(result.stdout, result.stderr + result.stdout).toMatch(/failed.*dispatch\.config\.json is a protected path/);
  const invocation = JSON.parse(read(f.tools, "observed.json"));
  expect(invocation).toMatchObject({ args: config.worker.command.slice(1), publishing: [], worker: "1" });
  expect(invocation.home).toEqual(expect.any(String));
  expect(invocation.home).not.toBe(f.env.HOME);
  expect(git(f.dir, "rev-parse", "HEAD")).toBe(base);
  expect(JSON.parse(read(f.tools, "prs.json"))).toEqual([]);
});
