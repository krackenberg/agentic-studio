import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterAll } from "vitest";

export const ROOT = resolve(".");
export const readReal = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/**
 * Environment for a scratch run. This suite runs inside the real gate, which can run inside the pre-commit hook:
 * - the gate's HARNESS_GATE_ACTIVE flag must be removed or every scratch gate would refuse to start;
 * - git exports GIT_INDEX_FILE, GIT_DIR and friends to hooks, and a scratch git call that inherited them would act on
 *   the real repository's index, so every GIT_* variable is removed and only the two config overrides are set.
 */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k !== "HARNESS_GATE_ACTIVE" && k !== "CLAUDE_PROJECT_DIR" && !k.startsWith("GIT_")) env[k] = v;
  }
  return { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra };
}

const made: string[] = [];
// 60 s, not vitest's 10 s default: removing a suite's scratch repos timed out once while a live dispatch run loaded the machine.
afterAll(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}, 60_000);

export function put(dir: string, rel: string, text: string, mode?: number): string {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  if (mode !== undefined) chmodSync(p, mode);
  return p;
}

/** A scratch directory holding copies of the given real files at the same relative paths. */
export function scratch(copy: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  made.push(dir);
  for (const rel of copy) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(ROOT, rel), dest);
  }
  return dir;
}

export interface Step {
  name: string;
  command: string[];
  timeoutSeconds?: number;
}

/** A gate step that runs a JavaScript snippet with node, with no shell involved. */
export const step = (name: string, js: string, extra: Partial<Step> = {}): Step => ({
  name,
  command: ["node", "-e", js],
  ...extra,
});

export const marker = (file: string) => `require('fs').writeFileSync(${JSON.stringify(file)}, '')`;
export const exitIfFile = (file: string) => `process.exit(require('fs').existsSync(${JSON.stringify(file)}) ? 1 : 0)`;
export const writeSteps = (dir: string, steps: unknown) =>
  put(dir, "gate.steps.json", typeof steps === "string" ? steps : JSON.stringify(steps));

export interface RunOptions {
  input?: string;
  env?: Record<string, string>;
  stdio?: Array<"pipe" | "ignore" | number>;
}

export function run(dir: string, script: string, opts: RunOptions = {}) {
  const r = spawnSync("node", [script], {
    cwd: dir,
    encoding: "utf8",
    input: opts.input,
    env: cleanEnv(opts.env),
    maxBuffer: 256 * 1024 * 1024,
    ...(opts.stdio ? { stdio: opts.stdio } : {}),
  });
  return { code: r.status, signal: r.signal, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
}

export function git(dir: string, ...args: string[]) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: cleanEnv() });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
}
