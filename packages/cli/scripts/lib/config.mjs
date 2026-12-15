// factory.config.json: what a project tells the factory about itself (REQ-CFG-001). A missing file means the preset alone;
// anything malformed is an error naming the key, never a silent guess.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_FILE = "factory.config.json";

export const languagePresets = ["go", "jvm", "dotnet"];
export const supportedPresets = ["typescript", "python", ...languagePresets];

// Build outputs and downloaded dependencies can contain source-shaped files.
export function excludedSourceDirectories(preset) {
  const generated = { go: ["vendor"], jvm: [".gradle", ".kotlin", "build"], dotnet: ["bin", "obj"] };
  return new Set([".git", "node_modules", ".harness", ".factory", ...(generated[preset] ?? [])]);
}

const PRESETS = {
  python: {
    sourceDirs: ["src"],
    sourceExtensions: [".py"],
    testPatterns: ["tests/**/test_*.py"],
    maxFileLines: 250,
    bannedPatterns: [
      { pattern: "\\bprint\\s*\\(", label: "print" },
      { pattern: "\\bAny\\b", label: "Any" },
      { pattern: "^\\s*except\\s*:", flags: "m", label: "bare except" },
    ],
  },
  typescript: {
    sourceDirs: ["src"],
    sourceExtensions: [".ts"],
    testPatterns: ["**/*.test.ts", "tests/**"],
    maxFileLines: 250,
    bannedPatterns: [
      { pattern: "console\\.log", label: "console.log" },
      { pattern: ":\\s*any\\b|\\bas any\\b", label: "any" },
      { pattern: "SELECT \\*", flags: "i", label: "SELECT *" },
    ],
  },
};

export const CORE_REVIEWERS = [
  { name: "review-security", advisory: false, reason: "source or build files changed", paths: ["@source", "@build"] },
  { name: "review-test-quality", advisory: false, reason: "source or tests changed", paths: ["@source", "@tests"] },
  { name: "review-complexity", advisory: true, reason: "source changed", paths: ["@source"] },
  { name: "review-requirements", advisory: false, reason: "source or requirements changed", paths: ["@source", "@specs"] },
];

const KEYS = ["preset", "sourceDirs", "sourceExtensions", "testPatterns", "maxFileLines", "bannedPatterns", "reviewers", "disableReviewers", "policy"];

export class ConfigError extends Error {}
const fail = (key, msg) => {
  throw new ConfigError(`${CONFIG_FILE}: ${key}: ${msg}`);
};
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string" && x !== "");
const relative = (p) => !p.startsWith("/") && !p.split("/").includes("..");

// JSON.parse validates the grammar but keeps only the last value for a repeated key.
// Walk the strings and delimiters of valid JSON. Only objects inside policy require unique keys.
function checkPolicyKeys(text) {
  const stack = [];
  const tokens = /"(?:\\.|[^"\\])*"(\s*:)?|[{}\[\],]/g;
  for (const [token, colon] of text.matchAll(tokens)) {
    const parent = stack.at(-1);
    if (colon) {
      if (parent.path === undefined) continue;
      const key = JSON.parse(token.slice(0, -colon.length));
      parent.child = undefined;
      if (parent.path === "" && key !== "policy") continue;
      parent.child = parent.path ? `${parent.path}.${key}` : key;
      if (parent.keys.has(key)) fail(parent.child, "duplicate key");
      parent.keys.add(key);
    } else if (token === "{" || token === "[") {
      let path;
      if (!parent) path = "";
      else if (parent.index !== undefined && parent.path !== undefined) path = `${parent.path}[${parent.index}]`;
      else path = parent.child;
      stack.push(token === "[" ? { path, index: 0 } : { path, keys: new Set() });
    } else if (token === "}" || token === "]") {
      stack.pop();
    } else if (token === "," && parent.index !== undefined) {
      parent.index++;
    }
  }
}

