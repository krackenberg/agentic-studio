import { randomUUID } from "node:crypto";
import type { GitHubApi } from "./github/client.ts";
import { log } from "./logger.ts";
import type { ChangedFile, ReviewEvidence, ReviewPolicy } from "./domain.ts";
import { PolicyResolver } from "./policy.ts";
import { runCouncil } from "./reviewers/council.ts";
import type { ReviewModel } from "./reviewers/model.ts";
import { approvalBody, findingComment, MERGE_SWITCH_BLOCKER, verdictComment } from "./report.ts";
import { EvidenceStore } from "./store.ts";
import { determineVerdict } from "@krackenberg/factory-core";

export interface ReviewRequest { owner: string; repo: string; number: number; trigger: string; triggerActor?: string; triggerDeliveryId?: string }

export class ReviewOrchestrator {
  github: GitHubApi;
  model: ReviewModel;
  modelForPolicy?: (policy: ReviewPolicy) => ReviewModel;
  policies: PolicyResolver;
  store: EvidenceStore;
  publicBaseUrl?: string;

  constructor(options: { github: GitHubApi; model: ReviewModel; modelForPolicy?: (policy: ReviewPolicy) => ReviewModel; policies: PolicyResolver; store: EvidenceStore; publicBaseUrl?: string }) {
    this.github = options.github;
    this.model = options.model;
    this.modelForPolicy = options.modelForPolicy;
    this.policies = options.policies;
    this.store = options.store;
    this.publicBaseUrl = options.publicBaseUrl;
  }

