import type { Finding, ReviewEvidence, ReviewerResult, Verdict } from "./domain.ts";

const icon = { info: "ℹ️", low: "🟢", medium: "🟡", high: "🟠", critical: "🔴" } as const;

export function findingComment(runId: string, finding: Finding): string {
  const location = finding.file ? `\n\nLocation: \`${finding.file}${finding.line ? `:${finding.line}` : ""}\`` : "";
  return `${icon[finding.severity]} **${finding.title}** — ${finding.severity}, ${Math.round(finding.confidence * 100)}% confidence\n\n${finding.description}${location}\n\nEvidence: ${finding.evidence}\n\nRecommended: ${finding.recommendation}\n\nReact with 👍 / 👎 / 🤔 to calibrate this reviewer.\n\n<!-- pr-3po:finding run=${runId} reviewer=${finding.reviewerId} rule=${finding.ruleId} -->`;
}

export function verdictComment(verdict: Verdict, results: ReviewerResult[], runId: string, evidenceUrl?: string): string {
  const complete = results.filter((result) => result.status === "completed").length;
  const skipped = results.filter((result) => result.status === "skipped").length;
  const failed = results.filter((result) => result.status === "failed").length;
  const status = verdict.eligibleForAutoApproval ? "Eligible for bot approval" : "Human review required";
  // Records made before change classes existed have no autonomy fields.
  const autonomy = verdict.autonomyLevel
    ? `\n\nChange class: ${verdict.changeClasses.join(", ")} (autonomy ${verdict.autonomyLevel}).${verdict.agentAuthored ? " Agent-authored." : ""}`
    : "";
  const shadow = shadowMergeLine(verdict);
  const stops = verdict.hardStops.length ? `\n\nHard stops:\n${verdict.hardStops.map((reason) => `- ${reason}`).join("\n")}` : "";
  const evidence = evidenceUrl ? `\n\n[Full evidence record](${evidenceUrl}/api/reviews/${runId})` : "";
  return `## PR-3PO verdict: ${verdict.risk.toUpperCase()} risk\n\n**${status}.** Deterministic score: ${verdict.score}. Active findings: ${verdict.activeFindings.length}.\n\nCouncil: ${complete} completed, ${skipped} auto-skipped, ${failed} failed.${autonomy}${shadow}${stops}${evidence}\n\nPolicy version: ${verdict.policyVersion}. The model did not make this approval decision.\n\n<!-- pr-3po:verdict run=${runId} -->`;
}

/** The verdict's blocker when only the merge switch stands in the way; shadow mode leaves it out. */
export const MERGE_SWITCH_BLOCKER = "automatic merging is off for this repository";

/** Shown when the system would merge, or when the change is in an A3 class but something blocks the merge. */
function shadowMergeLine(verdict: Verdict): string {
  if (verdict.wouldMerge) return "\n\nShadow merge: the system would merge this change. It does not merge yet; a person merges.";
  if (verdict.autonomyLevel !== "A3") return "";
  const blockers = (verdict.mergeBlockers ?? []).filter((blocker) => blocker !== MERGE_SWITCH_BLOCKER);
  const shown = blockers.slice(0, 3).join("; ");
  const more = blockers.length > 3 ? `; and ${blockers.length - 3} more` : "";
  return `\n\nShadow merge: the system would not merge this change: ${shown}${more}.`;
}

export function approvalBody(evidence: ReviewEvidence): string {
  return `Automatically approved under policy v${evidence.policy.version}. Risk=${evidence.verdict.risk}; score=${evidence.verdict.score}; checks=success; run=${evidence.runId}.`;
}
