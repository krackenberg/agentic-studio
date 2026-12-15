// Types for @krackenberg/factory-core. The implementation is plain JavaScript so it runs
// unbuilt under Node, from the CLI's .mjs scripts and from the control plane's TypeScript.

export type Severity = "info" | "low" | "medium" | "high" | "critical";
export type RiskGrade = "low" | "medium" | "high";
/** A0 comment only, A1 draft PR, A2 approve if low risk, A3 merge if low risk and every merge rule holds. */
export type AutonomyLevel = "A0" | "A1" | "A2" | "A3";

export interface ChangeClass {
  /** kebab-case */
  id: string;
  /** Glob patterns; a file in several classes takes the strictest level. */
  paths: string[];
  autonomy: AutonomyLevel;
  reason?: string;
}

/** Who wrote and committed one commit of a PR, as GitHub reports it. */
export interface CommitIdentity {
  sha: string;
  authorLogin: string | null;
  authorEmail: string;
  committerLogin: string | null;
  committerEmail: string;
}

/** complete is false when the list could not be read in full (GitHub lists at most 250 commits). */
export interface CommitIdentities {
  identities: CommitIdentity[];
  complete: boolean;
}

export interface ChangeClassification {
  classes: string[];
  autonomyLevel: AutonomyLevel;
  files: Array<{ path: string; classes: string[]; autonomyLevel: AutonomyLevel }>;
}

export interface AgentAuthorship {
  agentAuthored: boolean;
  /** Agent identities are configured but the commit list is missing or incomplete. */
  unknown: boolean;
  matches: string[];
}

export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  headSha: string;
  baseSha: string;
  author: string;
  authorType: "human" | "bot";
  title: string;
  body: string;
  draft: boolean;
  htmlUrl: string;
  createdAt: string;
  changedFiles: number;
}

export interface ChangedFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}

export interface Finding {
  reviewerId: string;
  ruleId: string;
  title: string;
  description: string;
  severity: Severity;
  confidence: number;
  file?: string;
  line?: number;
  recommendation: string;
  evidence: string;
}

export interface ReviewerResult {
  reviewerId: string;
  status: "completed" | "skipped" | "failed";
  skipReason?: string;
  findings: Finding[];
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  model?: string;
  error?: string;
}

export interface CheckState {
  status: "success" | "failure" | "pending" | "timed_out";
  contexts: Array<{ name: string; status: string; conclusion: string | null }>;
  waitedMs: number;
}

export interface PolicyPathRule { pattern: string; reason: string }
export interface PolicyContentRule { pattern: string; reason: string }
export interface Suppression {
  reviewerId: string;
  ruleId: string;
  reason: string;
  approvedBy: string;
  expiresAt: string;
}

export interface ReviewPolicy {
  version: number;
  model: string;
  modelPricing: { inputUsdPerMillion: number; outputUsdPerMillion: number };
  maxDiffCharacters: number;
  checkWait: { timeoutSeconds: number; pollSeconds: number; minimumCompletedChecks: number; requiredContexts: string[] };
  risk: {
    mediumScore: number;
    highScore: number;
    minimumFindingConfidence: number;
    severityWeights: Record<Severity, number>;
  };
  autoApprove: {
    enabled: boolean;
    maximumFindingSeverity: Severity;
    minimumConfidenceForBlockingFinding: number;
    requireAllApplicableReviewers: boolean;
    denyBotAuthors: boolean;
    denyDrafts: boolean;
  };
  /** With enforce on, spend above either ceiling blocks auto-approval. Reviews still run. */
  budget: { dailyUsdCeiling: number; monthlyUsdCeiling: number; enforce: boolean };
  /** Per-path autonomy. Agent-authored changes need A2 to be approved. */
  changeClasses: ChangeClass[];
  /**
   * Automatic merging (A3). A class may be A3, but nothing merges unless enabled is true and every
   * merge rule holds. With enabled false an A3 class behaves exactly like A2.
   */
  merge: { enabled: boolean; maxChangedLines: number; maxFiles: number };
  /** Paths that never merge automatically, whatever their class. Inherited: repositories may only extend it. */
  neverMergePaths: PolicyPathRule[];
  /** Level for a file no class matches. Never A3: merging must be granted to a named class. */
  defaultAutonomy: AutonomyLevel;
  /** GitHub logins and commit emails that identify an agent. Inherited: repositories may only extend it. */
  agentIdentities: string[];
  alwaysRequireHuman: PolicyPathRule[];
  neverAutoApprovePaths: PolicyPathRule[];
  alwaysRequireHumanContent: PolicyContentRule[];
  securityReviewerIds: string[];
  suppressions: Suppression[];
}

