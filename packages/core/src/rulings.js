import { findingFingerprint } from "./finding.js";

// Judge a repeated claim once. A person's ruling is keyed by the finding's fingerprint, so the
// same reviewer making the same claim about the same file is not re-litigated on every run.

/** @type {readonly import("./index.d.ts").RulingDisposition[]} */
export const RULING_DISPOSITIONS = Object.freeze(["dismissed", "non-blocking", "upheld", "fixed"]);

// Only these clear a blocking finding. An upheld claim stays open, and a fixed one that comes
// back is a possible regression, so it stays open too.
const CLEARING = new Set(["dismissed", "non-blocking"]);
const dispositions = new Set(RULING_DISPOSITIONS);

/**
 * Collapse findings that share a fingerprint, keeping the first as the representative.
 * @param {import("./index.d.ts").Finding[]} findings
 * @returns {import("./index.d.ts").FindingGroup[]}
 */
export function groupByFingerprint(findings) {
  /** @type {Map<string, import("./index.d.ts").FindingGroup>} */
  const groups = new Map();
  for (const finding of findings) {
    const fingerprint = findingFingerprint(finding);
    const group = groups.get(fingerprint);
    if (group) group.occurrences.push(finding);
    else groups.set(fingerprint, { fingerprint, finding, occurrences: [finding] });
  }
  return [...groups.values()];
}

/**
 * Validate a rulings document: an array of rulings. Throws on the first problem.
 * @param {unknown} raw
 * @returns {import("./index.d.ts").Ruling[]}
 */
export function validateRulings(raw) {
  if (!Array.isArray(raw)) throw new Error("rulings must be an array");
  return raw.map((item, index) => {
    const where = `ruling ${index + 1}`;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`${where}: must be an object`);
    const value = /** @type {Record<string, unknown>} */ (item);
    if (typeof value.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(value.fingerprint)) throw new Error(`${where}: fingerprint must be 64 lowercase hex characters`);
    if (!dispositions.has(/** @type {any} */ (value.disposition))) throw new Error(`${where}: disposition must be one of ${RULING_DISPOSITIONS.join(", ")}`);
    for (const key of ["reason", "ruledBy"]) {
      if (typeof value[key] !== "string" || !String(value[key]).trim()) throw new Error(`${where}: ${key} must be a non-empty string`);
    }
    if (typeof value.ruledAt !== "string" || Number.isNaN(Date.parse(value.ruledAt))) throw new Error(`${where}: ruledAt must be a date`);
    return {
      fingerprint: value.fingerprint,
      disposition: /** @type {import("./index.d.ts").RulingDisposition} */ (value.disposition),
      reason: String(value.reason).slice(0, 2000),
      ruledBy: String(value.ruledBy).slice(0, 200),
      ruledAt: value.ruledAt,
    };
  });
}

/**
 * Split findings into groups that still need a person and groups an earlier ruling clears.
 * When a fingerprint has several rulings, the last one wins.
 * @param {import("./index.d.ts").Finding[]} findings
 * @param {import("./index.d.ts").Ruling[]} rulings
 * @returns {{ open: import("./index.d.ts").FindingGroup[]; cleared: import("./index.d.ts").FindingGroup[] }}
 */
export function applyRulings(findings, rulings) {
  const latest = new Map(rulings.map((ruling) => [ruling.fingerprint, ruling]));
  /** @type {import("./index.d.ts").FindingGroup[]} */
  const open = [];
  /** @type {import("./index.d.ts").FindingGroup[]} */
  const cleared = [];
  for (const group of groupByFingerprint(findings)) {
    const ruling = latest.get(group.fingerprint);
    const entry = ruling ? { ...group, ruling } : group;
    (ruling && CLEARING.has(ruling.disposition) ? cleared : open).push(entry);
  }
  return { open, cleared };
}
