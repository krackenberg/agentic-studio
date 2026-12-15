import { SEVERITY_ORDER } from "./finding.js";
import { matchesGlob } from "./glob.js";
import { AUTONOMY_LEVELS, agentAuthorship, classifyChange } from "./autonomy.js";

// The only place a pass/fail decision is made. Models supply findings; this code decides.

/**
 * @param {import("./index.d.ts").Finding} finding
 * @param {import("./index.d.ts").Suppression[]} suppressions
 * @param {string} evaluatedAt
 */
function activeSuppression(finding, suppressions, evaluatedAt) {
  const now = new Date(evaluatedAt).getTime();
  return suppressions.find((entry) =>
    entry.reviewerId === finding.reviewerId &&
    entry.ruleId === finding.ruleId &&
    new Date(entry.expiresAt).getTime() > now,
  );
}

/**
 * The blocking rule, on its own so a gate without pull-request context applies it exactly.
 * @param {import("./index.d.ts").Finding} finding
 * @param {Pick<import("./index.d.ts").ReviewPolicy["autoApprove"], "maximumFindingSeverity" | "minimumConfidenceForBlockingFinding">} autoApprove
 */
export function isBlockingFinding(finding, autoApprove) {
  return finding.confidence >= autoApprove.minimumConfidenceForBlockingFinding &&
    SEVERITY_ORDER[finding.severity] > SEVERITY_ORDER[autoApprove.maximumFindingSeverity];
}

/**
 * @param {import("./index.d.ts").VerdictInput} input
 * @returns {import("./index.d.ts").Verdict}
 */
