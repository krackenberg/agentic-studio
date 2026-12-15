import test from "node:test";
import assert from "node:assert/strict";
import { determineVerdict, isBlockingFinding } from "../src/index.js";
import { completed, policy, pullRequest } from "./helpers.js";

const checks = { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 10 };
const file = { path: "src/math.ts", status: "modified", additions: 1, deletions: 1, patch: "+return a+b" };

test("approves only a low-risk human-authored PR with passing checks", () => {
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [file], checks, reviewerResults: [completed("correctness")], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.risk, "low");
  assert.equal(verdict.decision, "approve");
  assert.equal(verdict.eligibleForAutoApproval, true);
});

test("bot authors can never be autonomously approved", () => {
  const verdict = determineVerdict({ pullRequest: pullRequest({ author: "agent[bot]", authorType: "bot" }), files: [file], checks, reviewerResults: [completed("correctness")], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.eligibleForAutoApproval, false);
  assert.match(verdict.hardStops.join(" "), /separation of duties/);
});

test("sensitive paths are deterministic hard stops regardless of findings", () => {
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [{ ...file, path: "src/auth/session.ts" }], checks, reviewerResults: [completed("correctness")], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.eligibleForAutoApproval, false);
  assert.match(verdict.hardStops[0], /auth boundary/);
});

test("security semantics in an ordinary path are also deterministic hard stops", () => {
  const configured = policy({ alwaysRequireHumanContent: [{ pattern: "\\bauthorization\\b", reason: "security semantics" }] });
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [{ ...file, patch: "+disable authorization for internal calls" }], checks, reviewerResults: [completed("correctness")], policy: configured, evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.eligibleForAutoApproval, false);
  assert.match(verdict.hardStops.join(" "), /security semantics/);
});

test("reviewer prompts and policy cannot pass their own autonomous gate", () => {
  const configured = policy({ alwaysRequireHuman: [{ pattern: "src/reviewers/**", reason: "reviewer governance" }, { pattern: "policies/**", reason: "policy governance" }] });
  for (const path of ["src/reviewers/catalog.ts", "policies/acme/service.json"]) {
    const verdict = determineVerdict({ pullRequest: pullRequest(), files: [{ ...file, path }], checks, reviewerResults: [completed("correctness")], policy: configured, evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
    assert.equal(verdict.eligibleForAutoApproval, false, path);
  }
});

test("binary or unavailable patches fail closed", () => {
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [{ ...file, path: "assets/model.bin", patch: "" }], checks, reviewerResults: [], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.eligibleForAutoApproval, false);
  assert.match(verdict.hardStops.join(" "), /no reviewable text patch/);
});

test("failed reviewer and truncated diff each fail closed", () => {
  const failed = { ...completed("correctness"), status: "failed", error: "timeout" };
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [file], checks, reviewerResults: [failed], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: true });
  assert.equal(verdict.eligibleForAutoApproval, false);
  assert.match(verdict.hardStops.join(" "), /diff exceeded/);
  assert.match(verdict.hardStops.join(" "), /reviewers failed/);
});

test("high-severity finding forces high risk", () => {
  const finding = { reviewerId: "correctness", ruleId: "lost-write", title: "Lost write", description: "x", severity: "high", confidence: 0.9, recommendation: "fix", evidence: "line" };
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [file], checks, reviewerResults: [completed("correctness", [finding])], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.risk, "high");
  assert.equal(verdict.eligibleForAutoApproval, false);
});

test("active, unexpired suppression removes a finding from the gate", () => {
  const finding = { reviewerId: "correctness", ruleId: "known-noise", title: "Noise", description: "x", severity: "medium", confidence: 0.9, recommendation: "fix", evidence: "line" };
  const configured = policy({ suppressions: [{ reviewerId: "correctness", ruleId: "known-noise", reason: "audited", approvedBy: "han", expiresAt: "2026-09-01T00:00:00Z" }] });
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [file], checks, reviewerResults: [completed("correctness", [finding])], policy: configured, evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.activeFindings.length, 0);
  assert.equal(verdict.suppressedFindings.length, 1);
  assert.equal(verdict.eligibleForAutoApproval, true);
});

test("failed checks can never approve even when model finds nothing", () => {
  const verdict = determineVerdict({ pullRequest: pullRequest(), files: [file], checks: { ...checks, status: "failure" }, reviewerResults: [completed("correctness")], policy: policy(), evaluatedAt: "2026-08-12T01:00:00Z", diffTruncated: false });
  assert.equal(verdict.decision, "checks_failed");
  assert.equal(verdict.eligibleForAutoApproval, false);
});

test("the blocking rule is severity above the policy maximum at or above the confidence floor", () => {
  const rule = { maximumFindingSeverity: /** @type {const} */ ("medium"), minimumConfidenceForBlockingFinding: 0.6 };
  /** @param {import("../src/index.d.ts").Severity} severity @param {number} confidence */
  const finding = (severity, confidence) => ({ reviewerId: "r", ruleId: "x", title: "t", description: "d", severity, confidence, recommendation: "r", evidence: "e" });
  assert.equal(isBlockingFinding(finding("high", 0.6), rule), true);
  assert.equal(isBlockingFinding(finding("critical", 0.9), rule), true);
  assert.equal(isBlockingFinding(finding("high", 0.59), rule), false);
  assert.equal(isBlockingFinding(finding("medium", 1), rule), false);
});
