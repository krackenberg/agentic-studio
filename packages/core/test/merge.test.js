import test from "node:test";
import assert from "node:assert/strict";
import { determineVerdict, layerPolicy, validatePolicy } from "../src/index.js";
import { completed, policy, pullRequest } from "./helpers.js";

const AGENT = "factory-agent[bot]";
const pilot = (merge = {}) => policy({
  changeClasses: [
    { id: "docs", paths: ["docs/**"], autonomy: "A3" },
    { id: "tests-only", paths: ["test/**"], autonomy: "A2" },
  ],
  agentIdentities: [AGENT],
  merge: { enabled: true, maxChangedLines: 300, maxFiles: 20, ...merge },
});
const file = (path, additions = 1) => ({ path, status: "modified", additions, deletions: 0, patch: "+x" });
const success = { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 1 };
const agentCommits = { identities: [{ sha: "0123456789abcdef", authorLogin: AGENT, authorEmail: null, committerLogin: AGENT, committerEmail: null }], complete: true };
const humanCommits = { identities: [{ sha: "0123456789abcdef", authorLogin: "leia", authorEmail: "leia@example.com", committerLogin: "leia", committerEmail: "leia@example.com" }], complete: true };
const finding = (severity, confidence = 0.1) => ({ reviewerId: "docs-quality", ruleId: "r", title: `a ${severity} point`, description: "d", severity, confidence, recommendation: "r", evidence: "e" });

/** @param {Partial<import("../src/index.d.ts").VerdictInput>} overrides */
const verdict = (overrides = {}) => determineVerdict({
  pullRequest: pullRequest(), files: [file("docs/a.md")], checks: success, reviewerResults: [completed("docs-quality")],
  policy: pilot(), evaluatedAt: "2026-12-14T00:00:00Z", diffTruncated: false, commits: agentCommits, ...overrides,
});

test("an agent's small, clean change in an A3 class merges when merging is on", () => {
  const v = verdict();
  assert.equal(v.action, "merge");
  assert.equal(v.wouldMerge, true);
  assert.deepEqual(v.mergeBlockers, []);
  assert.equal(v.decision, "approve");
});

test("with merging off, an A3 class behaves exactly like A2 but records that it would have merged", () => {
  const v = verdict({ policy: pilot({ enabled: false }) });
  assert.equal(v.action, "approve");
  assert.equal(v.wouldMerge, true);
  assert.deepEqual(v.mergeBlockers, ["automatic merging is off for this repository"]);
});

test("every file must be A3: one A2 file keeps the change at approval", () => {
  const v = verdict({ files: [file("docs/a.md"), file("test/a.test.js")] });
  assert.equal(v.action, "approve");
  assert.equal(v.wouldMerge, false);
  assert.match(v.mergeBlockers[0], /below A3/);
});

test("human-authored changes are approved, never merged, in the pilot", () => {
  const v = verdict({ commits: humanCommits });
  assert.equal(v.action, "approve");
  assert.ok(v.mergeBlockers.includes("only agent-authored changes may merge automatically"));
});

test("any finding above low blocks merging, even at a confidence too low to block approval", () => {
  const v = verdict({ reviewerResults: [completed("docs-quality", [finding("medium")])] });
  assert.equal(v.action, "approve", "a 0.1-confidence medium finding does not block approval");
  assert.match(v.mergeBlockers.join("; "), /finding above low: a medium point/);
  assert.equal(verdict({ reviewerResults: [completed("docs-quality", [finding("low")])] }).action, "merge", "low findings are allowed");
});

test("size limits, drafts, failed reviewers and checks each block merging", () => {
  assert.match(verdict({ files: [file("docs/a.md", 301)] }).mergeBlockers.join(), /301 changed lines exceed the 300-line merge limit/);
  const many = Array.from({ length: 21 }, (_, i) => file(`docs/${i}.md`));
  assert.match(verdict({ files: many }).mergeBlockers.join(), /21 files exceed the 20-file merge limit/);
  const lenient = pilot();
  lenient.autoApprove = { ...lenient.autoApprove, denyDrafts: false, requireAllApplicableReviewers: false };
  assert.ok(verdict({ policy: lenient, pullRequest: pullRequest({ draft: true }) }).mergeBlockers.includes("PR is a draft"), "drafts never merge, whatever denyDrafts says");
  const failed = { ...completed("docs-quality"), status: "failed" };
  assert.ok(verdict({ policy: lenient, reviewerResults: [failed] }).mergeBlockers.includes("an applicable reviewer failed"));
  const pending = verdict({ checks: { ...success, status: "pending" } });
  assert.equal(pending.action, "comment");
  assert.ok(pending.mergeBlockers.includes("checks are pending"));
});

test("anything that blocks approval also blocks merging", () => {
  const v = verdict({ files: [file("src/auth/a.md")] });
  assert.equal(v.action, "comment");
  assert.equal(v.wouldMerge, false);
  assert.equal(v.mergeBlockers[0], "not eligible for automatic approval");
});

test("neverMergePaths blocks merging whatever the class says, and repositories can only extend it", () => {
  const floor = { ...pilot(), neverMergePaths: [{ pattern: "**/AGENTS.md", reason: "agent rules" }] };
  const v = verdict({ policy: floor, files: [file("docs/AGENTS.md")] });
  assert.equal(v.action, "approve");
  assert.match(v.mergeBlockers.join(), /docs\/AGENTS.md never merges automatically \(\*\*\/AGENTS.md: agent rules\)/);
  const layered = layerPolicy(floor, { neverMergePaths: [] });
  assert.equal(layered.neverMergePaths.length, 1, "an empty repository list cannot remove the floor");
  assert.throws(() => validatePolicy({ ...pilot(), neverMergePaths: [{ pattern: "x" }] }), /neverMergePaths must be a list/);
});

test("merge settings are validated, and A3 is never the default level", () => {
  assert.throws(() => validatePolicy(pilot({ enabled: "yes" })), /merge.enabled must be true or false/);
  assert.throws(() => validatePolicy(pilot({ maxChangedLines: 0 })), /merge.maxChangedLines must be a positive integer/);
  assert.throws(() => validatePolicy(pilot({ maxFiles: 2.5 })), /merge.maxFiles must be a positive integer/);
  assert.throws(() => validatePolicy(policy({ merge: undefined })), /merge.enabled/);
  assert.throws(() => validatePolicy({ ...pilot(), defaultAutonomy: "A3" }), /defaultAutonomy must be one of A0, A1, A2/);
});