export function determineVerdict(input) {
  const { policy, pullRequest, checks, reviewerResults } = input;
  /** @type {import("./index.d.ts").Verdict["suppressedFindings"]} */
  const suppressedFindings = [];
  /** @type {import("./index.d.ts").Finding[]} */
  const activeFindings = [];
  for (const finding of reviewerResults.flatMap((result) => result.findings)) {
    const suppression = activeSuppression(finding, policy.suppressions, input.evaluatedAt);
    if (suppression) suppressedFindings.push({ finding, suppression });
    else activeFindings.push(finding);
  }

  const scoredFindings = activeFindings.filter((finding) => finding.confidence >= policy.risk.minimumFindingConfidence);
  const score = Number(scoredFindings.reduce(
    (total, finding) => total + policy.risk.severityWeights[finding.severity] * finding.confidence,
    0,
  ).toFixed(3));

  const classification = classifyChange(input.files, policy);
  const authorship = agentAuthorship(pullRequest, input.commits, policy.agentIdentities);
  const autonomous = AUTONOMY_LEVELS.indexOf(classification.autonomyLevel) >= AUTONOMY_LEVELS.indexOf("A2");
  const classLabel = `${classification.classes.join(", ") || "no files"} (${classification.autonomyLevel})`;

  /** @type {string[]} */
  const hardStops = [];
  // A configured agent identity may author a PR in a class that has earned A2. Any other bot may not.
  const agentPrAuthor = policy.agentIdentities.some((identity) => identity.toLowerCase() === pullRequest.author.toLowerCase());
  if (policy.autoApprove.denyBotAuthors && pullRequest.authorType === "bot" && !(agentPrAuthor && autonomous)) {
    hardStops.push("PR author is non-human; separation of duties requires human approval");
  }
  if (authorship.unknown) hardStops.push("commit authors could not all be read, so agent authorship is unknown");
  if (authorship.agentAuthored && !autonomous) {
    hardStops.push(`agent-authored change (${authorship.matches.join("; ")}) in class ${classLabel}; agent changes need A2 for approval`);
  }
  if (policy.budget.enforce) {
    const { spend } = input;
    if (!spend || !Number.isFinite(spend.dailyCostUsd) || !Number.isFinite(spend.monthlyCostUsd)) {
      hardStops.push("model spend is unknown, so the budget cannot be checked");
    } else {
      if (spend.dailyCostUsd > policy.budget.dailyUsdCeiling) hardStops.push(`daily model spend $${spend.dailyCostUsd.toFixed(2)} exceeds the $${policy.budget.dailyUsdCeiling} budget`);
      if (spend.monthlyCostUsd > policy.budget.monthlyUsdCeiling) hardStops.push(`monthly model spend $${spend.monthlyCostUsd.toFixed(2)} exceeds the $${policy.budget.monthlyUsdCeiling} budget`);
    }
  }
  if (policy.autoApprove.denyDrafts && pullRequest.draft) hardStops.push("PR is a draft");
  if (input.diffTruncated) hardStops.push("diff exceeded review context limit");
  for (const file of input.files) {
    if (!file.patch) hardStops.push(`${file.path} has no reviewable text patch`);
    const rule = [...policy.neverAutoApprovePaths, ...policy.alwaysRequireHuman].find((candidate) => matchesGlob(file.path, candidate.pattern));
    if (rule) hardStops.push(`${file.path} matches human-only rule ${rule.pattern}: ${rule.reason}`);
    const contentRule = policy.alwaysRequireHumanContent.find((candidate) => new RegExp(candidate.pattern, "i").test(file.patch));
    if (contentRule) hardStops.push(`${file.path} matches human-only content rule: ${contentRule.reason}`);
  }
  const failedReviewers = reviewerResults.filter((result) => result.status === "failed");
  if (policy.autoApprove.requireAllApplicableReviewers && failedReviewers.length > 0) {
    hardStops.push(`applicable reviewers failed: ${failedReviewers.map((result) => result.reviewerId).join(", ")}`);
  }
  const securityFinding = scoredFindings.find((finding) =>
    policy.securityReviewerIds.includes(finding.reviewerId) && SEVERITY_ORDER[finding.severity] >= SEVERITY_ORDER.medium,
  );
  if (securityFinding) hardStops.push(`security-sensitive finding: ${securityFinding.title}`);

  /** @type {import("./index.d.ts").RiskGrade} */
  let risk = score >= policy.risk.highScore ? "high" : score >= policy.risk.mediumScore ? "medium" : "low";
  if (scoredFindings.some((finding) => finding.severity === "critical" || finding.severity === "high")) risk = "high";
  else if (scoredFindings.some((finding) => finding.severity === "medium") && risk === "low") risk = "medium";
  if (hardStops.length > 0 && risk === "low") risk = "medium";

  const blockingFinding = activeFindings.find((finding) => isBlockingFinding(finding, policy.autoApprove));
  const eligibleForAutoApproval = policy.autoApprove.enabled &&
    checks.status === "success" && risk === "low" && hardStops.length === 0 && !blockingFinding;

  const reasons = [
    `risk score ${score} (medium >= ${policy.risk.mediumScore}, high >= ${policy.risk.highScore})`,
    `${activeFindings.length} active and ${suppressedFindings.length} suppressed findings`,
    checks.status === "success" ? "all required checks passed" : `checks are ${checks.status}`,
    ...hardStops,
  ];
  // Merging (A3) needs everything approval needs, plus stricter rules that hold at any confidence
  // and whatever the approval settings. Each blocker is a reason; none is a hard stop for approval.
  /** @type {string[]} */
  const mergeBlockers = [];
  if (!eligibleForAutoApproval) mergeBlockers.push("not eligible for automatic approval");
  if (classification.autonomyLevel !== "A3") mergeBlockers.push(`class ${classLabel} is below A3`);
  if (!authorship.agentAuthored || authorship.unknown) mergeBlockers.push("only agent-authored changes may merge automatically");
  const aboveLow = activeFindings.find((finding) => SEVERITY_ORDER[finding.severity] > SEVERITY_ORDER.low);
  if (aboveLow) mergeBlockers.push(`finding above low: ${aboveLow.title}`);
  if (failedReviewers.length > 0) mergeBlockers.push("an applicable reviewer failed");
  for (const file of input.files) {
    const rule = policy.neverMergePaths.find((candidate) => matchesGlob(file.path, candidate.pattern));
    if (rule) mergeBlockers.push(`${file.path} never merges automatically (${rule.pattern}: ${rule.reason})`);
  }
  if (pullRequest.draft) mergeBlockers.push("PR is a draft");
  if (checks.status !== "success") mergeBlockers.push(`checks are ${checks.status}`);
  const changedLines = input.files.reduce((total, file) => total + file.additions + file.deletions, 0);
  if (changedLines > policy.merge.maxChangedLines) mergeBlockers.push(`${changedLines} changed lines exceed the ${policy.merge.maxChangedLines}-line merge limit`);
  if (input.files.length > policy.merge.maxFiles) mergeBlockers.push(`${input.files.length} files exceed the ${policy.merge.maxFiles}-file merge limit`);
  const wouldMerge = mergeBlockers.length === 0;
  if (!policy.merge.enabled) mergeBlockers.push("automatic merging is off for this repository");

  /** @type {import("./index.d.ts").Verdict["decision"]} */
  let decision = eligibleForAutoApproval ? "approve" : "human_review_required";
  if (checks.status === "failure" || checks.status === "timed_out") decision = "checks_failed";
  else if (checks.status === "pending") decision = "checks_pending";

  return {
    risk,
    eligibleForAutoApproval,
    decision,
    score,
    activeFindings,
    suppressedFindings,
    reasons,
    hardStops: [...new Set(hardStops)],
    policyVersion: policy.version,
    changeClasses: classification.classes,
    autonomyLevel: classification.autonomyLevel,
    agentAuthored: authorship.agentAuthored || authorship.unknown,
    action: mergeBlockers.length === 0 ? "merge" : eligibleForAutoApproval ? "approve" : "comment",
    wouldMerge,
    mergeBlockers,
  };
}