function policyObject(value, key, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(key, "must be an object");
  for (const field of Object.keys(value)) {
    if (!fields.includes(field)) fail(`${key}.${field}`, "unknown field");
  }
}

function policyList(value, key, accepts, description, allowEmpty = false) {
  if (!Array.isArray(value) || (!allowEmpty && !value.length)) fail(key, allowEmpty ? "must be an array" : "must be a non-empty array");
  const seen = new Set();
  for (const [i, item] of value.entries()) {
    if (typeof item !== "string" || !accepts(item)) fail(`${key}[${i}]`, description);
    if (seen.has(item)) fail(`${key}[${i}]`, "duplicate value");
    seen.add(item);
  }
}

function policyPath(path) {
  const literal = path.endsWith("/**") ? path.slice(0, -3) : path;
  return !/^[A-Za-z]:/.test(literal) && !/[\\\x00-\x1f\x7f*?\[\]{}!]/u.test(literal)
    && literal.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
}

function validatePolicy(value) {
  policyObject(value, "policy", ["changeClasses", "settleQuestions"]);
  if (!Array.isArray(value.changeClasses)) fail("policy.changeClasses", "must be an array");
  const names = new Set();
  for (const [i, entry] of value.changeClasses.entries()) {
    const key = `policy.changeClasses[${i}]`;
    policyObject(entry, key, ["name", "paths", "kinds", "level"]);
    if (typeof entry.name !== "string" || !/^[a-z][a-z0-9-]*$/.test(entry.name)) fail(key + ".name", "invalid class name");
    if (names.has(entry.name)) fail(key + ".name", "duplicate class name");
    names.add(entry.name);
    policyList(entry.paths, key + ".paths", policyPath, "expected a relative literal path or directory/**");
    policyList(entry.kinds, key + ".kinds", kind => ["add", "modify", "delete"].includes(kind), "expected add, modify or delete");
    if (!["A0", "A1", "A2", "A3"].includes(entry.level)) fail(key + ".level", "expected A0, A1, A2 or A3");
  }
  const settleQuestions = Object.hasOwn(value, "settleQuestions") ? value.settleQuestions : [];
  policyList(settleQuestions, "policy.settleQuestions", q => ["naming", "existing-pattern", "test-layout"].includes(q), "unknown or mandatory-escalation question class", true);
  return { changeClasses: value.changeClasses, settleQuestions };
}

function compile(entry, key) {
  if (!entry || typeof entry !== "object" || typeof entry.pattern !== "string" || typeof entry.label !== "string" || entry.label === "") {
    fail(key, "each entry needs a string pattern and a non-empty label");
  }
  if (entry.flags !== undefined && (typeof entry.flags !== "string" || /[gy]/.test(entry.flags))) fail(key, `"${entry.label}": flags must be a string without g or y`);
  try {
    return { re: new RegExp(entry.pattern, entry.flags ?? ""), label: entry.label };
  } catch (e) {
    return fail(key, `"${entry.label}": pattern does not compile (${e.message})`);
  }
}

function reviewer(entry, i) {
  const key = `reviewers[${i}]`;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail(key, "must be an object");
  for (const k of Object.keys(entry)) if (!["name", "reason", "paths", "advisory", "excludeTests"].includes(k)) fail(key, `unknown field "${k}"`);
  if (typeof entry.name !== "string" || !/^[a-z0-9-]+$/.test(entry.name)) fail(key, "name must be lower-case letters, digits and hyphens");
  if (CORE_REVIEWERS.some((c) => c.name === entry.name)) fail(key, `"${entry.name}" is a core reviewer; use disableReviewers to remove it`);
  if (typeof entry.reason !== "string" || entry.reason === "") fail(key, "reason must be a non-empty string");
  if (!strings(entry.paths) || entry.paths.length === 0) fail(key, "paths must be a non-empty array of strings");
  for (const k of ["advisory", "excludeTests"]) if (entry[k] !== undefined && typeof entry[k] !== "boolean") fail(key, `${k} must be true or false`);
  return { advisory: false, excludeTests: false, ...entry };
}

