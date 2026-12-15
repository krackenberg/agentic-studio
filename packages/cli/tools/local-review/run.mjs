// Repository-only reviewer provider. Run from the root of a clean, committed checkout.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkReport } from "./report.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const read = path => readFileSync(path, "utf8");
const clean = () => !git("status", "--porcelain", "--untracked-files=all").trim();
const base = process.argv[2] ?? "origin/main";
if (process.argv.length > 3 || base.startsWith("-")) throw Error("Usage: node tools/local-review/run.mjs [base-ref]");
if (!clean()) throw Error("Commit all review inputs before running local reviewers");
const head = git("rev-parse", "HEAD").trim();
const baseCommit = git("rev-parse", "--verify", base + "^{commit}").trim();
execFileSync(process.execPath, ["scripts/review-scope.mjs", "--base", baseCommit], { stdio: "inherit" });
const { reviewers, files: changed } = JSON.parse(read(".review/scope.json"));
const pins = JSON.parse(git("show", head + ":tools/local-review/reviewers.json"));
const snapshot = {};
for (const path of git("ls-tree", "-rz", "--name-only", head).split("\0").filter(Boolean)) {
  if (/\.(?:mjs|cjs|ts|js|md|json|swift|ya?ml)$/.test(path) && !path.endsWith("package-lock.json")) {
    snapshot[path] = git("show", head + ":" + path);
  }
}

function sectionsFor(path) {
  const diff = git("diff", "--no-ext-diff", "--no-textconv", "--unified=4", baseCommit, head, "--", path);
  const sections = [];
  let patch = "", line = 0;
  for (const raw of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) line = Number(hunk[1]);
    const numbered = line && !hunk && /^[+ ]/.test(raw) ? raw[0] + line++ + " " + raw.slice(1) : raw;
    if (patch.length > 0 && patch.length + numbered.length > 6500) {
      sections.push({ path, patch });
      patch = "";
    }
    let remainder = numbered;
    while (remainder.length > 6000) {
      sections.push({ path, patch: remainder.slice(0, 6000) });
      remainder = remainder.slice(6000);
    }
    patch += remainder + "\n";
  }
  if (patch.trim()) sections.push({ path, patch });
  return sections;
}

const temp = mkdtempSync(join(tmpdir(), "factory-local-review-"));
const binary = join(temp, "reviewer");
const execute = promisify(execFile);
try {
  for (const { name } of reviewers) {
    if (!Object.hasOwn(pins, name) || !/^review-[a-z-]+$/.test(name)) throw Error("No local pin for " + name);
  }
  execFileSync("/usr/bin/swiftc", ["-parse-as-library", "-module-cache-path", join(temp, "cache"),
    "tools/local-review/Reviewer.swift", "-o", binary], { stdio: "inherit" });
  const reports = await Promise.allSettled(reviewers.map(async ({ name, files }) => {
    const role = snapshot[".claude/agents/" + name + ".md"].replace(/^---[\s\S]*?---\s*/, "");
    // Review the repository-only provider itself even when the consumer scope excludes tools/.
    const paths = new Set([...files, ...changed.filter(path => path.startsWith("tools/local-review/"))]);
    const input = JSON.stringify({ pin: pins[name], role: name, files: snapshot,
      instructions: [role, snapshot["docs/review-contract.md"], snapshot["AGENTS.md"].split("## Rules")[1]?.split("## Agent behavior")[0],
        "Your evidence comes from the committed snapshot. The host renders your structured findings using the review contract. " +
        "Assess only the presented patch in this window. Consider the retrieved evidence and the limits of each window."].join("\n"),
      sections: [...paths].flatMap(sectionsFor) });
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const invocation = execute(binary, [], { maxBuffer: 8 * 1024 * 1024 });
        invocation.child.stdin.on("error", () => {}); // An unavailable model can exit before reading all input.
        invocation.child.stdin.end(input);
        const { stdout } = await invocation;
        return { name, stdout: checkReport(name, stdout) };
      } catch (error) {
        console.error(name + " attempt " + attempt + ": " + error.message);
        if (attempt === 2) throw error;
      }
    }
  }));
  if (git("rev-parse", "HEAD").trim() !== head || !clean()) throw Error("Checkout changed during review");
  for (const report of reports) {
    if (report.status === "fulfilled") {
      writeFileSync(".review/results/" + report.value.name + ".json", report.value.stdout, { flag: "wx" });
    }
  }
  writeFileSync(".review/local-run.json", JSON.stringify({ head, baseCommit, pins,
    completed: reports.flatMap(r => r.status === "fulfilled" ? [r.value.name] : []) }, null, 2) + "\n");
  if (reports.some(r => r.status === "rejected")) process.exitCode = 2;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
