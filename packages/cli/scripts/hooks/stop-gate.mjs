#!/usr/bin/env node
// Claude Code Stop hook: do not let a turn end while the gate is red.
// Exit 2 makes the agent keep working. stop_hook_active === true means this hook already blocked once in this chain, so it
// lets the turn end instead of looping. Bad input exits 0: a broken hook must not trap a session (pre-commit and CI still enforce).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let payload;
try {
  payload = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0);
}
if (payload && payload.stop_hook_active === true) process.exit(0);

// A dispatched worker is not gated here: the dispatcher runs the gate itself after the worker exits (REQ-BG-005).
if (process.env.DISPATCH_WORKER === "1") process.exit(0);

const gate = fileURLToPath(new URL("../gate.mjs", import.meta.url));
const r = spawnSync("node", [gate], { cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (r.status === 0) process.exit(0);

console.error(`The gate is red. Fix it before finishing.\n${r.stderr || r.error?.message || ""}`);
process.exit(2);
