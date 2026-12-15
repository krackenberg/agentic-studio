import { createHash } from "node:crypto";
import { AUTONOMY_LEVELS } from "./autonomy.js";

// Policy layering, validation and identity. Pure functions: reading policy files is the caller's job.

/** These rule lists form the safety floor: a repository override may extend them but never remove entries. */
export const INHERITED_RULE_LISTS = Object.freeze(["neverAutoApprovePaths", "alwaysRequireHumanContent", "agentIdentities", "neverMergePaths"]);

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Deep-merge objects; arrays and scalars in the override replace the base.
 * @param {Record<string, unknown>} base
 * @param {Record<string, unknown>} override
 * @returns {Record<string, unknown>}
 */
export function mergePolicy(base, override) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = base[key];
    if (isObject(value) && isObject(current)) merged[key] = mergePolicy(current, value);
    else merged[key] = value;
  }
  return merged;
}

/** @param {unknown[]} values */
function uniqueRules(values) {
  const seen = new Set();
  return values.filter((value) => {
    const key = JSON.stringify(value);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

/**
 * Layer a repository override onto the default policy, keeping the inherited safety floor.
 * @param {Record<string, unknown>} base
 * @param {Record<string, unknown>} [override]
 * @returns {import("./index.d.ts").ReviewPolicy}
 */
export function layerPolicy(base, override) {
  if (!override) return /** @type {any} */ (base);
  const value = mergePolicy(base, override);
  for (const key of INHERITED_RULE_LISTS) {
    value[key] = uniqueRules([.../** @type {unknown[]} */ (base[key] ?? []), .../** @type {unknown[]} */ (override[key] ?? [])]);
  }
  return /** @type {any} */ (value);
}

/**
 * Reject a policy that would weaken the gate or that cannot be evaluated.
 * @param {import("./index.d.ts").ReviewPolicy} policy
 * @param {Date} [now]
 */
export function validatePolicy(policy, now = new Date()) {
  if (policy.version < 1) throw new Error("policy.version must be at least 1");
  if (!policy.model || policy.modelPricing.inputUsdPerMillion < 0 || policy.modelPricing.outputUsdPerMillion < 0) {
    throw new Error("model and non-negative modelPricing are required");
  }
  if (policy.risk.mediumScore <= 0 || policy.risk.highScore <= policy.risk.mediumScore) {
    throw new Error("risk thresholds must be positive and highScore must exceed mediumScore");
  }
  if (policy.checkWait.timeoutSeconds <= 0 || policy.checkWait.pollSeconds <= 0) throw new Error("check wait values must be positive");
  if (!Number.isInteger(policy.checkWait.minimumCompletedChecks) || policy.checkWait.minimumCompletedChecks < 1) {
    throw new Error("checkWait.minimumCompletedChecks must be at least 1");
  }
  for (const suppression of policy.suppressions) {
    const expiry = new Date(suppression.expiresAt);
    if (!Number.isFinite(expiry.getTime())) throw new Error(`invalid suppression expiry: ${suppression.expiresAt}`);
    const maximum = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
    if (expiry > maximum) throw new Error(`suppression ${suppression.reviewerId}/${suppression.ruleId} exceeds 90 days`);
    if (!suppression.reason || !suppression.approvedBy) throw new Error("suppressions require reason and approvedBy");
  }
  for (const rule of policy.alwaysRequireHumanContent) {
    try { new RegExp(rule.pattern, "i"); } catch { throw new Error(`invalid alwaysRequireHumanContent regex: ${rule.pattern}`); }
  }
  const levels = /** @type {readonly string[]} */ (AUTONOMY_LEVELS);
  // A3 (merge) must be granted to a named class; it is never the default.
  const allowed = levels.slice(0, 3);
  if (!allowed.includes(policy.defaultAutonomy)) throw new Error(`defaultAutonomy must be one of ${allowed.join(", ")}`);
  const ids = new Set();
  for (const entry of policy.changeClasses) {
    if (!/^[a-z][a-z0-9-]*$/.test(entry.id)) throw new Error(`change class id must be kebab-case: ${entry.id}`);
    if (ids.has(entry.id)) throw new Error(`duplicate change class id: ${entry.id}`);
    ids.add(entry.id);
    if (!Array.isArray(entry.paths) || entry.paths.length === 0 || entry.paths.some((path) => typeof path !== "string" || !path)) {
      throw new Error(`change class ${entry.id} needs a nonempty list of path patterns`);
    }
    if (!levels.includes(entry.autonomy)) throw new Error(`change class ${entry.id} autonomy must be one of ${levels.join(", ")}`);
  }
  if (!Array.isArray(policy.agentIdentities) || policy.agentIdentities.some((value) => typeof value !== "string" || !value.trim())) {
    throw new Error("agentIdentities must be a list of GitHub logins or commit emails");
  }
  if (policy.budget.dailyUsdCeiling <= 0 || policy.budget.monthlyUsdCeiling <= 0) throw new Error("budget ceilings must be positive");
  if (typeof policy.budget.enforce !== "boolean") throw new Error("budget.enforce must be true or false");
  if (!Array.isArray(policy.neverMergePaths) || policy.neverMergePaths.some((rule) => !rule || typeof rule.pattern !== "string" || !rule.pattern || typeof rule.reason !== "string" || !rule.reason)) {
    throw new Error("neverMergePaths must be a list of { pattern, reason } rules");
  }
  const merge = policy.merge;
  if (!merge || typeof merge.enabled !== "boolean") throw new Error("merge.enabled must be true or false");
  for (const key of /** @type {const} */ (["maxChangedLines", "maxFiles"])) {
    if (!Number.isInteger(merge[key]) || merge[key] < 1) throw new Error(`merge.${key} must be a positive integer`);
  }
}

/**
 * SHA-256 of the effective policy, recorded with every verdict.
 * @param {import("./index.d.ts").ReviewPolicy} policy
 */
export function policyDigest(policy) {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}
