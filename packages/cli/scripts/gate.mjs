#!/usr/bin/env node
// The gate: runs every step in gate.steps.json in order and stops at the first failure.
// One definition shared by the pre-commit hook, CI and the Stop hook (see docs/harness.md).
// Usage: node scripts/gate.mjs        Exit 0 only if every step passed.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";

const STEPS_FILE = "gate.steps.json";
const MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;
const TAIL_LINES = 40;
const TAIL_CHARS = 4000;

class ConfigError extends Error {}

function loadSteps() {
  let raw;
  try {
    raw = readFileSync(STEPS_FILE, "utf8");
  } catch (e) {
    throw new ConfigError(`${STEPS_FILE} cannot be read (${e.code ?? e.message})`);
  }
  let steps;
  try {
    steps = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${STEPS_FILE} is not valid JSON`);
  }
  if (!Array.isArray(steps) || steps.length === 0) throw new ConfigError(`${STEPS_FILE} must be a non-empty array`);
  const seen = new Set();
  for (const [i, s] of steps.entries()) {
    const where = `${STEPS_FILE} entry ${i}`;
    if (!s || typeof s !== "object" || Array.isArray(s)) throw new ConfigError(`${where} must be an object`);
    if (typeof s.name !== "string" || s.name === "") throw new ConfigError(`${where} needs a non-empty "name"`);
    if (!Array.isArray(s.command) || s.command.length === 0 || !s.command.every((c) => typeof c === "string")) {
      throw new ConfigError(`${where} ("${s.name}") needs "command" as a non-empty array of strings`);
    }
    if (s.timeoutSeconds !== undefined && !(Number.isFinite(s.timeoutSeconds) && s.timeoutSeconds > 0)) {
      throw new ConfigError(`${where} ("${s.name}") has an invalid "timeoutSeconds"`);
    }
    if (seen.has(s.name)) throw new ConfigError(`${STEPS_FILE} has a duplicate step name "${s.name}"`);
    seen.add(s.name);
  }
  return steps;
}

function tail(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-TAIL_LINES).join("\n").slice(-TAIL_CHARS);
}

/** Runs one step. Returns null on success or { reason, output } on failure. */
function runStep(step) {
  const seconds = step.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  const [cmd, ...args] = step.command;
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: seconds * 1000,
    killSignal: "SIGKILL",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HARNESS_GATE_ACTIVE: "1" },
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.error) {
    const code = r.error.code;
    if (code === "ETIMEDOUT") return { reason: `timed out after ${seconds}s`, output };
    if (code === "ENOBUFS") return { reason: "output exceeded the 64 MB buffer", output };
    return { reason: `could not start (${r.error.message})`, output };
  }
  if (r.signal) return { reason: `killed by signal ${r.signal}`, output };
  if (r.status !== 0) return { reason: `exited ${r.status}`, output };
  return null;
}

function log(entry) {
  try {
    mkdirSync(".harness", { recursive: true });
    appendFileSync(".harness/log.jsonl", `${JSON.stringify(entry)}\n`);
  } catch {
    // Logging must never change the gate's result.
  }
}

if (process.env.HARNESS_GATE_ACTIVE !== undefined) {
  console.error("gate: refusing to start inside another gate run (HARNESS_GATE_ACTIVE is set)");
  process.exit(1);
}

const started = Date.now();
const done = [];
let failure = null;
try {
  for (const step of loadSteps()) {
    const t0 = Date.now();
    const result = runStep(step);
    done.push({ name: step.name, ok: result === null, durationMs: Date.now() - t0 });
    if (result) {
      failure = `gate: step "${step.name}" failed (${result.reason})\n${tail(result.output)}`;
      break;
    }
    console.log(`PASS  ${step.name} (${done.at(-1).durationMs} ms)`);
  }
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  failure = `gate: ${e.message}`;
}

log({ ts: new Date().toISOString(), ok: failure === null, durationMs: Date.now() - started, steps: done });
if (failure) {
  console.error(failure);
  process.exit(1);
}
