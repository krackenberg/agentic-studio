#!/usr/bin/env node
// Aggregates reviewer results (.review/results/<name>.json) into one decision, using the shared
// findings schema and verdict engine from @krackenberg/factory-core.
// Exit codes: 0 APPROVE or NO_REVIEW_NEEDED, 1 REQUEST_CHANGES, 2 INCOMPLETE.
// A reviewer that did not run, or returned output that does not validate, never counts as a pass.
// --rulings <file> reads a person's earlier rulings (an array, see Ruling in factory-core). A
// blocking finding whose fingerprint was dismissed or ruled non-blocking is reported, not counted.
// Without the flag no rulings apply, so the plain command a worker may run can never clear one.
// Output format: docs/review-contract.md
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyRulings, determineVerdict, isBlockingFinding, validateFindingsDocument, validateRulings } from "@krackenberg/factory-core";

// The local gate's policy. It keeps the factory rule: a high or critical finding from a
// non-advisory reviewer blocks, whatever its confidence. Confidence still weights the risk score.
/** @type {import("@krackenberg/factory-core").ReviewPolicy} */
const GATE_POLICY = {
  version: 1,
  model: "local",
  modelPricing: { inputUsdPerMillion: 0, outputUsdPerMillion: 0 },
  maxDiffCharacters: Number.MAX_SAFE_INTEGER,
  checkWait: { timeoutSeconds: 0, pollSeconds: 0, minimumCompletedChecks: 0, requiredContexts: [] },
  risk: {
    mediumScore: 2.2, highScore: 5.5, minimumFindingConfidence: 0,
    severityWeights: { info: 0.15, low: 0.5, medium: 1.5, high: 4, critical: 8 },
  },
  autoApprove: {
    enabled: true, maximumFindingSeverity: "medium", minimumConfidenceForBlockingFinding: 0,
    requireAllApplicableReviewers: true, denyBotAuthors: false, denyDrafts: false,
  },
  budget: { dailyUsdCeiling: 1, monthlyUsdCeiling: 1, enforce: false },
  // The local gate never merges.
  merge: { enabled: false, maxChangedLines: 1, maxFiles: 1 },
  neverMergePaths: [],
  // Autonomy is the control plane's decision. The local gate never approves anything, so it
  // classifies nothing and detects no agents.
  changeClasses: [],
  defaultAutonomy: "A1",
  agentIdentities: [],
  alwaysRequireHuman: [],
  neverAutoApprovePaths: [],
  alwaysRequireHumanContent: [],
  securityReviewerIds: [],
  suppressions: [],
};

const args = process.argv.slice(2);
/** @type {import("@krackenberg/factory-core").Ruling[]} */
let rulings = [];
if (args.length) {
  if (args.length !== 2 || args[0] !== "--rulings") {
    console.error("usage: review-gate [--rulings <file>]");
    process.exit(2);
  }
  try {
    rulings = validateRulings(JSON.parse(readFileSync(args[1], "utf8")));
  } catch (error) {
    console.error(`review-gate: cannot use rulings ${args[1]}: ${error instanceof SyntaxError ? "not valid JSON" : error.message}`);
    process.exit(2);
  }
}

const DIR = ".review";
const scopePath = join(DIR, "scope.json");
if (!existsSync(scopePath)) {
  console.error("review-gate: .review/scope.json is missing; run scripts/review-scope.mjs first");
  process.exit(2);
}
/** @type {{ reviewers: { name: string; advisory: boolean }[] }} */
const scope = JSON.parse(readFileSync(scopePath, "utf8"));

if (scope.reviewers.length === 0) {
  console.log("DECISION: NO_REVIEW_NEEDED");
  process.exit(0);
}

/** Accept the bare JSON object, or one wrapped in a single Markdown code fence. */
function parseResult(text) {
  const trimmed = text.trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
}

const problems = [];
const blocking = [];
let nonBlocking = 0;
const reviewerResults = [];

for (const { name, advisory } of scope.reviewers) {
  const file = join(DIR, "results", `${name}.json`);
  const failed = { reviewerId: name, status: "failed", findings: [], durationMs: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  if (!existsSync(file)) {
    const legacy = existsSync(join(DIR, "results", `${name}.md`)) ? `; found ${name}.md, but results are JSON now` : "";
    problems.push(`${name}: no result file; the reviewer did not run${legacy}`);
    reviewerResults.push(failed);
    continue;
  }
  let findings;
  try {
    findings = validateFindingsDocument(parseResult(readFileSync(file, "utf8")), name);
  } catch (error) {
    problems.push(`${name}: ${error instanceof SyntaxError ? "result is not valid JSON" : error.message}`);
    reviewerResults.push(failed);
    continue;
  }
  reviewerResults.push({ ...failed, status: "completed", findings });
  for (const finding of findings) {
    if (!advisory && isBlockingFinding(finding, GATE_POLICY.autoApprove)) blocking.push(finding);
    else nonBlocking++;
  }
}

// No pull request or CI context exists locally: checks ran before review (pr-review step 2) and
// path rules belong to the control plane. The engine here supplies validation, risk and score.
const verdict = determineVerdict({
  policy: GATE_POLICY,
  pullRequest: {
    owner: "", repo: "", number: 0, headSha: "", baseSha: "", author: "", authorType: "human",
    title: "", body: "", draft: false, htmlUrl: "", createdAt: "", changedFiles: 0,
  },
  files: [],
  checks: { status: "success", contexts: [], waitedMs: 0 },
  reviewerResults,
  evaluatedAt: new Date().toISOString(),
  diffTruncated: false,
});

// The same claim is judged once: blocking findings are merged by fingerprint, and a group a
// person already dismissed is listed but does not block.
const { open, cleared } = applyRulings(blocking, rulings);
const where = (/** @type {import("@krackenberg/factory-core").Finding} */ f) => f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "(no file)";
const times = (/** @type {{ occurrences: unknown[] }} */ g) => g.occurrences.length > 1 ? ` (${g.occurrences.length} reports)` : "";
for (const g of open) {
  const f = g.finding;
  const prior = g.ruling ? ` (previously ${g.ruling.disposition})` : "";
  console.log(`BLOCKING ${f.reviewerId} ${f.severity.toUpperCase()} ${where(f)} | ${f.title} | ${f.recommendation}${times(g)}${prior} [${g.fingerprint.slice(0, 12)}]`);
}
for (const g of cleared) {
  const f = g.finding;
  console.log(`RULED ${g.ruling?.disposition} ${f.reviewerId} ${f.severity.toUpperCase()} ${where(f)} | ${f.title}${times(g)} [${g.fingerprint.slice(0, 12)}]`);
}
console.log(`non-blocking findings: ${nonBlocking}`);
if (rulings.length) console.log(`blocking reports: ${blocking.length}; distinct: ${open.length + cleared.length}; cleared by earlier rulings: ${cleared.length}`);
for (const p of problems) console.log(`PROBLEM ${p}`);
console.log(`RISK: ${verdict.risk} (score ${verdict.score})`);

// Blocking findings take precedence: the change needs work even if another reviewer is missing.
const decision = open.length ? "REQUEST_CHANGES" : problems.length ? "INCOMPLETE" : "APPROVE";
console.log(`DECISION: ${decision}`);
process.exit(decision === "REQUEST_CHANGES" ? 1 : decision === "INCOMPLETE" ? 2 : 0);