  private async retry<T>(operation: () => Promise<T>, attempts = 3): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try { return await operation(); } catch (error) {
        lastError = error;
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, attempt * 250));
      }
    }
    throw lastError;
  }

  private findingKey(finding: ReviewEvidence["verdict"]["activeFindings"][number]): string {
    return [finding.reviewerId, finding.ruleId, finding.file ?? "", finding.line ?? ""].join(":");
  }

  /** The repository's spend this UTC day and month from stored reviews, plus a review not yet stored. */
  private spend(repository: string, unsavedCostUsd = 0): { dailyCostUsd: number; monthlyCostUsd: number } {
    const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
    const monthStart = new Date(Date.UTC(dayStart.getUTCFullYear(), dayStart.getUTCMonth(), 1));
    return {
      dailyCostUsd: Number((this.store.costSince(repository, dayStart.toISOString()) + unsavedCostUsd).toFixed(6)),
      monthlyCostUsd: Number((this.store.costSince(repository, monthStart.toISOString()) + unsavedCostUsd).toFixed(6)),
    };
  }

  private async publishAndApprove(evidence: ReviewEvidence, policy: ReviewPolicy, files: ChangedFile[], policyDigest?: string): Promise<ReviewEvidence> {
    const { owner, repo, number } = evidence.pullRequest;
    const current = await this.github.getPullRequest(owner, repo, number);
    if (current.headSha !== evidence.pullRequest.headSha) {
      evidence.publication.error = "head SHA changed before evidence publication";
      this.store.appendAudit("review.stale", "pr-3po", `${owner}/${repo}#${number}`, { runId: evidence.runId, reviewedSha: evidence.pullRequest.headSha, currentSha: current.headSha });
      this.store.saveEvidence(evidence);
      return evidence;
    }
    if (evidence.verdict.eligibleForAutoApproval && !evidence.approval.submitted) {
      evidence.checks = await this.github.waitForChecks(owner, repo, evidence.pullRequest.headSha, policy.checkWait);
      const spend = this.spend(`${owner}/${repo}`);
      evidence.budget = budgetRecord(spend, policy);
      evidence.verdict = determineVerdict({
        pullRequest: evidence.pullRequest, files, checks: evidence.checks, reviewerResults: evidence.reviewers,
        policy, evaluatedAt: new Date().toISOString(), diffTruncated: evidence.diff.truncated, commits: evidence.commits, spend,
      });
      evidence.policy = { version: policy.version, digest: policyDigest ?? evidence.policy.digest };
      this.store.saveEvidence(evidence);
      this.store.appendAudit("review.verdict_revalidated", "pr-3po", `${owner}/${repo}#${number}`, {
        runId: evidence.runId, headSha: evidence.pullRequest.headSha, risk: evidence.verdict.risk,
        decision: evidence.verdict.decision, checks: evidence.checks.status, policyVersion: policy.version,
      });
    }
    this.recordShadowMerge(evidence, policy);
    try {
      for (const finding of evidence.verdict.activeFindings) {
        const key = this.findingKey(finding);
        if (evidence.publication.findingComments.some((entry) => entry.key === key)) continue;
        const comment = await this.retry(() => this.github.createComment(owner, repo, number, findingComment(evidence.runId, finding)));
        this.store.registerFindingComment(comment.id, evidence.runId, finding.reviewerId, finding.ruleId);
        evidence.publication.findingComments.push({ key, commentId: comment.id });
        this.store.saveEvidence(evidence);
      }
      if (!evidence.publication.riskLabelApplied) {
        await this.retry(() => this.github.setRiskLabel(owner, repo, number, evidence.verdict.risk));
        evidence.publication.riskLabelApplied = true;
        this.store.saveEvidence(evidence);
      }
      if (!evidence.publication.verdictCommentId) {
        const comment = await this.retry(() => this.github.createComment(owner, repo, number, verdictComment(evidence.verdict, evidence.reviewers, evidence.runId, this.publicBaseUrl)));
        evidence.publication.verdictCommentId = comment.id;
        this.store.saveEvidence(evidence);
      }
      evidence.publication.error = undefined;
    } catch (error) {
      evidence.publication.error = error instanceof Error ? error.message : String(error);
      this.store.appendAudit("review.publication_failed", "pr-3po", `${owner}/${repo}#${number}`, { runId: evidence.runId, error: evidence.publication.error });
      this.store.saveEvidence(evidence);
      log("error", "GitHub evidence publication failed; approval withheld", { runId: evidence.runId, repository: `${owner}/${repo}`, prNumber: number, error: evidence.publication.error });
      return evidence;
    }

    if (evidence.verdict.eligibleForAutoApproval && !evidence.approval.submitted) {
      // Publication can take a while; a push during it must not inherit this approval.
      const latest = await this.github.getPullRequest(owner, repo, number);
      if (latest.headSha !== evidence.pullRequest.headSha) {
        evidence.approval.skippedReason = `head SHA changed to ${latest.headSha} before approval`;
        evidence.completedAt = new Date().toISOString();
        this.store.appendAudit("review.stale", "pr-3po", `${owner}/${repo}#${number}`, { runId: evidence.runId, stage: "approval", reviewedSha: evidence.pullRequest.headSha, currentSha: latest.headSha });
        this.store.saveEvidence(evidence);
        log("warn", "approval withheld because head SHA changed", { runId: evidence.runId, repository: `${owner}/${repo}`, prNumber: number, reviewedSha: evidence.pullRequest.headSha, currentSha: latest.headSha });
        return evidence;
      }
      evidence.approval.skippedReason = undefined;
      evidence.approval.attempted = true;
      evidence.approval.actor = "pr-3po";
      evidence.approval.commitSha = evidence.pullRequest.headSha;
      this.store.saveEvidence(evidence);
      try {
        await this.retry(() => this.github.approve(owner, repo, number, approvalBody(evidence), evidence.pullRequest.headSha));
        evidence.approval.submitted = true;
        evidence.approval.error = undefined;
        this.store.appendAudit("review.approved", "pr-3po", `${owner}/${repo}#${number}`, { runId: evidence.runId, headSha: evidence.pullRequest.headSha, commitId: evidence.pullRequest.headSha });
      } catch (error) {
        evidence.approval.error = error instanceof Error ? error.message : String(error);
        this.store.appendAudit("review.approval_failed", "pr-3po", `${owner}/${repo}#${number}`, { runId: evidence.runId, error: evidence.approval.error });
        log("error", "GitHub approval failed", { runId: evidence.runId, repository: `${owner}/${repo}`, prNumber: number, error: evidence.approval.error });
      }
      evidence.completedAt = new Date().toISOString();
      this.store.saveEvidence(evidence);
    }
    return evidence;
  }

  /**
   * Shadow mode: record whether the system would merge this head SHA, and audit each change of mind.
   * Nothing here calls GitHub. Automatic merging is not built, so even with the merge switch on, the change is only approved.
   */
  private recordShadowMerge(evidence: ReviewEvidence, policy: ReviewPolicy): void {
    const verdict = evidence.verdict;
    const wouldMerge = verdict.wouldMerge === true;
    const blockers = (verdict.mergeBlockers ?? []).filter((blocker) => blocker !== MERGE_SWITCH_BLOCKER);
    const previous = evidence.shadowMerge;
    if (previous && previous.wouldMerge === wouldMerge && previous.blockers.join("\n") === blockers.join("\n")) return;
    const { owner, repo, number } = evidence.pullRequest;
    evidence.shadowMerge = { wouldMerge, blockers, mergeSwitchOn: policy.merge.enabled, recordedAt: new Date().toISOString() };
    this.store.saveEvidence(evidence);
    this.store.appendAudit("review.shadow_merge", "pr-3po", `${owner}/${repo}#${number}`, {
      runId: evidence.runId, headSha: evidence.pullRequest.headSha, wouldMerge, blockers, mergeSwitchOn: policy.merge.enabled,
    });
    if (verdict.action === "merge") {
      log("warn", "merge switch is on but automatic merging is not built; approving only", { runId: evidence.runId, repository: `${owner}/${repo}`, prNumber: number });
    }
  }

  async review(request: ReviewRequest): Promise<ReviewEvidence | undefined> {
    const startedAt = new Date().toISOString();
    const runId = randomUUID();
    const repository = `${request.owner}/${request.repo}`;
    log("info", "review started", { runId, repository, prNumber: request.number, trigger: request.trigger });
    const [pullRequest, files, commits, resolved] = await Promise.all([
      this.github.getPullRequest(request.owner, request.repo, request.number),
      this.github.listFiles(request.owner, request.repo, request.number),
      this.github.listCommits(request.owner, request.repo, request.number),
      this.policies.resolve(request.owner, request.repo),
    ]);
    const prior = this.store.getReviewForSha(repository, request.number, pullRequest.headSha);
    if (prior) {
      log("info", "review already exists for head SHA", { runId: prior.runId, repository, prNumber: request.number, headSha: pullRequest.headSha });
      return this.publishAndApprove(prior, resolved.policy, files, resolved.digest);
    }

    const checks = await this.github.waitForChecks(request.owner, request.repo, pullRequest.headSha, resolved.policy.checkWait);
    const current = await this.github.getPullRequest(request.owner, request.repo, request.number);
    if (current.headSha !== pullRequest.headSha) {
      this.store.appendAudit("review.stale", "pr-3po", `${repository}#${request.number}`, { runId, reviewedSha: pullRequest.headSha, currentSha: current.headSha });
      log("warn", "review abandoned because head SHA changed", { runId, repository, prNumber: request.number, reviewedSha: pullRequest.headSha, currentSha: current.headSha });
      return undefined;
    }

    const council = await runCouncil({
      model: this.modelForPolicy?.(resolved.policy) ?? this.model,
      pullRequest,
      files,
      maximumDiffCharacters: resolved.policy.maxDiffCharacters,
    });
    const diffIncomplete = council.diffTruncated || files.length < pullRequest.changedFiles;
    const reviewCost = Number(council.results.reduce((sum, result) => sum + result.estimatedCostUsd, 0).toFixed(6));
    const spend = this.spend(repository, reviewCost);
    const verdict = determineVerdict({
      pullRequest,
      files,
      checks,
      reviewerResults: council.results,
      policy: resolved.policy,
      evaluatedAt: new Date().toISOString(),
      diffTruncated: diffIncomplete,
      commits,
      spend,
    });
    const completedAt = new Date().toISOString();
    const evidence: ReviewEvidence = {
      schemaVersion: 1,
      runId,
      trigger: request.trigger,
      triggerActor: request.triggerActor,
      triggerDeliveryId: request.triggerDeliveryId,
      pullRequest,
      commits,
      policy: { version: resolved.policy.version, digest: resolved.digest },
      startedAt,
      completedAt,
      checks,
      reviewers: council.results,
      verdict,
      publication: { findingComments: [], riskLabelApplied: false },
      approval: { attempted: false, submitted: false },
      costUsd: reviewCost,
      budget: budgetRecord(spend, resolved.policy),
      timeToFirstReviewMs: Math.max(0, Date.now() - new Date(pullRequest.createdAt).getTime()),
      diff: {
        files: files.length,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        truncated: diffIncomplete,
      },
    };

    // Persist before external writes so every comment and approval refers to durable evidence.
    this.store.saveEvidence(evidence);
    this.store.appendAudit("review.verdict", "pr-3po", `${repository}#${request.number}`, {
      runId, headSha: pullRequest.headSha, risk: verdict.risk, decision: verdict.decision,
      policyVersion: resolved.policy.version, policyDigest: resolved.digest,
    });

    await this.publishAndApprove(evidence, resolved.policy, files, resolved.digest);
    log("info", "review completed", { runId, repository, prNumber: request.number, risk: evidence.verdict.risk, decision: evidence.verdict.decision, approved: evidence.approval.submitted, costUsd: evidence.costUsd });
    return evidence;
  }
}

