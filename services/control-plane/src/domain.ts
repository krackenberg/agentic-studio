// Shared review types live in @krackenberg/factory-core; ReviewEvidence is the control plane's own record.
import type { CheckState, CommitIdentities, PullRequestRef, ReviewerResult, Verdict } from "@krackenberg/factory-core";

export type {
  AutonomyLevel, ChangeClass, ChangedFile, CheckState, CommitIdentities, CommitIdentity, Finding, PolicyContentRule, PolicyPathRule, PullRequestRef, ReviewerResult,
  ReviewerSpec, ReviewPolicy, RiskGrade, Severity, Suppression, Verdict, VerdictInput,
} from "@krackenberg/factory-core";

export interface ReviewEvidence {
  schemaVersion: 1;
  runId: string;
  trigger: string;
  triggerActor?: string;
  triggerDeliveryId?: string;
  pullRequest: PullRequestRef;
  /** The PR's commit authors and committers, read before the verdict. Absent on records made before agent detection. */
  commits?: CommitIdentities;
  policy: { version: number; digest: string };
  startedAt: string;
  completedAt: string;
  checks: CheckState;
  reviewers: ReviewerResult[];
  verdict: Verdict;
  publication: {
    findingComments: Array<{ key: string; commentId: number }>;
    riskLabelApplied: boolean;
    verdictCommentId?: number;
    error?: string;
  };
  approval: { attempted: boolean; submitted: boolean; actor?: string; commitSha?: string; skippedReason?: string; error?: string };
  costUsd: number;
  /** enforced is absent on records made before budget enforcement. */
  budget: { dailyCostUsd: number; dailyCeilingUsd: number; monthlyCostUsd: number; monthlyCeilingUsd: number; exceeded: boolean; enforced?: boolean };
  /**
   * Shadow merge: whether the system would have merged this head SHA. It never merges; a person does.
   * blockers leaves out the merge switch. Absent on records made before shadow mode.
   */
  shadowMerge?: { wouldMerge: boolean; blockers: string[]; mergeSwitchOn: boolean; recordedAt: string };
  timeToFirstReviewMs: number;
  diff: { files: number; additions: number; deletions: number; truncated: boolean };
}
