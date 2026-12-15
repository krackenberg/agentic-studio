#!/usr/bin/env node
// Decides which review subagents apply to a change and stages their inputs under .review/.
// Usage: node scripts/review-scope.mjs [--base <ref>]   (default base: main)
// Untracked files are listed too; reviewers read their contents from disk. Tracked changes are in the patch.
// Reviewers and the source/test classification come from factory.config.json (REQ-CFG-004). Paths are relative to the
// current directory, so a project in a subdirectory of its repository sees only its own changes (REQ-CFG-005).
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfigOrExit } from "./lib/config.mjs";
import { matches } from "./lib/glob.mjs";

const OUT = ".review";
const args = process.argv.slice(2);
const baseIdx = args.indexOf("--base");
const base = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : "main";
const config = loadConfigOrExit(".");

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

try {
  git("rev-parse", "--verify", "--quiet", `${base}^{commit}`);
} catch {
  console.error(`review-scope: base ref "${base}" not found. Pass --base <ref>.`);
  process.exit(2);
}

const lines = (s) => s.split("\n").map((l) => l.trim()).filter(Boolean);
const files = [
  ...new Set([
    ...lines(git("diff", "--name-only", "--relative", base)),
    ...lines(git("ls-files", "--others", "--exclude-standard")),
  ]),
].sort();

const isTest = (f) => config.testPatterns.some((p) => matches(p, f));
const isSource = (f) =>
  config.sourceDirs.some((d) => matches(`${d.replace(/\/$/, "")}/**`, f)) && config.sourceExtensions.some((e) => f.endsWith(e)) && !isTest(f);
const BUILD = ["package.json", "package-lock.json", "scripts/**", ".github/**"];
const TOKENS = {
  "@source": isSource,
  "@tests": isTest,
  "@build": (f) => BUILD.some((p) => matches(p, f)),
  "@specs": (f) => matches("specs/**/REQUIREMENTS.md", f),
};
const pathMatch = (p, f) => (Object.hasOwn(TOKENS, p) ? TOKENS[p](f) : matches(p, f));

// Reviewers are conditional: each one only runs when the change touches what it cares about.
const reviewers = config.reviewers
  .map((r) => ({
    name: r.name,
    advisory: r.advisory,
    reason: r.reason,
    files: files.filter((f) => !(r.excludeTests && isTest(f)) && r.paths.some((p) => pathMatch(p, f))),
  }))
  .filter((r) => r.files.length > 0);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "results"), { recursive: true });
writeFileSync(join(OUT, "scope.json"), JSON.stringify({ base, files, reviewers }, null, 2) + "\n");
writeFileSync(join(OUT, "diff.patch"), git("diff", "--relative", base));

console.log(`base: ${base}   changed files: ${files.length}`);
if (reviewers.length === 0) console.log("no reviewers apply: nothing in this change needs review");
for (const r of reviewers) {
  const n = r.files.length;
  console.log(`  ${r.advisory ? "advisory" : "blocking"}  ${r.name}  (${n} file${n === 1 ? "" : "s"}): ${r.reason}`);
}
