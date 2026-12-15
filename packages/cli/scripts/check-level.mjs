#!/usr/bin/env node
// Verifies the project in the current directory meets level N of specs/levels/level-N.md. Levels are cumulative.
// Usage: node scripts/check-level.mjs <level>
// Paths and patterns come from factory.config.json (scripts/lib/config.mjs). The project is the current directory; the
// factory's own helpers are resolved from this file's location, so an installed copy works the same (REQ-CFG-006).
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matches } from "./lib/glob.mjs";
import { excludedSourceDirectories, languagePresets, loadConfigOrExit } from "./lib/config.mjs";

const target = Number(process.argv[2] ?? 3);
const config = loadConfigOrExit(".");
const language = languagePresets.includes(config.preset) ? await import(`./${config.preset}-preset.mjs`) : null;
const own = (rel) => fileURLToPath(new URL(rel, import.meta.url));
// Installed mode: the project has no dispatcher of its own, so the factory's scripts live in the package (REQ-CFG-006).
const installed = !existsSync("scripts/dispatch.mjs");
const results = [];

/** fn returns null on pass or a failure message; a thrown error also counts as a failure. */
function check(level, name, fn) {
  if (level > target) return;
  let failure = null;
  try {
    failure = fn();
  } catch (e) {
    failure = String(e.message ?? e);
  }
  results.push({ level, name, failure });
}

const read = (p) => readFileSync(p, "utf8");
const lineCount = (p) => {
  const text = read(p);
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0); // a trailing newline is not another line
};

const sourceExclusions = excludedSourceDirectories(config.preset);

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (!entry.isDirectory()) return entry.isFile() ? [path] : [];
    if (sourceExclusions.has(entry.name)) return [];
    return walk(path);
  });
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status === 0) return null;
  const tail = (r.stdout + r.stderr).split("\n").slice(-15).join("\n");
  return `${cmd} ${args.join(" ")} exited ${r.status}\n${tail}`;
}

