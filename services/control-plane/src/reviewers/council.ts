import type { ChangedFile, PullRequestRef, ReviewerResult } from "../domain.ts";
import { reviewerApplies, reviewerCatalog } from "@krackenberg/factory-core";
import type { ReviewerSpec } from "../domain.ts";
import type { ReviewModel } from "./model.ts";

export function renderDiff(files: ChangedFile[], maximumCharacters: number): { text: string; truncated: boolean } {
  let text = "";
  let truncated = false;
  for (const file of files) {
    const section = `\n### ${file.path} (${file.status}, +${file.additions}/-${file.deletions})\n${file.patch || "(binary or patch unavailable)"}\n`;
    if (text.length + section.length > maximumCharacters) {
      const remaining = Math.max(0, maximumCharacters - text.length);
      text += section.slice(0, remaining);
      truncated = true;
      break;
    }
    text += section;
  }
  return { text, truncated };
}

async function runOne(
  spec: ReviewerSpec,
  model: ReviewModel,
  pullRequest: PullRequestRef,
  files: ChangedFile[],
  diff: string,
  timeoutMs: number,
): Promise<ReviewerResult> {
  const started = performance.now();
  const relevance = reviewerApplies(spec, files);
  if (!relevance.applies) {
    return { reviewerId: spec.id, status: "skipped", skipReason: relevance.reason, findings: [], durationMs: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await model.review(spec, pullRequest, diff, controller.signal);
    return { reviewerId: spec.id, status: "completed", findings: response.findings, durationMs: Math.round(performance.now() - started), inputTokens: response.inputTokens, outputTokens: response.outputTokens, estimatedCostUsd: response.estimatedCostUsd, model: response.model };
  } catch (error) {
    return { reviewerId: spec.id, status: "failed", findings: [], durationMs: Math.round(performance.now() - started), inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timeout);
  }
}

export async function runCouncil(options: {
  model: ReviewModel;
  pullRequest: PullRequestRef;
  files: ChangedFile[];
  maximumDiffCharacters: number;
  reviewerTimeoutMs?: number;
  catalog?: readonly ReviewerSpec[];
}): Promise<{ results: ReviewerResult[]; diffTruncated: boolean }> {
  const rendered = renderDiff(options.files, options.maximumDiffCharacters);
  const catalog: readonly ReviewerSpec[] = options.catalog ?? reviewerCatalog;
  // Promise.all is intentional: specialists are independent and must not anchor on one another.
  const results = await Promise.all(catalog.map((spec) => runOne(
    spec,
    options.model,
    options.pullRequest,
    options.files,
    rendered.text,
    options.reviewerTimeoutMs ?? 180_000,
  )));
  return { results, diffTruncated: rendered.truncated };
}
