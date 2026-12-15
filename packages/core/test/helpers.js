
/** @param {Partial<import("../src/index.d.ts").ReviewPolicy>} [overrides] @returns {import("../src/index.d.ts").ReviewPolicy} */
export function policy(overrides = {}) {
  /** @type {import("../src/index.d.ts").ReviewPolicy} */
  const value = {
    version: 1,
    model: "test-model",
    modelPricing: { inputUsdPerMillion: 1, outputUsdPerMillion: 2 },
    maxDiffCharacters: 100_000,
    checkWait: { timeoutSeconds: 30, pollSeconds: 1, minimumCompletedChecks: 1, requiredContexts: [] },
    risk: {
      mediumScore: 2.2, highScore: 5.5, minimumFindingConfidence: 0.45,
      severityWeights: { info: 0.15, low: 0.5, medium: 1.5, high: 4, critical: 8 },
    },
    autoApprove: {
      enabled: true, maximumFindingSeverity: "low", minimumConfidenceForBlockingFinding: 0.6,
      requireAllApplicableReviewers: true, denyBotAuthors: true, denyDrafts: true,
    },
    budget: { dailyUsdCeiling: 100, monthlyUsdCeiling: 2000, enforce: false },
    merge: { enabled: false, maxChangedLines: 300, maxFiles: 20 },
    neverMergePaths: [],
    changeClasses: [],
    defaultAutonomy: "A1",
    agentIdentities: [],
    alwaysRequireHuman: [{ pattern: "src/auth/**", reason: "auth boundary" }],
    neverAutoApprovePaths: [],
    alwaysRequireHumanContent: [],
    securityReviewerIds: ["security-tenant-isolation", "supply-chain"],
    suppressions: [],
  };
  return { ...value, ...overrides };
}

/** @param {Partial<import("../src/index.d.ts").PullRequestRef>} [overrides] @returns {import("../src/index.d.ts").PullRequestRef} */
export function pullRequest(overrides = {}) {
  return {
    owner: "acme", repo: "service", number: 42, headSha: "abc", baseSha: "def", author: "leia",
    authorType: "human", title: "A safe change", body: "", draft: false,
    htmlUrl: "https://github.com/acme/service/pull/42", createdAt: "2026-08-12T00:00:00Z", changedFiles: 1, ...overrides,
  };
}

/** @param {string} reviewerId @param {import("../src/index.d.ts").Finding[]} [findings] @returns {import("../src/index.d.ts").ReviewerResult} */
export function completed(reviewerId, findings = []) {
  return { reviewerId, status: "completed", findings, durationMs: 1, inputTokens: 10, outputTokens: 2, estimatedCostUsd: 0.001 };
}
