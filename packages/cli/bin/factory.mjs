#!/usr/bin/env node
// The factory CLI: maps a subcommand to the script that implements it and runs it in the current directory (the project).
// Usage: factory <gate|check|trace|dispatch|review-scope|review-gate|init|upgrade> [args...]
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const COMMANDS = {
  gate: "gate.mjs",
  check: "check-level.mjs",
  trace: "check-traceability.mjs",
  dispatch: "dispatch.mjs",
  "review-scope": "review-scope.mjs",
  "review-gate": "review-gate.mjs",
  init: "init.mjs",
  upgrade: "upgrade.mjs",
};

const [name, ...rest] = process.argv.slice(2);
// "factory check --level 7" and "factory check 7" are the same.
const args = name === "check" && rest[0] === "--level" ? rest.slice(1) : rest;
if (!name || !Object.hasOwn(COMMANDS, name)) {
  console.error(`usage: factory <${Object.keys(COMMANDS).join("|")}> [args...]`);
  process.exit(2);
}

const script = fileURLToPath(new URL(`../scripts/${COMMANDS[name]}`, import.meta.url));
const child = spawn(process.execPath, [script, ...args], { stdio: "inherit" });
// The child shares the terminal's process group; forwarding covers a signal sent to this process alone (a supervisor).
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
child.on("error", (e) => {
  console.error(`factory: could not start ${COMMANDS[name]} (${e.message})`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }
  process.exit(code ?? 1);
});
