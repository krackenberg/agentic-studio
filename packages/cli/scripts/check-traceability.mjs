#!/usr/bin/env node
// Requirements traceability.
//  - Every requirement in specs/**/REQUIREMENTS.md must be cited by at least one test ("@req REQ-X-NNN").
//  - Every id cited by a test must exist in a spec.
//  - A spec must have no blocking open questions.
//  - With --strict, no requirement may still be tagged [assumed].
// Usage: node scripts/check-traceability.mjs [--strict]
import { spawnSync } from "node:child_process";
import { existsSync, globSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { excludedSourceDirectories, languagePresets, loadConfigOrExit } from "./lib/config.mjs";

const config = loadConfigOrExit();
const strict = process.argv.includes("--strict");
const ID = "REQ-[A-Z0-9]+-\\d{3}";
const headingRe = new RegExp(`^##\\s+(${ID})\\s+(.+?)\\s*\\[(stated|assumed|confirmed)\\]\\s*$`);

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const errors = [];
const reqs = new Map(); // id -> { file, tag }

const specFiles = walk("specs").filter((f) => f.endsWith("REQUIREMENTS.md"));
if (specFiles.length === 0) errors.push("no specs/**/REQUIREMENTS.md files found");

for (const file of specFiles) {
  const lines = readFileSync(file, "utf8").split("\n");

  for (const [i, line] of lines.entries()) {
    if (!line.startsWith("## REQ-")) continue;
    const m = line.match(headingRe);
    if (!m) {
      errors.push(`${file}:${i + 1} malformed requirement heading (need "## REQ-X-NNN title   [stated|assumed|confirmed]")`);
      continue;
    }
    const [, id, , tag] = m;
    if (reqs.has(id)) errors.push(`${file}:${i + 1} duplicate id ${id} (also in ${reqs.get(id).file})`);
    reqs.set(id, { file, tag });
    if (strict && tag === "assumed") errors.push(`${file}:${i + 1} ${id} is still [assumed]; confirm or remove it`);
  }

  const start = lines.findIndex((l) => /^##\s+Open questions \(blocking\)/i.test(l));
  if (start === -1) {
    errors.push(`${file} is missing a "## Open questions (blocking)" section`);
  } else {
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^##\s/.test(l));
    const body = (end === -1 ? rest : rest.slice(0, end))
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("<!--"))
      .join(" ");
    if (body && !/^none\.?$/i.test(body)) errors.push(`${file} has blocking open questions: ${body}`);
  }
}

const cited = new Map(); // id -> [test files]
function addCitations(file, text) {
  for (const [, id] of text.matchAll(new RegExp(`@req\\s+(${ID})`, "g"))) {
    if (!cited.has(id)) cited.set(id, new Set());
    cited.get(id).add(file);
  }
}

if (config.preset === "python") {
  const files = globSync(config.testPatterns).filter(file => file.endsWith(".py") && statSync(file).isFile());
  if (files.length) {
    const helper = fileURLToPath(new URL("./collect-python-tests.py", import.meta.url));
    const result = spawnSync("python", [helper], {
      input: JSON.stringify(files), encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    });
    if (result.status !== 0) {
      errors.push(`pytest collection failed: ${result.error?.message || result.stderr.trim() || result.signal || result.status}`);
    } else {
      for (const [file, text] of JSON.parse(result.stdout)) addCitations(file, text);
    }
  }
} else if (languagePresets.includes(config.preset)) {
  const { citations } = await import(`./${config.preset}-preset.mjs`);
  const excluded = excludedSourceDirectories(config.preset);
  try {
    const files = globSync(config.testPatterns, { exclude: path => path.split(/[\\/]/).some(part => excluded.has(part)) })
      .filter(file => lstatSync(file).isFile());
    for (const [file, text] of citations(files)) addCitations(file, text);
  } catch (error) {
    errors.push(`${config.preset} test discovery failed: ${error.message}`);
  }
} else {
  const testFiles = [...walk("src"), ...walk("tests")].filter(file => file.endsWith(".test.ts"));
  for (const file of testFiles) addCitations(file, readFileSync(file, "utf8"));
}

for (const id of reqs.keys()) if (!cited.has(id)) errors.push(`${id} has no test citing "@req ${id}"`);
for (const id of cited.keys()) if (!reqs.has(id)) errors.push(`${[...cited.get(id)].join(", ")} cites unknown ${id}`);

if (errors.length) {
  console.log(`FAIL  traceability (${errors.length} problem${errors.length === 1 ? "" : "s"})`);
  for (const e of errors) console.log(`  - ${e}`);
  process.exit(1);
}
const tags = [...reqs.values()].reduce((acc, r) => ({ ...acc, [r.tag]: (acc[r.tag] ?? 0) + 1 }), {});
console.log(`PASS  traceability: ${reqs.size} requirements, all cited by tests (${JSON.stringify(tags)})`);
