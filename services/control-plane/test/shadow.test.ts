import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { GitHubApi } from "../src/github/client.ts";
import { ReviewOrchestrator } from "../src/orchestrator.ts";
import type { PolicyResolver } from "../src/policy.ts";
import type { ReviewModel } from "../src/reviewers/model.ts";
import { EvidenceStore } from "../src/store.ts";
import type { Finding, ReviewEvidence } from "../src/domain.ts";
import { policy, pullRequest } from "./helpers.ts";

const agentCommits = { identities: [{ sha: "abc", authorLogin: null, authorEmail: "dispatch@dispatch.invalid", committerLogin: null, committerEmail: "dispatch@dispatch.invalid" }], complete: true };

function a3Policy(mergeEnabled = false, classPaths = ["docs/**"]) {
  return policy({
    agentIdentities: ["factory-agent[bot]", "dispatch@dispatch.invalid"],
    changeClasses: [{ id: "docs", paths: classPaths, autonomy: "A3" }],
    defaultAutonomy: "A1",
    merge: { enabled: mergeEnabled, maxChangedLines: 300, maxFiles: 20 },
  });
}

async function shadowReview(options: { path?: string; findings?: Finding[]; mergeEnabled?: boolean; classPaths?: string[] } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-shadow-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  const calls: string[] = [];
  const comments: string[] = [];
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ author: "factory-agent[bot]", authorType: "bot", createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path: options.path ?? "docs/typo.md", status: "modified", additions: 1, deletions: 1, patch: "-teh\n+the" }]; },
    async listCommits() { return agentCommits; },
    async waitForChecks() { return { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 2 }; },
    async createComment(_owner, _repo, _number, body) { calls.push("comment"); comments.push(body); return { id: comments.length }; },
    async approve() { calls.push("approve"); },
    async setRiskLabel() { calls.push("label"); },
    async listCommentReactions() { return []; },
  };
  const findings = options.findings ?? [];
  const model: ReviewModel = { async review() { return { findings, inputTokens: 10, outputTokens: 1, estimatedCostUsd: 0.001 }; } };
  const resolved = { policy: a3Policy(options.mergeEnabled, options.classPaths), digest: "abc123", source: "test" };
  const policies = { async resolve() { return resolved; } } as unknown as PolicyResolver;
  const evidence = await new ReviewOrchestrator({ github, model, policies, store }).review({ owner: "acme", repo: "service", number: 42, trigger: "test" });
  const audits = (store.db.prepare("SELECT details_json FROM audit_events WHERE event_type='review.shadow_merge'").all() as any[]).map((row) => JSON.parse(row.details_json));
  const auditValid = store.verifyAuditChain().valid;
  store.close();
  rmSync(directory, { recursive: true, force: true });
  return { evidence, calls, comments, audits, auditValid };
}

test("shadow mode records that it would merge an A3 agent docs change, and only approves", async () => {
  const { evidence, calls, comments, audits, auditValid } = await shadowReview();
  assert.equal(evidence?.verdict.wouldMerge, true);
  assert.equal(evidence?.verdict.action, "approve", "the merge switch is off");
  assert.deepEqual(evidence?.shadowMerge && { wouldMerge: evidence.shadowMerge.wouldMerge, blockers: evidence.shadowMerge.blockers }, { wouldMerge: true, blockers: [] });
  assert.equal(audits.length, 1);
  assert.equal(audits[0].wouldMerge, true);
  assert.equal(audits[0].headSha, "abc");
  assert.match(comments.join("\n"), /Shadow merge: the system would merge this change\. It does not merge yet; a person merges\./);
  assert.deepEqual(calls.filter((call) => call !== "comment"), ["label", "approve"], "no merge call is made");
  assert.equal(auditValid, true);
});

test("with the merge switch on, shadow mode still only approves", async () => {
  const { evidence, calls } = await shadowReview({ mergeEnabled: true });
  assert.equal(evidence?.verdict.action, "merge");
  assert.equal(evidence?.shadowMerge?.mergeSwitchOn, true);
  assert.equal(evidence?.approval.submitted, true);
  assert.deepEqual(calls.filter((call) => call !== "comment"), ["label", "approve"]);
});

test("an A3 change with a medium finding is recorded as would not merge, with the reason", async () => {
  const finding: Finding = {
    reviewerId: "docs-accuracy", ruleId: "stale-link", severity: "medium", confidence: 0.3, title: "Stale link",
    description: "The link points at a removed page.", evidence: "see old-page", recommendation: "Update the link.", file: "docs/typo.md", line: 1,
  };
  // Reviewers skip docs-only diffs, so this test puts a source file in the A3 class to get a finding.
  const { evidence, comments, audits } = await shadowReview({ path: "src/app.ts", classPaths: ["src/**"], findings: [{ ...finding, file: "src/app.ts" }] });
  assert.equal(evidence?.shadowMerge?.wouldMerge, false);
  assert.ok(evidence?.shadowMerge?.blockers.some((blocker) => /finding above low/.test(blocker)));
  assert.ok(!evidence?.shadowMerge?.blockers.includes("automatic merging is off for this repository"), "the switch is not a shadow blocker");
  assert.equal(audits.length, 1);
  assert.match(comments.join("\n"), /Shadow merge: the system would not merge this change: .*finding above low/);
});

