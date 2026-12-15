import test from "node:test";
import assert from "node:assert/strict";
import { applyRulings, findingFingerprint, groupByFingerprint, validateFinding, validateRulings } from "../src/index.js";

const raw = { ruleId: "missing-test", title: "t", description: "d", severity: "high", confidence: 1, file: "src/a.ts", line: 3, recommendation: "r", evidence: "No test for the timeout path" };
const a = validateFinding(raw, "test-quality");
const moved = { ...a, line: 80, evidence: "No test  for the\ntimeout path" };
const other = validateFinding({ ...raw, evidence: "No test for the retry path" }, "test-quality");
const otherReviewer = validateFinding(raw, "security");

function ruling(finding, disposition, overrides = {}) {
  return { fingerprint: findingFingerprint(finding), disposition, reason: "checked", ruledBy: "maintainer", ruledAt: "2026-12-10T00:00:00Z", ...overrides };
}

test("findings with the same fingerprint collapse into one group, keeping every occurrence", () => {
  const groups = groupByFingerprint([a, moved, other, otherReviewer]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].occurrences.length, 2);
  assert.equal(groups[0].finding, a);
});

test("a dismissed or non-blocking ruling clears its fingerprint and nothing else", () => {
  const { open, cleared } = applyRulings([a, moved, other, otherReviewer], [ruling(a, "dismissed"), ruling(other, "non-blocking")]);
  assert.deepEqual(cleared.map((g) => g.finding.evidence), [a.evidence, other.evidence]);
  assert.equal(cleared[0].occurrences.length, 2);
  assert.equal(cleared[0].ruling?.disposition, "dismissed");
  assert.deepEqual(open.map((g) => g.finding.reviewerId), ["security"]);
});

test("an upheld claim stays open, and a fixed claim that returns stays open with its ruling", () => {
  const { open, cleared } = applyRulings([a, other], [ruling(a, "upheld"), ruling(other, "fixed")]);
  assert.equal(cleared.length, 0);
  assert.deepEqual(open.map((g) => g.ruling?.disposition), ["upheld", "fixed"]);
});

test("the last ruling for a fingerprint wins", () => {
  assert.equal(applyRulings([a], [ruling(a, "dismissed"), ruling(a, "upheld")]).open.length, 1);
  assert.equal(applyRulings([a], [ruling(a, "upheld"), ruling(a, "dismissed")]).cleared.length, 1);
});

test("rulings are validated in code", () => {
  assert.equal(validateRulings([ruling(a, "dismissed")]).length, 1);
  assert.throws(() => validateRulings({}), /must be an array/);
  assert.throws(() => validateRulings([ruling(a, "ignored")]), /disposition must be one of/);
  assert.throws(() => validateRulings([ruling(a, "dismissed", { fingerprint: "abc" })]), /64 lowercase hex/);
  assert.throws(() => validateRulings([ruling(a, "dismissed", { ruledBy: " " })]), /ruledBy must be a non-empty string/);
  assert.throws(() => validateRulings([ruling(a, "dismissed", { reason: undefined })]), /reason must be a non-empty string/);
  assert.throws(() => validateRulings([ruling(a, "dismissed", { ruledAt: "soon" })]), /ruledAt must be a date/);
});
