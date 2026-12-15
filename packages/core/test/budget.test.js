import test from "node:test";
import assert from "node:assert/strict";
import { determineVerdict, validatePolicy } from "../src/index.js";
import { completed, policy, pullRequest } from "./helpers.js";

const success = { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 1 };
const enforced = policy({ budget: { dailyUsdCeiling: 10, monthlyUsdCeiling: 100, enforce: true } });

/** @param {object} overrides */
const verdict = (overrides) => determineVerdict({
  pullRequest: pullRequest(), files: [{ path: "docs/a.md", status: "modified", additions: 1, deletions: 0, patch: "+x" }],
  checks: success, reviewerResults: [completed("correctness")], policy: enforced,
  evaluatedAt: "2026-12-14T00:00:00Z", diffTruncated: false, spend: { dailyCostUsd: 1, monthlyCostUsd: 1 }, ...overrides,
});

test("spend within budget does not block", () => {
  const result = verdict({});
  assert.deepEqual([result.eligibleForAutoApproval, result.hardStops], [true, []]);
});

test("spend over the daily or monthly ceiling blocks approval but keeps the review", () => {
  const daily = verdict({ spend: { dailyCostUsd: 10.5, monthlyCostUsd: 20 } });
  assert.equal(daily.eligibleForAutoApproval, false);
  assert.deepEqual(daily.hardStops, ["daily model spend $10.50 exceeds the $10 budget"]);
  assert.equal(daily.risk, "medium", "a hard stop lifts low risk to medium");
  const monthly = verdict({ spend: { dailyCostUsd: 1, monthlyCostUsd: 100.01 } });
  assert.deepEqual(monthly.hardStops, ["monthly model spend $100.01 exceeds the $100 budget"]);
  assert.equal(verdict({ spend: { dailyCostUsd: 10, monthlyCostUsd: 100 } }).eligibleForAutoApproval, true, "spend equal to the ceiling is within budget");
});

test("unknown spend fails closed only when the budget is enforced", () => {
  assert.deepEqual(verdict({ spend: undefined }).hardStops, ["model spend is unknown, so the budget cannot be checked"]);
  assert.deepEqual(verdict({ spend: { dailyCostUsd: Number.NaN, monthlyCostUsd: 0 } }).hardStops, ["model spend is unknown, so the budget cannot be checked"]);
  const off = verdict({ policy: policy(), spend: { dailyCostUsd: 1e9, monthlyCostUsd: 1e9 } });
  assert.equal(off.eligibleForAutoApproval, true, "enforce false records spend without blocking");
});

test("budget.enforce must be a boolean", () => {
  assert.doesNotThrow(() => validatePolicy(enforced));
  // @ts-expect-error a string is the mistake under test
  assert.throws(() => validatePolicy(policy({ budget: { dailyUsdCeiling: 1, monthlyUsdCeiling: 1, enforce: "yes" } })), /budget.enforce/);
});