export interface VerdictInput {
  pullRequest: PullRequestRef;
  files: ChangedFile[];
  checks: CheckState;
  reviewerResults: ReviewerResult[];
  policy: ReviewPolicy;
  evaluatedAt: string;
  diffTruncated: boolean;
  /** The PR's commits. When agentIdentities is nonempty, a missing or incomplete list is a hard stop. */
  commits?: CommitIdentities;
  /** The repository's model spend for the current UTC day and month, including this review. Required when budget.enforce is on. */
  spend?: Spend;
}

export interface Spend {
  dailyCostUsd: number;
  monthlyCostUsd: number;
}

export interface Verdict {
  risk: RiskGrade;
  eligibleForAutoApproval: boolean;
  decision: "approve" | "human_review_required" | "checks_failed" | "checks_pending";
  score: number;
  activeFindings: Finding[];
  suppressedFindings: Array<{ finding: Finding; suppression: Suppression }>;
  reasons: string[];
  hardStops: string[];
  policyVersion: number;
  /** Classes the change's files fall in, including "human-only" and "unclassified". */
  changeClasses: string[];
  /** The strictest level among the change's files. */
  autonomyLevel: AutonomyLevel;
  /** An agent identity took part, or the commit list could not be read in full. */
  agentAuthored: boolean;
  /** What the control plane may do: leave it to a person (comment), approve, or approve and merge. */
  action: "comment" | "approve" | "merge";
  /** True when every merge rule holds except, possibly, the merge switch. Shadow mode records this. */
  wouldMerge: boolean;
  /** Why the change may not merge. Empty when action is "merge". */
  mergeBlockers: string[];
}

export interface ReviewerSpec {
  id: string;
  name: string;
  lens: string;
  pathPatterns?: string[];
  contentPattern?: RegExp;
  always?: boolean;
}

export declare const SEVERITIES: readonly Severity[];
export declare const SEVERITY_ORDER: Readonly<Record<Severity, number>>;
export declare const findingsJsonSchema: Readonly<Record<string, unknown>>;
export declare function validateFinding(raw: unknown, reviewerId: string): Finding;
export declare function validateFindingsDocument(raw: unknown, reviewerId: string): Finding[];
export declare function findingFingerprint(finding: Pick<Finding, "reviewerId" | "ruleId" | "file" | "evidence">): string;

export type RulingDisposition = "dismissed" | "non-blocking" | "upheld" | "fixed";

/** A person's decision about one finding fingerprint. dismissed and non-blocking clear it. */
export interface Ruling {
  fingerprint: string;
  disposition: RulingDisposition;
  reason: string;
  ruledBy: string;
  ruledAt: string;
}

export interface FindingGroup {
  fingerprint: string;
  /** The first finding with this fingerprint. */
  finding: Finding;
  occurrences: Finding[];
  ruling?: Ruling;
}

export declare const RULING_DISPOSITIONS: readonly RulingDisposition[];
export declare function groupByFingerprint(findings: Finding[]): FindingGroup[];
export declare function validateRulings(raw: unknown): Ruling[];
export declare function applyRulings(findings: Finding[], rulings: Ruling[]): { open: FindingGroup[]; cleared: FindingGroup[] };

export declare const INHERITED_RULE_LISTS: readonly string[];
export declare function mergePolicy(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown>;
export declare function layerPolicy(base: Record<string, unknown>, override?: Record<string, unknown>): ReviewPolicy;
export declare function validatePolicy(policy: ReviewPolicy, now?: Date): void;
export declare function policyDigest(policy: ReviewPolicy): string;

export declare function determineVerdict(input: VerdictInput): Verdict;
export declare function isBlockingFinding(
  finding: Finding,
  autoApprove: Pick<ReviewPolicy["autoApprove"], "maximumFindingSeverity" | "minimumConfidenceForBlockingFinding">,
): boolean;

export declare const AUTONOMY_LEVELS: readonly AutonomyLevel[];
export declare function classifyChange(files: Pick<ChangedFile, "path">[], policy: ReviewPolicy): ChangeClassification;
export declare function agentAuthorship(
  pullRequest: Pick<PullRequestRef, "author">,
  commits: CommitIdentities | undefined,
  agentIdentities: string[],
): AgentAuthorship;

export declare const reviewerCatalog: readonly ReviewerSpec[];
export declare function reviewerApplies(spec: ReviewerSpec, files: ChangedFile[]): { applies: boolean; reason?: string };
export declare function reviewerSystemPrompt(spec: ReviewerSpec): string;

export declare function globToRegex(glob: string): RegExp;
export declare function matchesGlob(path: string, pattern: string): boolean;
export declare function anyPathMatches(paths: string[], patterns: string[]): boolean;
