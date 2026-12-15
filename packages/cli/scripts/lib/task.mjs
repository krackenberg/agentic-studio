// Task files: tasks/<id>.md = front matter + body. A task that is not fully specified is refused (REQ-BG-001).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { covers, overlap, segments } from "./glob.mjs";

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const REQ_RE = /^REQ-[A-Z]+-[0-9]{3}$/;
const FIXED_PROTECTED = [".git", ".agent", ".claude", ".harness", "tasks", "dispatch.config.json", "factory.config.json", "scripts/dispatch.mjs", "scripts/lib", "scripts/review-gate.mjs", "scripts/review-scope.mjs"];

/** Fixed entries plus every Edit(...) deny of .claude/settings.json in the main checkout. */
export function protectedEntries(repo) {
  try {
    return parseProtectedEntries(readFileSync(join(repo, ".claude/settings.json"), "utf8"), false);
  } catch {
    return [...FIXED_PROTECTED];
  }
}

export function parseProtectedEntries(text, strict = true) {
  const entries = new Set(FIXED_PROTECTED);
  if (text !== null) {
    const settings = JSON.parse(text);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("expected a settings object");
    if (settings.permissions !== undefined && (!settings.permissions || typeof settings.permissions !== "object" || Array.isArray(settings.permissions))) {
      throw new Error("permissions must be an object");
    }
    const deny = settings.permissions?.deny;
    if (strict && deny !== undefined && (!Array.isArray(deny) || !deny.every(d => typeof d === "string"))) {
      throw new Error("permissions.deny must be an array of strings");
    }
    for (const d of deny ?? []) {
      const m = /^Edit\((.*)\)$/.exec(d);
      if (m) entries.add(m[1].replace(/^\.\//, ""));
    }
  }
  return [...entries];
}

export const isProtected = (entries, path) => entries.find((e) => covers(e, path));

export function addDefinedRequirements(ids, text) {
  for (const line of text.split("\n")) {
    const heading = /^#+\s+(REQ-[A-Z]+-[0-9]{3})\b/.exec(line);
    if (heading) ids.add(heading[1]);
  }
}

/** Requirement ids defined as headings in every REQUIREMENTS.md under specs. */
export function definedRequirements(repo) {
  const ids = new Set();
  const walk = (dir) => {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n === "REQUIREMENTS.md") {
        addDefinedRequirements(ids, readFileSync(p, "utf8"));
      }
    }
  };
  walk(join(repo, "specs"));
  return ids;
}

export function listTaskIds(repo) {
  const dir = join(repo, "tasks");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3)).sort();
}

function parseFrontMatter(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") throw new Error("it has no front matter (the file must start with a --- line)");
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error("its front matter is not closed with a --- line");
  const fm = {};
  for (const [i, line] of lines.slice(1, end).entries()) {
    if (line.trim() === "") continue;
    const m = /^([A-Za-z][A-Za-z0-9_]*):[ \t]*(.*)$/.exec(line);
    if (!m) throw new Error(`front matter line ${i + 2} is malformed ("${line.slice(0, 60)}")`);
    if (Object.hasOwn(fm, m[1])) throw new Error(`front matter has a duplicate key "${m[1]}"`);
    let value;
    try {
      value = JSON.parse(m[2]);
    } catch {
      value = m[2];
    }
    fm[m[1]] = value;
  }
  return { fm, body: lines.slice(end + 1).join("\n") };
}

function checkPattern(pattern, protectedList) {
  if (typeof pattern !== "string" || pattern === "") return "is not a non-empty string";
  if (pattern.startsWith("/") || /^[A-Za-z]:[\\/]/.test(pattern)) return "is absolute";
  if (segments(pattern).includes("..")) return 'contains ".."';
  if (segments(pattern)[0]?.includes("*")) return "has a wildcard in its first segment";
  const hit = protectedList.find((e) => overlap(pattern, e));
  if (hit) return `could match the protected path "${hit}"`;
  return null;
}

/** @returns {{ task: object } | { error: string }} */
export function loadTask(repo, id, protectedList, defined, readTask = path => readFileSync(join(repo, path), "utf8")) {
  const where = `tasks/${id}.md`;
  if (!ID_RE.test(id)) return { error: `${where}: "${id}" is not a valid task id (lower-case letters, digits and hyphens)` };
  try {
    const text = readTask(where);
    if (text === null) throw new Error(`there is no task file for "${id}"`);
    const { fm, body } = parseFrontMatter(text);
    if (body.trim() === "") throw new Error("its body is empty");
    if (typeof fm.id !== "string") throw new Error(`id must be a string equal to the file name ("${id}")`);
    if (fm.id !== id) throw new Error(`id "${fm.id}" differs from the file name "${id}"`);
    if (!Array.isArray(fm.requirements) || fm.requirements.length === 0) throw new Error("requirements must be a non-empty array of requirement ids");
    for (const r of fm.requirements) {
      if (typeof r !== "string" || !REQ_RE.test(r)) throw new Error(`requirements entry ${JSON.stringify(r)} is not a requirement id (REQ-XXX-000)`);
      if (!defined.has(r)) throw new Error(`requirement ${r} is not defined in any REQUIREMENTS.md under specs/`);
    }
    if (!Array.isArray(fm.allowedPaths) || fm.allowedPaths.length === 0) throw new Error("allowedPaths must be a non-empty array of path patterns");
    for (const p of fm.allowedPaths) {
      const why = checkPattern(p, protectedList);
      if (why) throw new Error(`allowedPaths entry ${JSON.stringify(p)} ${why}`);
    }
    const dependsOn = fm.dependsOn ?? [];
    if (!Array.isArray(dependsOn) || !dependsOn.every((d) => typeof d === "string" && ID_RE.test(d))) throw new Error("dependsOn must be an array of task ids");
    const int = (key, lo, hi, dflt) => {
      const v = fm[key] ?? dflt;
      if (!Number.isInteger(v) || v < lo || v > hi) throw new Error(`${key} must be an integer from ${lo} to ${hi}`);
      return v;
    };
    return {
      task: {
        id,
        requirements: fm.requirements,
        allowedPaths: fm.allowedPaths,
        dependsOn,
        maxIterations: int("maxIterations", 1, 10, 3),
        timeoutMinutes: int("timeoutMinutes", 1, 120, 30),
        body: body.trim(),
      },
    };
  } catch (e) {
    return { error: `${where}: ${e.code === "ENOENT" ? `there is no task file for "${id}"` : e.message}` };
  }
}
