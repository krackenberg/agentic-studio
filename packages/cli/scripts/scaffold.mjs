import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { CORE_REVIEWERS } from "./lib/config.mjs";

import * as go from "./go-preset.mjs";
import * as jvm from "./jvm-preset.mjs";
import * as dotnet from "./dotnet-preset.mjs";

const languages = { go, jvm, dotnet };
export const executablePaths = new Set([".githooks/pre-commit", "gradlew"]);

const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function scaffold(pkg, level, sourceFile = source, preset = "typescript") {
  const adapter = languages[preset];
  const python = preset === "python";
  const citation = level >= 4 ? "@req REQ-BOOT-001 " : "";
  const scripts = {
    typecheck: python ? "python -m mypy --strict ." : "tsc --noEmit",
    test: python ? "python -m pytest" : "vitest run",
    ...adapter?.scripts,
    "check:level": "factory check",
  };
  if (level >= 4) scripts["check:trace"] = "factory trace";
  if (level >= 5) {
    scripts["review:scope"] = "factory review-scope";
    scripts["review:gate"] = "factory review-gate";
  }
  if (level >= 6) {
    scripts.gate = "factory gate";
    scripts.setup = "git config --local core.hooksPath .githooks";
  }
  if (level === 7) scripts.dispatch = "factory dispatch";
  const devDependencies = { [pkg.name]: pkg.version };
  if (preset === "typescript") {
    for (const name of ["typescript", "vitest", "@types/node"]) devDependencies[name] = pkg.devDependencies[name];
  }
  const files = new Map([
    ["package.json", json({ name: "factory-project", version: "0.0.0", private: true, type: "module",
      scripts, devDependencies })],
    ["factory.config.json", json({ preset })],
    [".gitignore", level >= 5 ? "node_modules/\n.review/\n" : "node_modules/\n"],
    ["CLAUDE.md", "@AGENTS.md\n"],
    ["AGENTS.md", sourceFile(`templates/level-${level}/AGENTS.md`)],
    ["docs/index.md", sourceFile("templates/level-3/index.md")],
    [".factory/factory-config.schema.json", sourceFile("templates/level-3/factory-config.schema.json")],
  ]);
  if (adapter) {
    files.set(".gitignore", files.get(".gitignore") + adapter.ignores.map(line => line + "\n").join(""));
  } else if (python) {
    for (const path of ["pyproject.toml", "requirements-dev.txt"]) {
      files.set(path, sourceFile("templates/python/level-3/" + path));
    }
    files.set("tests/test_config.py", sourceFile("templates/python/level-3/tests/test_config.py").replace("{{citation}}", citation));
    files.set("docs/index.md", sourceFile("templates/python/level-3/docs/index.md").replace("{{level}}", String(level)));
    files.set(".gitignore", files.get(".gitignore") + ".venv/\n__pycache__/\n.mypy_cache/\n.pytest_cache/\n.ruff_cache/\n");
  } else {
    files.set("tsconfig.json", sourceFile("templates/level-3/tsconfig.json"));
    files.set("tests/config.test.ts", sourceFile("templates/level-3/config.test.ts").replace("{{citation}}", citation));
  }
  for (let n = 3; n <= 7; n++) {
    const path = `specs/levels/level-${n}.md`;
    files.set(path, sourceFile(path));
  }
  if (level >= 4) {
    for (const path of ["templates/TASK.md", "templates/REQUIREMENTS.md", ".claude/agents/requirements-analyst.md",
      ".claude/agents/requirements-critic.md", "docs/requirements-workflow.md"]) {
      files.set(path, sourceFile(path));
    }
    const language = adapter?.language ?? (python ? "Python" : "TypeScript");
    files.set("specs/bootstrap/REQUIREMENTS.md", sourceFile("templates/level-4/bootstrap.md")
      .replaceAll("{{language}}", language).replaceAll("{{preset}}", preset));
    const date = new Date().toISOString().slice(0, 10);
    files.set("docs/codify-log.md", `# Codify log\n\n## ${date}\n\nInitialized the Level ${level} ${language} scaffold. The preset test verifies the bootstrap requirement.\n`);
  }
  if (level >= 5) {
    const reviewers = CORE_REVIEWERS.map(({ name }) => `.claude/agents/${name}.md`);
    for (const path of [...reviewers, ".claude/skills/pr-review/SKILL.md", "docs/review-contract.md", "docs/tooling.md"]) {
      files.set(path, sourceFile(path));
    }
  }
  if (level >= 6) {
    files.set(".gitignore", files.get(".gitignore") + ".harness/\n");
    const gate = sourceFile("templates/level-6/gate.steps.json").replace("{{level}}", String(level));
    const harnessTemplates = preset === "typescript" ? "templates/level-6" : `templates/${preset}/level-6`;
    const extraSteps = adapter?.gateSteps ?? (python ? [{ name: "lint", command: ["python", "-m", "ruff", "check", "."] }] : []);
    files.set("gate.steps.json", extraSteps.length ? json([...extraSteps, ...JSON.parse(gate)]) : gate);
    files.set(".githooks/pre-commit", sourceFile("templates/level-6/pre-commit").replace("{{package}}", pkg.name));
    files.set(".github/workflows/ci.yml", sourceFile(`${harnessTemplates}/ci.yml`).replace("{{scope}}", pkg.name.split("/")[0]));
    files.set(".claude/settings.json", sourceFile("templates/level-6/settings.json").replaceAll("{{package}}", pkg.name));
    files.set("docs/harness.md", sourceFile(`${harnessTemplates}/harness.md`));
  }
  if (level === 7) {
    files.set("dispatch.config.json", sourceFile("templates/level-7/dispatch.config.json"));
    files.set("docs/background-agents.md", sourceFile("templates/level-7/background-agents.md"));
    files.set(".gitignore", files.get(".gitignore") + "/.agent/\n");

    const settings = JSON.parse(files.get(".claude/settings.json"));
    settings.permissions.deny.push("Edit(./dispatch.config.json)", "Edit(./.claude/worker-settings.json)");
    files.set(".claude/settings.json", json(settings));
    const worker = structuredClone(settings);
    worker.permissions.deny.push("Bash(git push*)", "Bash(gh *)", "Bash(git remote*)", "Bash(git config*)",
      "Read(~/.config/gh/**)", "Edit(./tasks/**)");
    files.set(".claude/worker-settings.json", json(worker));
  }
  if (adapter) {
    for (const [path, contents] of adapter.scaffoldFiles(level, sourceFile)) files.set(path, contents);
  }
  return files;
}

