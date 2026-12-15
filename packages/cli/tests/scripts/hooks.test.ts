import { closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { exitIfFile, marker, put, run, scratch, step, writeSteps } from "./harness-helpers";

const GUARD = "scripts/hooks/guard-bash.mjs";
const STOP = "scripts/hooks/stop-gate.mjs";
const POST = "scripts/hooks/post-edit.mjs";
const postFiles = [POST, "scripts/lib/config.mjs"];

const bashPayload = (command: unknown) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

describe("guard-bash", () => {
  let dir = "";
  beforeAll(() => {
    dir = scratch([GUARD]);
  });
  const guard = (input: string) => run(dir, GUARD, { input });

  const blocked: Array<[string, RegExp]> = [
    ["git commit --no-verify -m x", /no-verify/i],
    ["git commit --no-verif -m x", /no-verify/i],
    ["git commit --no-v -m x", /no-verify/i],
    ["git push --no-verify", /no-verify/i],
    ["git -C sub commit --no-verify -m x", /no-verify/i],
    ["git commit -n -m x", /no-verify/i],
    ["git commit -an -m x", /no-verify/i],
    ["git commit -m x -n", /no-verify/i],
    ["git config core.hooksPath /dev/null", /hookspath/i],
    ["git config core.hookspath x", /hookspath/i],
    ["git -c core.hooksPath=/dev/null commit -m x", /hookspath/i],
    ['git -c "core.hooksPath=/dev/null" commit -m x', /hookspath/i],
    ["git --config-env=core.hooksPath=VAR commit -m x", /hookspath/i],
    ["GIT_CONFIG_COUNT=1 git commit -m x", /hookspath|GIT_CONFIG/i],
    ["GIT_CONFIG_PARAMETERS=\"'core.hookspath=x'\" git commit -m x", /hookspath|GIT_CONFIG/i],
    ["git commit -m x; git tag v1", /tag/i],
    ["git commit -m x || git tag v1", /tag/i],
    ["git commit -m x | git tag v1", /tag/i],
    ["git commit -m x & git tag v1", /tag/i],
    ["git commit -m x\ngit tag v1", /tag/i],
    ["git commit -m x && git add . ; git tag v1", /tag/i],
    ["git commit -m x && true || git tag v1", /tag/i],
    // subcommand found behind global options that take a value
    ["git -C sub commit -n -m x", /no-verify/i],
    ["git -c user.name=x commit -an -m x", /no-verify/i],
    ["git --attr-source HEAD commit -n -m x", /no-verify/i],
    ["git -C sub commit -m x; git tag v1", /tag/i],
    // a quoted value is never a flag: these tags are still created
    ['git commit -m x; git tag -a v1 -m "-l"', /tag/i],
    ['git commit -m x; git tag -m "-l" v1', /tag/i],
    ['git commit -m x; git tag -m -d v1', /tag/i],
    // core.hooksPath: only a read before the key is allowed
    ["git config core.hooksPath -l", /hookspath/i],
    ["git config core.hooksPath /dev/null --get", /hookspath/i],
    ["git config --global core.hooksPath /x", /hookspath/i],
    ["git config --unset core.hooksPath", /hookspath/i],
    // wrappers and shell keywords in front of git
    ["(git commit --no-verify -m x)", /no-verify/i],
    ["{ git commit -n; }", /no-verify/i],
    ["env git commit --no-verify -m x", /no-verify/i],
    ["env -i FOO=1 git commit -n", /no-verify/i],
    ["time git commit -n -m x", /no-verify/i],
    ["env -u FOO git commit -n", /no-verify/i],
    ["env -C /tmp git commit -n", /no-verify/i],
    ["env -u FOO git config core.hooksPath /x", /hookspath/i],
    ["nohup git commit -n", /no-verify/i],
    ["exec git commit -n", /no-verify/i],
    ["builtin git commit -n", /no-verify/i],
    ["sudo git commit -n", /no-verify/i],
    ["nice git commit -n", /no-verify/i],
    ["while true; do git commit -n; done", /no-verify/i],
    ["if false; then true; else git commit -n; fi", /no-verify/i],
    ["git commit -m x \"-n\"", /no-verify/i],
    ['git commit "--no-verify"', /no-verify/i],
    ["git commit -m x; git tag -n v1", /tag/i],
    ["echo $((1<<true ))\ngit commit --no-verify -m x\ntrue", /no-verify/i],
    ["git commit $'--no-verify'", /quoting/i],
    ["git commit {-a,--no-verify}", /quoting/i],
    ['git commit "--no-\\\nverify"', /no-verify/i],
    ["GIT_CONFIG_COUNT+=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git commit -m x", /hookspath/i],
    ["git config unset core.hooksPath", /hookspath/i],
    ["git config --comment -l core.hooksPath /dev/null", /hookspath/i],
    ["git 2>/dev/null commit -n -m x", /no-verify/i],
    ["git commit -m x; git >/dev/null tag v1", /tag/i],
    [">/dev/null git commit -n", /no-verify/i],
    ["! git commit -m x && git tag v1", /tag/i],
    ["git -c alias.ci='commit --no-verify' ci -m x", /alias/i],
    ["git config alias.ci 'commit -n'", /alias/i],
    ['git commit -m ">x" --no-verify', /no-verify/i],
    ["xargs git commit -n", /no-verify/i],
    ["xargs git config core.hooksPath /x", /hookspath/i],
    ["command git commit -n", /no-verify/i],
    ["! git commit -n", /no-verify/i],
    ["if true; then git commit --no-verify -m x; fi", /no-verify/i],
    ["xargs git commit --no-verify", /no-verify/i],
    // text after a heredoc that bash would still run
    ["echo $((1<<2))\ngit commit --no-verify -m x", /no-verify/i],
    ["git commit -F - <<'EOF'\nmsg\ngit commit --no-verify", /no-verify/i],
    ["git commit -F - <<\"E O F\"\nbody\nE O F\ngit commit -n", /no-verify/i],
    ["git commit -F - <<'EOF'\nmsg\nEOF\ngit tag v1", /tag/i],
  ];
  for (const [cmd, rule] of blocked) {
    it(`@req REQ-HARN-005 blocks ${JSON.stringify(cmd)}`, () => {
      const r = guard(bashPayload(cmd));
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(rule);
    });
  }

  const heredocInQuotes = "git commit -m \"$(cat <<'EOF'\nfix: tag rule, git tag v1\n\nbody mentions --no-verify and -n\nEOF\n)\"";
  const bareHeredoc = "git commit -F - <<'EOF'\nmessage with git tag v1 and --no-verify\nEOF";
  const allowed = [
    'git commit -m "docs on --no-verify"',
    'git commit -m "x -n"',
    'git commit -m "note"',
    heredocInQuotes,
    bareHeredoc,
    "git commit -m x && git tag v1",
    "git commit -m x 2>&1 && git tag v1",
    "git commit -m x &>/dev/null && git tag v1",
    "git tag",
    "git commit -m x 2>&1 && git tag v1",
    "echo $((1<<2))\ngit status",
    "git status > out.txt",
    "git commit -m x; git tag",
    "git commit -m x; git tag -l",
    "git commit -m x || git tag -d v1",
    "git commit -m x; git tag --verify v1",
    'git commit -m x; git tag --list "v*"',
    "git tag -l",
    'git tag --list "v*"',
    "git tag -d v1",
    "git tag -v v1",
    "git tag --delete v1",
    "git tag --verify v1",
    "git tag v1 && git commit -m x",
    "git -C sub commit -m x && git tag v1",
    "git commit -m -n",
    'git commit -m "a; git tag v1"',
    "git log -n 3",
    "git commit --amend --no-edit -m x",
    "git merge --no-ff topic",
    "git config --get core.hooksPath",
    "git config core.hooksPath",
    "git commit -F - <<'EOF'\ngit tag v1\ngit commit --no-verify\nEOF",
    "git commit -F - <<-EOF\n\tgit tag v1\n\tEOF",
    "git status",
    "git log --oneline -3",
    "npm test",
  ];
  for (const cmd of allowed) {
    it(`@req REQ-HARN-005 allows ${JSON.stringify(cmd)}`, () => {
      const r = guard(bashPayload(cmd));
      expect(r.code, r.stderr).toBe(0);
    });
  }

  it("@req REQ-HARN-005 ignores tools other than Bash", () => {
    const payload = JSON.stringify({ tool_name: "Edit", tool_input: { file_path: "x", command: "git commit --no-verify" } });
    expect(guard(payload).code).toBe(0);
  });

  const malformed: Array<[string, string]> = [
    ["empty stdin", ""],
    ["not JSON", "not json"],
    ["null", "null"],
    ["an array", "[]"],
    ["a number", "42"],
    ["an empty object", "{}"],
    ["no tool_name", JSON.stringify({ tool_input: { command: "ls" } })],
    ["no tool_input", JSON.stringify({ tool_name: "Bash" })],
    ["no command", JSON.stringify({ tool_name: "Bash", tool_input: {} })],
    ["a numeric command", bashPayload(42)],
    ["an empty command", bashPayload("")],
  ];
  for (const [label, input] of malformed) {
    it(`@req REQ-HARN-005 fails closed on ${label}`, () => {
      const r = guard(input);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("malformed-input");
    });
  }

  it("@req REQ-HARN-005 fails closed when stdin cannot be read", () => {
    const fd = openSync(scratch(), "r"); // reading a directory fails with EISDIR
    try {
      const r = run(dir, GUARD, { stdio: [fd, "pipe", "pipe"] });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("malformed-input");
    } finally {
      closeSync(fd);
    }
  });

  it("@req REQ-HARN-005 fails closed on an unexpected error inside the guard", () => {
    // A preload makes RegExp.test throw, which happens inside the inspection of a perfectly valid command.
    const boom = put(dir, "boom.cjs", "RegExp.prototype.test = function () { throw new Error('boom'); };\n");
    const r = run(dir, GUARD, { input: bashPayload("git status"), env: { NODE_OPTIONS: `--require ${boom}` } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("internal-error");
  });
});

describe("stop-gate", () => {
  function stopDir(failing: boolean) {
    const dir = scratch(["scripts/gate.mjs", STOP]);
    writeSteps(dir, [step("flagcheck", `${marker("gate-ran")}; ${exitIfFile("fail.flag")}`)]);
    if (failing) put(dir, "fail.flag", "");
    return dir;
  }
  const stop = (dir: string, payload: unknown) =>
    run(dir, STOP, { input: typeof payload === "string" ? payload : JSON.stringify(payload) });

  it("@req REQ-HARN-007 exits 2 and names the failing step when the gate is red", () => {
    const dir = stopDir(true);
    const r = stop(dir, { hook_event_name: "Stop", stop_hook_active: false });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("flagcheck");
  });

  it("@req REQ-HARN-007 exits 0 when the gate is green", () => {
    const dir = stopDir(false);
    expect(stop(dir, { hook_event_name: "Stop" }).code).toBe(0);
    expect(existsSync(join(dir, "gate-ran"))).toBe(true);
  });

  it("@req REQ-HARN-007 does not run the gate when stop_hook_active is true", () => {
    const dir = stopDir(true);
    expect(stop(dir, { stop_hook_active: true }).code).toBe(0);
    expect(existsSync(join(dir, "gate-ran"))).toBe(false);
  });

  it("@req REQ-HARN-007 treats a stop_hook_active that is not exactly true as false", () => {
    const dir = stopDir(true);
    expect(stop(dir, { stop_hook_active: "yes" }).code).toBe(2);
  });

  it("@req REQ-HARN-011 runs the gate in CLAUDE_PROJECT_DIR from any working directory", () => {
    const project = stopDir(true);
    const elsewhere = scratch();
    const r = run(elsewhere, join(project, STOP), { input: "{}", env: { CLAUDE_PROJECT_DIR: project } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("flagcheck");
  });

  it("@req REQ-HARN-007 does not run the gate inside a dispatched worker (DISPATCH_WORKER=1)", () => {
    const dir = stopDir(true);
    const r = run(dir, STOP, { input: JSON.stringify({ hook_event_name: "Stop" }), env: { DISPATCH_WORKER: "1" } });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, "gate-ran"))).toBe(false);
  });

  it("@req REQ-HARN-007 still gates when DISPATCH_WORKER is anything but exactly 1", () => {
    const dir = stopDir(true);
    const r = run(dir, STOP, { input: JSON.stringify({ hook_event_name: "Stop" }), env: { DISPATCH_WORKER: "yes" } });
    expect(r.code).toBe(2);
    expect(existsSync(join(dir, "gate-ran"))).toBe(true);
  });

  it("@req REQ-HARN-007 exits 0 on invalid JSON so a broken hook cannot trap the session", () => {
    const dir = stopDir(true);
    expect(stop(dir, "not json").code).toBe(0);
    expect(existsSync(join(dir, "gate-ran"))).toBe(false);
  });
});

describe("post-edit", () => {
  function editDir(failing: boolean) {
    const dir = scratch(postFiles);
    writeSteps(dir, [
      step("typecheck", `${marker("tc-ran")}; if (require('fs').existsSync('tc-fail')) { console.error('type error!'); process.exitCode = 1 }`),
    ]);
    if (failing) put(dir, "tc-fail", "");
    return dir;
  }
  const edit = (dir: string, path: string | null) =>
    run(dir, POST, {
      input: JSON.stringify({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: path === null ? {} : { file_path: path } }),
    });

  it("@req REQ-HARN-009 the factory’s gate configuration gives immediate TypeScript edit feedback", () => {
    const dir = scratch([...postFiles, "gate.steps.json"]);
    put(dir, "package.json", JSON.stringify({ scripts: { typecheck: "node check.cjs" } }));
    put(dir, "check.cjs", "console.error('root typecheck ran'); process.exitCode = 1;");
    const result = edit(dir, "edited.ts");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("root typecheck ran");
  });

  it("@req REQ-HARN-009 exits 2 with the typecheck output when a .ts edit breaks the types", () => {
    const dir = editDir(true);
    const r = edit(dir, "src/a.ts");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("type error!");
  });

  it("@req REQ-HARN-009 exits 0 when a .ts edit typechecks", () => {
    const dir = editDir(false);
    expect(edit(dir, "src/a.ts").code).toBe(0);
    expect(existsSync(join(dir, "tc-ran"))).toBe(true);
  });

  for (const path of ["src/types.d.ts", "src/a.mts", "src/a.cts"]) {
    it(`@req REQ-HARN-009 treats ${path} as TypeScript`, () => {
      const dir = editDir(true);
      expect(edit(dir, path).code).toBe(2);
    });
  }

  for (const [label, path] of [
    ["a markdown file", "docs/x.md"],
    ["a .tsx file", "src/a.tsx"],
    ["a file under node_modules", "node_modules/pkg/x.ts"],
    ["a payload with no path", null],
  ] as const) {
    it(`@req REQ-HARN-009 runs nothing for ${label}`, () => {
      const dir = editDir(true);
      expect(edit(dir, path).code).toBe(0);
      expect(existsSync(join(dir, "tc-ran"))).toBe(false);
    });
  }

  it("@req REQ-HARN-009 exits 0 and runs nothing on invalid JSON", () => {
    const dir = editDir(true);
    expect(run(dir, POST, { input: "not json" }).code).toBe(0);
    expect(existsSync(join(dir, "tc-ran"))).toBe(false);
  });

  it("@req REQ-HARN-009 skips node_modules by directory, not by lookalike name", () => {
    const dir = editDir(true);
    expect(edit(dir, `${dir}/node_modules/pkg/x.ts`).code).toBe(0);
    expect(existsSync(join(dir, "tc-ran"))).toBe(false);
    expect(edit(dir, "src/node_modules_utils/a.ts").code).toBe(2);
  });

  it("@req REQ-HARN-009 exits 0 when there is no steps file or no typecheck step", () => {
    const none = scratch(postFiles);
    expect(edit(none, "src/a.ts").code).toBe(0);
    const noStep = scratch(postFiles);
    writeSteps(noStep, [step("lint", marker("lint-ran"))]);
    expect(edit(noStep, "src/a.ts").code).toBe(0);
    expect(existsSync(join(noStep, "lint-ran"))).toBe(false);
  });

  it("@req REQ-HARN-009 reports a typecheck command that cannot start as a failure, with the cause", () => {
    const dir = scratch(postFiles);
    writeSteps(dir, [{ name: "typecheck", command: ["definitely-not-a-command-xyz"] }]);
    const r = edit(dir, "src/a.ts");
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/ENOENT|definitely-not-a-command-xyz/);
  });

  it("@req REQ-HARN-009 cuts the output to the last 40 lines and 4000 characters", () => {
    const dir = scratch(postFiles);
    writeSteps(dir, [step("typecheck", "for (let i = 0; i < 200; i++) console.error('line' + i + ' ' + 'x'.repeat(200)); process.exitCode = 1")]);
    const r = edit(dir, "src/a.ts");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("line199");
    expect(r.stderr).not.toContain("line100 ");
    expect(r.stderr.length).toBeLessThan(4300);
  });

  it("@req REQ-HARN-011 finds the steps file through CLAUDE_PROJECT_DIR from any working directory", () => {
    const project = editDir(true);
    const elsewhere = scratch();
    const r = run(elsewhere, join(project, POST), {
      input: JSON.stringify({ tool_input: { file_path: "src/a.ts" } }),
      env: { CLAUDE_PROJECT_DIR: project },
    });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("type error!");
  });
});
