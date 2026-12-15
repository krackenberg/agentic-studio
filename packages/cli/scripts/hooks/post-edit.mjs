#!/usr/bin/env node
// Run the configured preset check in the context of the edited file.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfigOrExit } from "../lib/config.mjs";

const TAIL_LINES = 40;
const TAIL_CHARS = 4000;

/** The project root: CLAUDE_PROJECT_DIR when Claude Code sets it, otherwise the current directory. */
const projectRoot = () => resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());

async function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  const path = payload?.tool_input?.file_path;
  if (typeof path !== "string" || !/\.(ts|mts|cts|py|go|cs|java|kt)$/.test(path)) return 0;
  if (/(^|[\\/])node_modules[\\/]/.test(path)) return 0;

  const root = projectRoot();
  let command;
  let cwd = root;
  if (path.endsWith(".py")) {
    if (loadConfigOrExit(root).preset !== "python") return 0;
    command = ["python", "-m", "mypy", "--strict", resolve(root, path)];
  } else if (/\.(go|cs|java|kt)$/.test(path)) {
    const config = loadConfigOrExit(root);
    if (!["go", "jvm", "dotnet"].includes(config.preset)) return 0;
    const { postEdit } = await import(`../${config.preset}-preset.mjs`);
    const check = postEdit(root, resolve(root, path));
    if (!check) return 0;
    command = check.command;
    cwd = check.cwd ?? root;
  } else {
    try {
      command = JSON.parse(readFileSync(join(root, "gate.steps.json"), "utf8")).find((s) => s?.name === "typecheck")?.command;
    } catch {
      return 0;
    }
  }
  if (!Array.isArray(command) || command.length === 0) return 0;

  const [cmd, ...args] = command;
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 110_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 0) return 0;
  const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n");
  const why = r.error ? `\n(${r.error.message})` : r.signal ? `\n(killed by ${r.signal})` : "";
  console.error(`typecheck failed after editing ${path}:${why}\n${lines.slice(-TAIL_LINES).join("\n").slice(-TAIL_CHARS)}`);
  return 2;
}

process.exit(await main());
