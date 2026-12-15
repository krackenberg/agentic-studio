// Runs one command as an argument vector (no shell) in its own process group, with a timeout.
// The whole group is killed on timeout and again when the command exits, so nothing it started outlives it.
import { spawn } from "node:child_process";

const MAX_OUTPUT = 8 * 1024 * 1024;
const active = new Set();

export function killGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

/** Kills every group started by run() that is still alive. Used when the dispatcher is interrupted. */
export function killAll() {
  for (const pid of active) killGroup(pid);
}

/**
 * @returns {Promise<{ code: number|null, signal: string|null, timedOut: boolean, error: string|null, stdout: string, stderr: string, output: string }>}
 */
export function run(argv, { cwd, env, input, timeoutMs } = {}) {
  return new Promise((resolve) => {
    const [cmd, ...args] = argv;
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, detached: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (e) {
      resolve({ code: null, signal: null, timedOut: false, error: String(e?.message ?? e), stdout: "", stderr: "", output: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    let output = "";
    const add = (kind) => (chunk) => {
      const text = chunk.toString("utf8");
      if (output.length < MAX_OUTPUT) output += text;
      if (kind === "out" && stdout.length < MAX_OUTPUT) stdout += text;
      if (kind === "err" && stderr.length < MAX_OUTPUT) stderr += text;
    };
    child.stdout?.on("data", add("out"));
    child.stderr?.on("data", add("err"));
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
    const pid = child.pid;
    if (pid) active.add(pid);
    let timedOut = false;
    let error = null;
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          if (pid) killGroup(pid);
        }, timeoutMs)
      : null;
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pid) {
        killGroup(pid);
        active.delete(pid);
      }
      // Give the output streams a moment to drain, then report.
      setTimeout(() => resolve({ code, signal, timedOut, error, stdout, stderr, output }), 50);
    };
    child.on("error", (e) => {
      error = String(e?.message ?? e);
      finish(null, null);
    });
    child.on("exit", (code, signal) => finish(code, signal));
  });
}