function frontmatter(path) {
  const m = read(path).match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  return Object.fromEntries(
    m[1].split("\n").map((l) => {
      const i = l.indexOf(":");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
  );
}

const isTest = (f) => config.testPatterns.some((p) => matches(p, f));
const srcFiles = [...new Set(config.sourceDirs.flatMap(walk))].filter((f) => config.sourceExtensions.some((e) => f.endsWith(e))).sort();
const srcNonTest = srcFiles.filter((f) => !isTest(f));

// ---- Level 3: context engineering ----
check(3, "AGENTS.md exists and is <= 100 lines", () => {
  if (!existsSync("AGENTS.md")) return "AGENTS.md is missing";
  const n = lineCount("AGENTS.md");
  return n > 100 ? `AGENTS.md is ${n} lines` : null;
});

check(3, "CLAUDE.md imports AGENTS.md", () =>
  existsSync("CLAUDE.md") && read("CLAUDE.md").includes("@AGENTS.md")
    ? null
    : "CLAUDE.md must contain @AGENTS.md",
);

check(3, "docs referenced in AGENTS.md exist", () => {
  const refs = [...read("AGENTS.md").matchAll(/docs\/[\w.-]+\.md/g)].map((m) => m[0]);
  const missing = [...new Set(refs)].filter((r) => !existsSync(r));
  return missing.length ? `missing: ${missing.join(", ")}` : null;
});

check(3, "no banned patterns in source", () => {
  const bad = [];
  if (language?.sourceViolationsForFiles) {
    for (const [path, label] of language.sourceViolationsForFiles(srcNonTest)) bad.push(`${path}: ${label}`);
  }
  for (const f of srcNonTest) {
    const text = read(f);
    for (const label of language?.sourceViolations?.(f, text) ?? []) bad.push(`${f}: ${label}`);
    for (const { re, label } of config.banned) if (re.test(text)) bad.push(`${f}: ${label}`);
  }
  return bad.length ? bad.join("; ") : null;
});

check(3, `no source file over ${config.maxFileLines} lines`, () => {
  const long = srcFiles.filter((f) => lineCount(f) > config.maxFileLines);
  return long.length ? `too long: ${long.join(", ")}` : null;
});

check(3, "typecheck passes", () => run("npm", ["run", "-s", "typecheck"]));
check(3, "tests pass", () => run("npm", ["test", "--silent"]));

// ---- Level 4: compounding engineering + requirements agent ----
check(4, "templates exist (TASK.md, REQUIREMENTS.md)", () => {
  const missing = ["templates/TASK.md", "templates/REQUIREMENTS.md"].filter((f) => !existsSync(f));
  return missing.length ? `missing: ${missing.join(", ")}` : null;
});

check(4, "requirements agents are defined with name, description, model", () => {
  const files = [
    ".claude/agents/requirements-analyst.md",
    ".claude/agents/requirements-critic.md",
  ];
  for (const f of files) {
    if (!existsSync(f)) return `missing: ${f}`;
    const fm = frontmatter(f);
    if (!fm?.name || !fm?.description || !fm?.model) return `${f} needs name, description and model in frontmatter`;
  }
  return null;
});

check(4, "critic uses a different model than the analyst", () => {
  const a = frontmatter(".claude/agents/requirements-analyst.md")?.model;
  const c = frontmatter(".claude/agents/requirements-critic.md")?.model;
  return a && c && a !== c ? null : `analyst=${a}, critic=${c}; the author must not review itself`;
});

check(4, "at least one feature spec exists", () =>
  walk("specs").some((f) => f.endsWith("REQUIREMENTS.md")) ? null : "no specs/*/REQUIREMENTS.md found",
);

check(4, "requirements are traceable to tests (strict)", () =>
  run(process.execPath, [own("./check-traceability.mjs"), "--strict"]),
);

check(4, "codify log has at least one entry", () => {
  if (!existsSync("docs/codify-log.md")) return "docs/codify-log.md is missing";
  return /^## \d{4}-\d{2}-\d{2}/m.test(read("docs/codify-log.md"))
    ? null
    : "no dated entries (## YYYY-MM-DD ...) found";
});

// ---- Level 5: skills, subagents and tool policy ----
const REVIEWERS = config.reviewers.map((r) => r.name);

check(5, "pr-review skill is well-formed", () => {
  const p = ".claude/skills/pr-review/SKILL.md";
  if (!existsSync(p)) return `missing: ${p}`;
  const fm = frontmatter(p);
  if (fm?.name !== "pr-review") return "frontmatter name must equal the directory name (pr-review)";
  if (!fm.description || !/use when/i.test(fm.description)) {
    return 'description must say what the skill does and include "Use when ..."';
  }
  return null;
});

check(5, "each reviewer is defined, read-only, and pins its own model", () => {
  const writers = ["Write", "Edit", "Bash", "NotebookEdit"];
  for (const name of REVIEWERS) {
    const p = `.claude/agents/${name}.md`;
    if (!existsSync(p)) return `missing: ${p}`;
    const fm = frontmatter(p);
    if (fm?.name !== name) return `${p}: name must be ${name}`;
    if (!fm.description) return `${p}: missing description`;
    if (!fm.model || fm.model === "inherit") {
      return `${p}: model must be explicit; inheriting means the implementer reviews itself`;
    }
    const tools = (fm.tools ?? "").split(",").map((t) => t.trim()).filter(Boolean);
    if (tools.length === 0) return `${p}: list tools explicitly`;
    const bad = tools.filter((t) => writers.includes(t));
    if (bad.length) return `${p}: reviewers must be read-only; remove ${bad.join(", ")}`;
    if (!read(p).includes("docs/review-contract.md")) return `${p}: must reference docs/review-contract.md`;
  }
  return null;
});

check(5, "review scripts and docs exist", () => {
  const need = ["docs/review-contract.md", "docs/tooling.md"];
  if (!installed) need.push("scripts/review-scope.mjs", "scripts/review-gate.mjs", "tests/scripts/review-tools.test.ts");
  const missing = need.filter((f) => !existsSync(f));
  return missing.length ? `missing: ${missing.join(", ")}` : null;
});

check(5, ".review/ is gitignored", () =>
  existsSync(".gitignore") && /^\.review\/?$/m.test(read(".gitignore"))
    ? null
    : ".gitignore must list .review/",
);

check(5, "every MCP server is justified in docs/tooling.md and holds no inline secrets", () => {
  if (!existsSync(".mcp.json")) return null; // choosing no MCP server is valid
  const cfg = JSON.parse(read(".mcp.json"));
  const tooling = read("docs/tooling.md");
  for (const [name, server] of Object.entries(cfg.mcpServers ?? {})) {
    if (!tooling.includes(`\`${name}\``)) return `server "${name}" is not documented in docs/tooling.md`;
    for (const [k, v] of Object.entries(server.env ?? {})) {
      if (!/^\$\{[A-Z0-9_]+\}$/.test(String(v))) return `server "${name}" env ${k} must reference \${VAR}, not a literal`;
    }
  }
  return /(sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|xox[bp]-|Bearer\s+[A-Za-z0-9])/.test(read(".mcp.json"))
    ? ".mcp.json appears to contain a secret"
    : null;
});

// ---- Level 6: harness engineering ----
check(6, "gate script and steps exist", () => {
  const missing = ["gate.steps.json", ...(installed ? [] : ["scripts/gate.mjs"])].filter((f) => !existsSync(f));
  return missing.length ? `missing: ${missing.join(", ")}` : null;
});

check(6, "package.json defines gate and setup", () => {
  const scripts = JSON.parse(read("package.json")).scripts ?? {};
  const missing = ["gate", "setup"].filter((k) => typeof scripts[k] !== "string");
  return missing.length ? `missing scripts: ${missing.join(", ")}` : null;
});

check(6, "pre-commit hook is executable and calls the gate", () => {
  const hook = ".githooks/pre-commit";
  if (!existsSync(hook)) return `${hook} is missing`;
  if ((statSync(hook).mode & 0o111) === 0) return `${hook} is not executable (git ignores a non-executable hook)`;
  return read(hook).includes("gate.mjs") ? null : `${hook} must run the factory's gate.mjs`;
});

check(6, "CI workflow exists", () =>
  existsSync(".github/workflows/ci.yml") ? null : ".github/workflows/ci.yml is missing",
);

check(6, "Claude Code settings register the hooks", () => {
  if (!existsSync(".claude/settings.json")) return ".claude/settings.json is missing";
  const hooks = JSON.parse(read(".claude/settings.json")).hooks ?? {};
  const wanted = { PreToolUse: "guard-bash.mjs", PostToolUse: "post-edit.mjs", Stop: "stop-gate.mjs" };
  const missing = Object.entries(wanted).filter(
    ([event, script]) =>
      !(hooks[event] ?? []).some((g) => (g.hooks ?? []).some((h) => String(h.command ?? "").includes(script))),
  );
  return missing.length ? `no hook registered for: ${missing.map(([e, s]) => `${e} (${s})`).join(", ")}` : null;
});

check(6, ".harness/ is gitignored", () =>
  existsSync(".gitignore") && read(".gitignore").split("\n").some((l) => l.trim() === ".harness/")
    ? null
    : ".gitignore must list .harness/",
);

check(6, "harness docs exist and AGENTS.md fits in 100 lines", () => {
  if (!existsSync("docs/harness.md")) return "docs/harness.md is missing";
  if (!existsSync("AGENTS.md")) return "AGENTS.md is missing";
  const n = lineCount("AGENTS.md");
  return n > 100 ? `AGENTS.md is ${n} lines` : null;
});

// ---- Level 7: background agents ----
const DISPATCH_LIBS = ["env", "git", "glob", "ledger", "lock", "loop", "proc", "publish", "result", "task", "text"];

check(7, "dispatcher, modules and config exist and the models differ", () => {
  const mine = installed ? [] : ["scripts/dispatch.mjs", ...DISPATCH_LIBS.map((m) => `scripts/lib/${m}.mjs`)];
  const missing = [...mine, "dispatch.config.json"].filter((f) => !existsSync(f));
  if (missing.length) return `missing: ${missing.join(", ")}`;
  const c = JSON.parse(read("dispatch.config.json"));
  const argv = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string");
  if (!argv(c.worker?.command)) return "worker.command must be a non-empty array of strings";
  if (!argv(c.review?.command)) return "review.command must be a non-empty array of strings";
  if (!c.worker?.model || !c.review?.model || c.worker.model === c.review.model) return "worker.model and review.model must both be set and differ";
  return typeof c.worktreeRoot === "string" && c.worktreeRoot !== "" ? null : "worktreeRoot must be set";
});

check(7, "worker permission profile denies publishing and the main settings lock the dispatcher", () => {
  if (!existsSync(".claude/worker-settings.json")) return ".claude/worker-settings.json is missing";
  const workerDeny = JSON.parse(read(".claude/worker-settings.json")).permissions?.deny ?? [];
  const missingWorker = ["Bash(git push*)", "Bash(gh *)"].filter((d) => !workerDeny.includes(d));
  if (missingWorker.length) return `worker profile does not deny: ${missingWorker.join(", ")}`;
  const deny = JSON.parse(read(".claude/settings.json")).permissions?.deny ?? [];
  // REQ-CFG-006: every project locks its factory config and the installed package; the factory also locks its dispatcher.
  const locks = ["Edit(./factory.config.json)", "Edit(./dispatch.config.json)", "Edit(./.claude/worker-settings.json)", "Edit(./node_modules/**)"];
  if (!installed) locks.push("Edit(./scripts/dispatch.mjs)", "Edit(./scripts/lib/**)");
  const missing = locks.filter((d) => !deny.includes(d));
  return missing.length ? `.claude/settings.json does not deny: ${missing.join(", ")}` : null;
});

check(7, "package.json defines dispatch and .agent/ is gitignored", () => {
  if (typeof JSON.parse(read("package.json")).scripts?.dispatch !== "string") return "package.json must define a dispatch script";
  return existsSync(".gitignore") && read(".gitignore").split("\n").some((l) => [".agent/", "/.agent/"].includes(l.trim())) ? null : ".gitignore must list .agent/";
});

check(7, "every file in tasks/ passes the dispatcher's own validation", () => {
  const files = walk("tasks").filter((f) => f.endsWith(".md"));
  if (files.length === 0) return null;
  const script = `
    const t = await import(${JSON.stringify(new URL("./lib/task.mjs", import.meta.url).href)});
    const prot = t.protectedEntries(".");
    const defined = t.definedRequirements(".");
    const bad = t.listTaskIds(".").map((id) => t.loadTask(".", id, prot, defined)).filter((r) => r.error).map((r) => r.error);
    if (bad.length) { console.log(bad.join("\\n")); process.exit(1); }`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  return r.status === 0 ? null : `invalid task files:\n${(r.stdout + r.stderr).trim()}`;
});

check(7, "task template, background-agents docs and the AGENTS.md rule exist", () => {
  if (!existsSync("templates/TASK.md")) return "templates/TASK.md is missing";
  const missingFields = ["id:", "requirements:", "allowedPaths:"].filter((k) => !read("templates/TASK.md").includes(k));
  if (missingFields.length) return `templates/TASK.md front matter lacks: ${missingFields.join(", ")}`;
  if (!existsSync("docs/background-agents.md")) return "docs/background-agents.md is missing";
  if (!existsSync("AGENTS.md")) return "AGENTS.md is missing";
  const n = lineCount("AGENTS.md");
  if (n > 100) return `AGENTS.md is ${n} lines`;
  return /\bdispatch(er)?\b/i.test(read("AGENTS.md")) ? null : "AGENTS.md must state the dispatcher rule";
});

// ---- Report ----
let failed = 0;
for (const r of results) {
  if (r.failure) failed++;
  const detail = r.failure ? `\n      ${r.failure.split("\n").join("\n      ")}` : "";
  console.log(`${r.failure ? "FAIL" : "PASS"}  L${r.level}  ${r.name}${detail}`);
}
console.log(`\n${results.length - failed}/${results.length} checks passed for level ${target}`);
process.exit(failed ? 1 : 0);