/** Parsed and validated config for the project at `root`. Throws ConfigError. */
export function loadConfig(root = ".") {
  const file = join(root, CONFIG_FILE);
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") fail("(file)", e.message);
    text = null;
  }
  return parseProjectConfig(text);
}

function configObject(text) {
  let raw = {};
  if (text !== null) {
    try {
      raw = JSON.parse(text);
    } catch (e) {
      fail("(file)", `not valid JSON (${e.message})`);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("(file)", "must be a JSON object");
    if (Object.hasOwn(raw, "policy")) checkPolicyKeys(text);
  }
  return raw;
}

// Historical configurations can predate the current preset and reviewer schema.
export function policyFromConfigText(text) {
  const raw = configObject(text);
  return Object.hasOwn(raw, "policy") ? validatePolicy(raw.policy) : undefined;
}

/** The same parser is used for checkout files and immutable Git blobs. */
export function parseProjectConfig(text) {
  const raw = configObject(text);
  for (const k of Object.keys(raw)) if (!KEYS.includes(k)) fail(k, "unknown key");

  const presetName = raw.preset === undefined ? "typescript" : raw.preset;
  if (!supportedPresets.includes(presetName)) {
    fail("preset", `unknown preset ${JSON.stringify(presetName)} (known: ${supportedPresets.join(", ")})`);
  }
  const preset = languagePresets.includes(presetName)
    ? JSON.parse(readFileSync(new URL(`../../templates/${presetName}/preset.json`, import.meta.url), "utf8"))
    : PRESETS[presetName];

  const pick = (k, ok, msg) => {
    if (raw[k] === undefined) return preset[k];
    if (!ok(raw[k])) fail(k, msg);
    return raw[k];
  };
  const sourceDirs = pick("sourceDirs", (v) => strings(v) && v.length > 0 && v.every(relative), "must be a non-empty array of relative directories");
  const sourceExtensions = pick("sourceExtensions", (v) => strings(v) && v.length > 0 && v.every((x) => x.startsWith(".")), 'must be a non-empty array of extensions starting with "."');
  const testPatterns = pick("testPatterns", (v) => strings(v) && v.every(relative), "must be an array of relative path patterns");
  const maxFileLines = pick("maxFileLines", (v) => Number.isInteger(v) && v > 0, "must be a positive integer");

  if (raw.bannedPatterns !== undefined && !Array.isArray(raw.bannedPatterns)) fail("bannedPatterns", "must be an array");
  const banned = [...preset.bannedPatterns, ...(raw.bannedPatterns ?? [])].map((b) => compile(b, "bannedPatterns"));

  if (raw.reviewers !== undefined && !Array.isArray(raw.reviewers)) fail("reviewers", "must be an array");
  const extra = (raw.reviewers ?? []).map(reviewer);
  const names = extra.map((r) => r.name);
  if (new Set(names).size !== names.length) fail("reviewers", "names must be unique");
  if (raw.disableReviewers !== undefined && !strings(raw.disableReviewers)) fail("disableReviewers", "must be an array of names");
  const unknown = (raw.disableReviewers ?? []).filter((n) => !CORE_REVIEWERS.some((c) => c.name === n));
  if (unknown.length) fail("disableReviewers", `not core reviewers: ${unknown.join(", ")}`);
  const reviewers = [
    ...CORE_REVIEWERS.filter((c) => !(raw.disableReviewers ?? []).includes(c.name)).map((c) => ({ excludeTests: false, ...c })),
    ...extra,
  ];

  const config = { preset: presetName, sourceDirs, sourceExtensions, testPatterns, maxFileLines, banned, reviewers };
  if (Object.hasOwn(raw, "policy")) config.policy = validatePolicy(raw.policy);
  return config;
}

/** loadConfig for a CLI: a config error is printed and exits 2. */
export function loadConfigOrExit(root = ".") {
  try {
    return loadConfig(root);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    console.error(e.message);
    process.exit(2);
  }
}