export class ReviewCoordinator {
  createOrchestrator: (installationId: number) => Promise<ReviewOrchestrator>;
  inFlight = new Map<string, Promise<ReviewEvidence | undefined>>();
  pending = new Map<string, { installationId: number; request: ReviewRequest }>();
  retryAttempts = new Map<string, number>();

  constructor(createOrchestrator: (installationId: number) => Promise<ReviewOrchestrator>) {
    this.createOrchestrator = createOrchestrator;
  }

  dispatch(installationId: number, request: ReviewRequest): Promise<ReviewEvidence | undefined> {
    const key = `${request.owner}/${request.repo}#${request.number}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      this.pending.set(key, { installationId, request });
      return existing;
    }
    const scheduleRetry = (reason: string): void => {
      const attempt = (this.retryAttempts.get(key) ?? 0) + 1;
      if (attempt > 4) {
        log("error", "review retry limit exhausted; operator attention required", { key, reason });
        return;
      }
      this.retryAttempts.set(key, attempt);
      log("warn", "review retry scheduled", { key, attempt, reason });
      setTimeout(() => void this.dispatch(installationId, request), attempt * 5_000);
    };
    const task = this.createOrchestrator(installationId)
      .then((orchestrator) => orchestrator.review(request))
      .then((evidence) => {
        if (evidence?.publication.error) scheduleRetry(evidence.publication.error);
        else if (evidence?.verdict.eligibleForAutoApproval && evidence.approval.error) scheduleRetry(evidence.approval.error);
        else this.retryAttempts.delete(key);
        return evidence;
      })
      .catch((error) => {
        log("error", "review job failed", { key, error: error instanceof Error ? error.stack : String(error) });
        scheduleRetry(error instanceof Error ? error.message : String(error));
        return undefined;
      })
      .finally(() => {
        this.inFlight.delete(key);
        const pending = this.pending.get(key);
        if (pending) {
          this.pending.delete(key);
          void this.dispatch(pending.installationId, pending.request);
        }
      });
    this.inFlight.set(key, task);
    return task;
  }
}

function budgetRecord(spend: { dailyCostUsd: number; monthlyCostUsd: number }, policy: ReviewPolicy): ReviewEvidence["budget"] {
  return {
    dailyCostUsd: spend.dailyCostUsd, dailyCeilingUsd: policy.budget.dailyUsdCeiling,
    monthlyCostUsd: spend.monthlyCostUsd, monthlyCeilingUsd: policy.budget.monthlyUsdCeiling,
    exceeded: spend.dailyCostUsd > policy.budget.dailyUsdCeiling || spend.monthlyCostUsd > policy.budget.monthlyUsdCeiling,
    enforced: policy.budget.enforce,
  };
}
