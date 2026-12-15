import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ReviewEvidence } from "../src/domain.ts";
import { syncFindingReactions } from "../src/feedback.ts";
import type { CommentReaction } from "../src/github/client.ts";
import { EvidenceStore } from "../src/store.ts";
import { policy, pullRequest } from "./helpers.ts";

function evidence(runId: string, completedAt: string): ReviewEvidence {
  const pr = pullRequest();
  return {
    schemaVersion: 1, runId, trigger: "test", pullRequest: pr, policy: { version: 1, digest: "d" },
    startedAt: completedAt, completedAt, checks: { status: "success", contexts: [], waitedMs: 0 }, reviewers: [],
    verdict: { risk: "low", eligibleForAutoApproval: false, decision: "human_review_required", score: 0, activeFindings: [], suppressedFindings: [], reasons: [], hardStops: [], policyVersion: policy().version, changeClasses: ["docs"], autonomyLevel: "A2", agentAuthored: false, action: "comment", wouldMerge: false, mergeBlockers: [] },
    publication: { findingComments: [], riskLabelApplied: true }, approval: { attempted: false, submitted: false },
    costUsd: 0, budget: { dailyCostUsd: 0, dailyCeilingUsd: 1, monthlyCostUsd: 0, monthlyCeilingUsd: 1, exceeded: false },
    timeToFirstReviewMs: 0, diff: { files: 1, additions: 1, deletions: 1, truncated: false },
  };
}

test("reaction polling records human feedback once and skips bots", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-feedback-"));
  const store = new EvidenceStore(join(directory, "feedback.db"));
  const now = new Date("2026-12-13T00:00:00Z");
  store.saveEvidence(evidence("run-recent", "2026-12-10T00:00:00Z"));
  store.registerFindingComment(11, "run-recent", "correctness", "off-by-one");
  const reactions: Record<number, CommentReaction[]> = {
    11: [
      { content: "+1", user: "leia", userType: "human", createdAt: "2026-12-11T00:00:00Z" },
      { content: "-1", user: "han", userType: "human", createdAt: "2026-12-11T00:01:00Z" },
      { content: "+1", user: "ci[bot]", userType: "bot", createdAt: "2026-12-11T00:02:00Z" },
    ],
  };
  const calls: number[] = [];
  const githubFor = async () => ({ async listCommentReactions(_o: string, _r: string, id: number) { calls.push(id); return reactions[id] ?? []; } });

  const first = await syncFindingReactions({ store, githubFor, now });
  assert.deepEqual(first, { comments: 1, recorded: 2, failedRepositories: [] });
  const second = await syncFindingReactions({ store, githubFor, now });
  assert.equal(second.recorded, 0, "a repeated poll must not double-count");
  const audits = store.db.prepare("SELECT COUNT(*) n FROM audit_events WHERE event_type='finding.reaction'").get() as any;
  assert.equal(Number(audits.n), 2, "a repeated poll must not add audit events");

  const digest = store.weeklyDigest(7);
  assert.deepEqual(digest.findings.map((f) => [f.reviewerId, f.ruleId, f.positive, f.negative]), [["correctness", "off-by-one", 1, 1]]);
  assert.equal(store.verifyAuditChain().valid, true);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

test("reaction polling ignores runs outside the lookback window and reports repository failures", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-feedback-"));
  const store = new EvidenceStore(join(directory, "feedback.db"));
  store.saveEvidence(evidence("run-old", "2026-01-01T00:00:00Z"));
  store.registerFindingComment(12, "run-old", "correctness", "old");
  const none = await syncFindingReactions({ store, now: new Date("2026-12-13T00:00:00Z"), githubFor: async () => { throw new Error("should not be called"); } });
  assert.deepEqual(none, { comments: 0, recorded: 0, failedRepositories: [] });

  const failed = await syncFindingReactions({ store, lookbackDays: 400, now: new Date("2026-12-13T00:00:00Z"), githubFor: async () => { throw new Error("no installation"); } });
  assert.deepEqual(failed, { comments: 1, recorded: 0, failedRepositories: ["acme/service"] });
  store.close();
  rmSync(directory, { recursive: true, force: true });
});