function valueHash(value) {
  return hash(JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item));
}

function settingsOwnership(contents) {
  const { permissions, hooks } = JSON.parse(contents);
  const owned = {};
  for (const list of ["allow", "deny"]) {
    const rules = permissions[list] ?? [];
    if (!Array.isArray(rules) || !rules.every(rule => typeof rule === "string")) throw new Error("Invalid permission rules.");
    for (const rule of rules) owned[JSON.stringify(["permissions", list, rule])] = hash(JSON.stringify(rule));
  }
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        const key = JSON.stringify(["hooks", event, group.matcher ?? "", hook.type, hook.command]);
        owned[key] = valueHash(hook);
      }
    }
  }
  return owned;
}

export function recordFor(path, bytes, version) {
  const record = { baseline: { version, hash: hash(bytes) } };
  if (path === "AGENTS.md") {
    const block = managedBlock(bytes.toString());
    record.owned = { "factory:begin": hash(block[2]) };
  }
  if (path === ".claude/settings.json") record.owned = settingsOwnership(bytes.toString());
  return record;
}

export function managedBlock(text) {
  if (text.split("<!-- factory:begin -->").length !== 2 || text.split("<!-- factory:end -->").length !== 2) return null;
  return /^(<!-- factory:begin -->\r?\n)([\s\S]*?)^<!-- factory:end -->\r?$/m.exec(text);
}

