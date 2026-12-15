import { createHash } from "node:crypto";

// The one finding contract every reviewer, on every provider, must meet.

/** @type {readonly import("./index.d.ts").Severity[]} */
export const SEVERITIES = Object.freeze(["info", "low", "medium", "high", "critical"]);

/** @type {Readonly<Record<import("./index.d.ts").Severity, number>>} */
export const SEVERITY_ORDER = Object.freeze({ info: 0, low: 1, medium: 2, high: 3, critical: 4 });

/** JSON schema for a reviewer's structured output (strict mode compatible). */
export const findingsJsonSchema = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["ruleId", "title", "description", "severity", "confidence", "file", "line", "recommendation", "evidence"],
        properties: {
          ruleId: { type: "string" }, title: { type: "string" }, description: { type: "string" },
          severity: { type: "string", enum: [...SEVERITIES] },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          file: { type: ["string", "null"] }, line: { type: ["integer", "null"] },
          recommendation: { type: "string" }, evidence: { type: "string" },
        },
      },
    },
  },
});

const severitySet = new Set(SEVERITIES);

/**
 * Validate one raw model finding in code (never trust the provider's schema enforcement alone),
 * normalize its ruleId and clip its text fields.
 * @param {unknown} raw
 * @param {string} reviewerId
 * @returns {import("./index.d.ts").Finding}
 */
export function validateFinding(raw, reviewerId) {
  if (!raw || typeof raw !== "object") throw new Error("finding must be an object");
  const value = /** @type {Record<string, unknown>} */ (raw);
  const required = ["ruleId", "title", "description", "severity", "confidence", "recommendation", "evidence"];
  for (const key of required) if (value[key] === undefined) throw new Error(`finding missing ${key}`);
  if (!severitySet.has(/** @type {any} */ (String(value.severity)))) throw new Error(`invalid severity ${String(value.severity)}`);
  const confidence = Number(value.confidence);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new Error("confidence must be between 0 and 1");
  return {
    reviewerId,
    ruleId: String(value.ruleId).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 80),
    title: String(value.title).slice(0, 160),
    description: String(value.description).slice(0, 2000),
    severity: /** @type {import("./index.d.ts").Severity} */ (value.severity),
    confidence,
    file: typeof value.file === "string" ? value.file : undefined,
    line: Number.isInteger(value.line) && Number(value.line) > 0 ? Number(value.line) : undefined,
    recommendation: String(value.recommendation).slice(0, 1200),
    evidence: String(value.evidence).slice(0, 1200),
  };
}

const FINDING_KEYS = Object.freeze(Object.keys(findingsJsonSchema.properties.findings.items.properties));

/**
 * Validate a whole reviewer output document against findingsJsonSchema, strictly: no extra or
 * missing keys, at most maxItems findings, each finding valid. Use it where no provider enforces
 * the schema (an agent's final message, a local model). Throws with the first problem found.
 * @param {unknown} raw
 * @param {string} reviewerId
 * @returns {import("./index.d.ts").Finding[]}
 */
export function validateFindingsDocument(raw, reviewerId) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("output must be a JSON object");
  const extra = Object.keys(raw).filter((key) => key !== "findings");
  if (extra.length) throw new Error(`unexpected key ${extra[0]}`);
  const list = /** @type {Record<string, unknown>} */ (raw).findings;
  if (!Array.isArray(list)) throw new Error("findings must be an array");
  if (list.length > findingsJsonSchema.properties.findings.maxItems) throw new Error(`more than ${findingsJsonSchema.properties.findings.maxItems} findings`);
  return list.map((item, index) => {
    try {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("finding must be an object");
      const keys = Object.keys(item);
      const missing = FINDING_KEYS.filter((key) => !keys.includes(key));
      if (missing.length) throw new Error(`finding missing ${missing[0]}`);
      const unknown = keys.filter((key) => !FINDING_KEYS.includes(key));
      if (unknown.length) throw new Error(`unexpected key ${unknown[0]}`);
      const value = /** @type {Record<string, unknown>} */ (item);
      if (value.file !== null && typeof value.file !== "string") throw new Error("file must be a string or null");
      if (value.line !== null && !(Number.isInteger(value.line) && Number(value.line) > 0)) throw new Error("line must be a positive integer or null");
      if (typeof value.confidence !== "number") throw new Error("confidence must be a number");
      return validateFinding(item, reviewerId);
    } catch (error) {
      throw new Error(`finding ${index + 1}: ${/** @type {Error} */ (error).message}`);
    }
  });
}

/**
 * Stable identity for a finding across runs, so a repeated claim is judged once.
 * Line numbers are left out on purpose: they move when unrelated code changes.
 * @param {Pick<import("./index.d.ts").Finding, "reviewerId" | "ruleId" | "file" | "evidence">} finding
 * @returns {string}
 */
export function findingFingerprint(finding) {
  const snippet = String(finding.evidence ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return createHash("sha256").update([finding.reviewerId, finding.ruleId, finding.file ?? "", snippet].join("|")).digest("hex");
}
