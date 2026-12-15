import test from "node:test";
import assert from "node:assert/strict";
import { findingFingerprint, findingsJsonSchema, SEVERITIES, validateFinding, validateFindingsDocument } from "../src/index.js";

const raw = { ruleId: "Off By One!", title: "Off by one", description: "d", severity: "medium", confidence: 0.7, file: "src/a.ts", line: 3, recommendation: "r", evidence: "for (i = 0; i <= n; i++)" };

test("validated findings carry the reviewer and a normalized, suppressible ruleId", () => {
  const finding = validateFinding(raw, "correctness");
  assert.equal(finding.reviewerId, "correctness");
  assert.equal(finding.ruleId, "off-by-one");
  assert.equal(finding.line, 3);
});

test("malformed findings are rejected in code, whatever the provider enforced", () => {
  assert.throws(() => validateFinding({ ...raw, severity: "urgent" }, "x"), /invalid severity/);
  assert.throws(() => validateFinding({ ...raw, confidence: 1.5 }, "x"), /between 0 and 1/);
  assert.throws(() => validateFinding({ ...raw, evidence: undefined }, "x"), /missing evidence/);
  assert.throws(() => validateFinding("text", "x"), /must be an object/);
});

test("the output schema allows exactly the known severities", () => {
  const severity = findingsJsonSchema.properties.findings.items.properties.severity;
  assert.deepEqual(severity.enum, [...SEVERITIES]);
});

test("a fingerprint survives line moves and whitespace changes but not a different rule or file", () => {
  const base = validateFinding(raw, "correctness");
  const moved = { ...base, line: 90, evidence: "  for (i = 0;\n i <= n; i++) " };
  assert.equal(findingFingerprint(base), findingFingerprint(moved));
  assert.notEqual(findingFingerprint(base), findingFingerprint({ ...base, ruleId: "other" }));
  assert.notEqual(findingFingerprint(base), findingFingerprint({ ...base, file: "src/b.ts" }));
  assert.match(findingFingerprint(base), /^[0-9a-f]{64}$/);
});

test("a findings document is checked strictly against the schema, naming the bad finding", () => {
  assert.deepEqual(validateFindingsDocument({ findings: [] }, "x"), []);
  assert.equal(validateFindingsDocument({ findings: [raw, { ...raw, file: null, line: null }] }, "x")[1].file, undefined);
  assert.throws(() => validateFindingsDocument([], "x"), /JSON object/);
  assert.throws(() => validateFindingsDocument({ findings: [], verdict: "pass" }, "x"), /unexpected key verdict/);
  assert.throws(() => validateFindingsDocument({ findings: {} }, "x"), /must be an array/);
  assert.throws(() => validateFindingsDocument({ findings: Array(21).fill(raw) }, "x"), /more than 20/);
  const { line, ...noLine } = raw;
  assert.throws(() => validateFindingsDocument({ findings: [raw, noLine] }, "x"), /finding 2: finding missing line/);
  assert.throws(() => validateFindingsDocument({ findings: [{ ...raw, extra: 1 }] }, "x"), /unexpected key extra/);
  assert.throws(() => validateFindingsDocument({ findings: [{ ...raw, line: 0 }] }, "x"), /positive integer or null/);
  assert.throws(() => validateFindingsDocument({ findings: [{ ...raw, confidence: "0.9" }] }, "x"), /must be a number/);
  assert.throws(() => validateFindingsDocument({ findings: [{ ...raw, severity: "SEVERE" }] }, "x"), /invalid severity/);
});