test("a change below A3 records would not merge and says nothing in the comment", async () => {
  const { evidence, comments } = await shadowReview({ path: "src/app.ts" });
  assert.equal(evidence?.shadowMerge?.wouldMerge, false);
  assert.doesNotMatch(comments.join("\n"), /Shadow merge/);
});

function storeWithWouldMerge(): { store: EvidenceStore; directory: string; add: (number: number, sha: string, wouldMerge?: boolean, completedAt?: string) => void } {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-shadow-report-"));
  const store = new EvidenceStore(join(directory, "report.db"));
  const add = (number: number, sha: string, wouldMerge = true, completedAt = `2026-12-1${number % 10}T00:00:00Z`) => {
    const evidence = {
      schemaVersion: 1, runId: `run-${number}-${sha}`, trigger: "test",
      pullRequest: pullRequest({ number, headSha: sha, author: "factory-agent[bot]", authorType: "bot" }),
      policy: { version: 1, digest: "d" }, startedAt: completedAt, completedAt,
      checks: { status: "success", contexts: [], waitedMs: 0 }, reviewers: [],
      verdict: { risk: "low", decision: "approve", wouldMerge, mergeBlockers: [] },
      publication: { findingComments: [], riskLabelApplied: true }, approval: { attempted: true, submitted: true },
      costUsd: 0, budget: { dailyCostUsd: 0, dailyCeilingUsd: 1, monthlyCostUsd: 0, monthlyCeilingUsd: 1, exceeded: false, enforced: true },
      shadowMerge: { wouldMerge, blockers: [], mergeSwitchOn: false, recordedAt: completedAt },
      timeToFirstReviewMs: 0, diff: { files: 1, additions: 1, deletions: 1, truncated: false },
    } as unknown as ReviewEvidence;
    store.saveEvidence(evidence);
  };
  return { store, directory, add };
}

test("the shadow report compares each would-merge decision with what a person did", () => {
  const { store, directory, add } = storeWithWouldMerge();
  add(1, "s1"); store.markMerged("acme/service", 1, "2026-12-12T00:00:00Z", "leia", "s1");
  add(2, "s2"); store.markMerged("acme/service", 2, "2026-12-12T00:00:00Z", "leia", "s2-later");
  add(3, "s3"); store.markClosed("acme/service", 3, "2026-12-12T00:00:00Z", "leia");
  add(4, "s4"); store.markMerged("acme/service", 4, "2026-12-12T00:00:00Z", "leia", "s4"); store.recordRevert("acme/service", 99, 4, "2026-12-13T00:00:00Z");
  add(5, "s5");
  add(6, "s6"); store.markMerged("acme/service", 6, "2026-12-12T00:00:00Z", "leia");
  add(7, "s7", false); store.markMerged("acme/service", 7, "2026-12-12T00:00:00Z", "leia", "s7");

  const report = store.shadowReport();
  const outcomes = Object.fromEntries(report.decisions.map((decision) => [decision.prNumber, decision.outcome]));
  assert.deepEqual(outcomes, { 1: "agreed", 2: "changed", 3: "rejected", 4: "reverted", 5: "open", 6: "unverified" });
  assert.deepEqual(report.counts, { wouldMerge: 6, agreed: 1, changed: 1, rejected: 1, reverted: 1, open: 1, unverified: 1 });
  assert.equal(report.exit.met, false);
  assert.equal(report.exit.postMergeCiTracked, false);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

test("a PR's first would-merge SHA is the one judged, so commits added later count as changed", () => {
  const { store, directory, add } = storeWithWouldMerge();
  add(1, "first", true, "2026-12-10T00:00:00Z");
  add(1, "second", true, "2026-12-11T00:00:00Z");
  store.markMerged("acme/service", 1, "2026-12-12T00:00:00Z", "leia", "second");
  assert.equal(store.shadowReport().decisions[0].outcome, "changed");
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

test("the shadow exit rule needs 20 unchanged merges and nothing a person stopped", () => {
  const { store, directory, add } = storeWithWouldMerge();
  for (let number = 1; number <= 20; number += 1) {
    add(number, `s${number}`, true, `2026-12-${String(number).padStart(2, "0")}T00:00:00Z`);
    store.markMerged("acme/service", number, "2026-12-25T00:00:00Z", "leia", `s${number}`);
  }
  assert.equal(store.shadowReport().exit.met, true);
  add(21, "s21", true, "2026-12-21T12:00:00Z"); store.markClosed("acme/service", 21, "2026-12-25T00:00:00Z", "leia");
  assert.equal(store.shadowReport().exit.met, false);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});
