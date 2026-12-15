import { EvidenceStore } from "../store.ts";

const store = new EvidenceStore();
const reviews = store.listReviews(1000);
const cutoff = Date.now() - 92 * 24 * 60 * 60 * 1000;
const quarterly = reviews.filter((review) => new Date(review.completedAt).getTime() >= cutoff);
const stride = Math.max(1, Math.floor(quarterly.length / 25));
const sample = quarterly.filter((_, index) => index % stride === 0).slice(0, 25).map((review) => ({
  runId: review.runId,
  pullRequest: review.pullRequest.htmlUrl,
  risk: review.verdict.risk,
  decision: review.verdict.decision,
  approved: review.approval.submitted,
  findings: review.verdict.activeFindings.length,
  policy: review.policy,
}));
console.log(JSON.stringify({
  reportType: "quarterly-ai-change-review",
  generatedAt: new Date().toISOString(),
  periodDays: 92,
  metrics: store.metrics(),
  sampledReviews: sample,
  reviewChecklist: [
    "Compare AI- and human-approved revert rates",
    "Inspect every incident linked to an AI-approved PR",
    "Review override and suppression usage, including expiry and justification",
    "Read the sampled findings for drift, severity, and confidence calibration",
    "Record owners, decisions, due dates, and retained evidence",
  ],
}, null, 2));
store.close();
