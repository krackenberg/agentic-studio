import test from "node:test";
import assert from "node:assert/strict";
import { layerPolicy, policyDigest, validatePolicy } from "../src/index.js";
import { policy } from "./helpers.js";

test("rejects suppressions longer than 90 days", () => {
  const configured = policy({ suppressions: [{ reviewerId: "x", ruleId: "y", reason: "z", approvedBy: "lead", expiresAt: "2027-01-01T00:00:00Z" }] });
  assert.throws(() => validatePolicy(configured, new Date("2026-08-12T00:00:00Z")), /exceeds 90 days/);
});

test("requires at least one completed check", () => {
  const configured = policy();
  configured.checkWait.minimumCompletedChecks = 0;
  assert.throws(() => validatePolicy(configured), /at least 1/);
});

test("an override replaces ordinary arrays but can only extend the inherited safety floor", () => {
  const base = policy({
    alwaysRequireHuman: [{ pattern: "src/auth/**", reason: "auth" }],
    neverAutoApprovePaths: [{ pattern: ".github/workflows/**", reason: "ci" }],
    alwaysRequireHumanContent: [{ pattern: "\\bsecret\\b", reason: "security" }],
  });
  const layered = layerPolicy(base, {
    alwaysRequireHuman: [],
    neverAutoApprovePaths: [{ pattern: "infra/**", reason: "infra" }],
    alwaysRequireHumanContent: [],
    risk: { mediumScore: 3 },
  });
  assert.deepEqual(layered.alwaysRequireHuman, []);
  assert.deepEqual(layered.neverAutoApprovePaths.map((rule) => rule.pattern), [".github/workflows/**", "infra/**"]);
  assert.deepEqual(layered.alwaysRequireHumanContent.map((rule) => rule.reason), ["security"]);
  assert.equal(layered.risk.mediumScore, 3);
  assert.equal(layered.risk.highScore, base.risk.highScore, "nested objects merge");
});

test("no override returns the base, and the digest identifies the effective policy", () => {
  const base = policy();
  assert.equal(layerPolicy(base), base);
  assert.equal(policyDigest(base), policyDigest(policy()));
  assert.notEqual(policyDigest(base), policyDigest(policy({ version: 2 })));
});