// During promotion only the level-specific settings change. Keep project entries in their original order.
export function mergeSettings(live, target, record) {
  let settings;
  try { settings = JSON.parse(live); } catch { return { conflict: "Invalid project settings JSON." }; }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return { conflict: "Expected a settings object." };
  for (const key of ["permissions", "hooks"]) {
    if (key in settings && (!settings[key] || typeof settings[key] !== "object" || Array.isArray(settings[key]))) {
      return { conflict: "Expected an object.", key, existing: settings[key], required: {} };
    }
  }
  const original = JSON.stringify(settings);
  const required = JSON.parse(target);
  const owned = { ...record?.owned };
  try {
    const current = settingsOwnership(json({ permissions: settings.permissions ?? {}, hooks: settings.hooks ?? {} }));
    const changed = Object.entries(owned).some(([key, digest]) => current[key] !== digest);
    settings.permissions ??= {};
    for (const [list, rules] of Object.entries(required.permissions)) {
      const entries = settings.permissions[list] ??= [];
      for (const rule of rules) {
        if (settings.permissions[list === "allow" ? "deny" : "allow"]?.includes(rule)) {
          return { conflict: `Project permission conflicts with ${list} rule ${rule}.`, key: rule,
            existing: list === "allow" ? "deny" : "allow", required: list };
        }
        if (!entries.includes(rule)) {
          entries.push(rule);
          owned[JSON.stringify(["permissions", list, rule])] = hash(JSON.stringify(rule));
        }
      }
    }
    settings.hooks ??= {};
    let incompatible = false;
    for (const [event, groups] of Object.entries(required.hooks)) {
      const entries = settings.hooks[event] ??= [];
      for (const group of groups) {
        const matches = entries.filter(g => (g.matcher ?? "") === (group.matcher ?? ""));
        for (const hook of group.hooks) {
          const key = JSON.stringify(["hooks", event, group.matcher ?? "", hook.type, hook.command]);
          const existing = matches.flatMap(g => g.hooks).find(h => h.type === hook.type && h.command === hook.command);
          const digest = valueHash(hook);
          if (existing && current[key] !== digest) {
            if (!owned[key]) return { conflict: `Project hook conflicts with required settings for ${event}.`, key, existing, required: hook };
            for (const field of Object.keys(existing)) delete existing[field];
            Object.assign(existing, hook);
            incompatible = true;
          } else if (!existing) {
            entries.push({ ...group, hooks: [hook] });
            owned[key] = digest;
          }
        }
      }
    }
    const bytes = original === JSON.stringify(settings) ? live : json(settings);
    return changed || incompatible ? { conflict: "Factory-managed settings changed locally.", candidate: bytes } : { bytes, owned };
  } catch {
    return { conflict: "Invalid permissions or hooks in project settings." };
  }
}

// Retiring a shared destination releases ownership even if project edits prevent a safe merge.
export function retireShared(path, text, owned) {
  if (path === "AGENTS.md") {
    const block = managedBlock(text);
    if (!block || hash(block[2]) !== owned["factory:begin"]) return null;
    return text.slice(0, block.index) + text.slice(block.index + block[0].length);
  }
  if (path !== ".claude/settings.json") return null;
  let settings;
  try { settings = JSON.parse(text); } catch { return null; }
  let removed = false;
  function keep(identity, value) {
    if (owned[JSON.stringify(identity)] !== valueHash(value)) return true;
    removed = true;
    return false;
  }
  for (const list of ["allow", "deny"]) {
    const rules = settings?.permissions?.[list];
    if (Array.isArray(rules)) settings.permissions[list] = rules.filter(rule => keep(["permissions", list, rule], rule));
  }
  for (const [event, groups] of Object.entries(settings?.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (Array.isArray(group?.hooks)) group.hooks = group.hooks.filter(hook =>
        keep(["hooks", event, group.matcher ?? "", hook?.type, hook?.command], hook));
    }
  }
  return removed ? json(settings) : null;
}
