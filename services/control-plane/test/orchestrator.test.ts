import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { GitHubApi } from "../src/github/client.ts";
import { ReviewOrchestrator } from "../src/orchestrator.ts";
import type { PolicyResolver } from "../src/policy.ts";
import type { ReviewModel } from "../src/reviewers/model.ts";
import { EvidenceStore } from "../src/store.ts";
import { humanCommits, policy, pullRequest } from "./helpers.ts";

test("end-to-end low-risk flow records evidence, labels, comments, and approval", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-flow-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  let approved = false;
  let approvedSha = "";
  let label = "";
  let checkWaits = 0;
  const comments: string[] = [];
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path: "docs/typo.md", status: "modified", additions: 1, deletions: 1, patch: "-teh\n+the" }]; },
    async listCommits() { return humanCommits; },
    async waitForChecks() { checkWaits += 1; return { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 2 }; },
    async createComment(_owner, _repo, _number, body) { comments.push(body); return { id: 100 + comments.length }; },
    async approve(_owner, _repo, _number, _body, commitSha) { approved = true; approvedSha = commitSha; },
    async setRiskLabel(_owner, _repo, _number, risk) { label = risk; },
    async listCommentReactions() { return []; },
  };
  const model: ReviewModel = { async review() { return { findings: [], inputTokens: 10, outputTokens: 1, estimatedCostUsd: 0.001 }; } };
  const policies = { async resolve() { return { policy: policy(), digest: "abc123", source: "test" }; } } as unknown as PolicyResolver;
  const orchestrator = new ReviewOrchestrator({ github, model, policies, store });
  const evidence = await orchestrator.review({ owner: "acme", repo: "service", number: 42, trigger: "test" });

  assert.equal(evidence?.verdict.risk, "low");
  assert.equal(evidence?.approval.submitted, true);
  assert.equal(approved, true);
  assert.equal(approvedSha, "abc", "approval must be pinned to the reviewed head SHA");
  assert.equal(evidence?.approval.commitSha, "abc");
  assert.equal(label, "low");
  assert.equal(checkWaits, 2, "checks should be revalidated immediately before approval");
  assert.equal(comments.length, 1);
  assert.match(comments[0], /model did not make this approval decision/i);
  assert.equal(store.getReview(evidence!.runId)?.approval.submitted, true);
  assert.equal(store.verifyAuditChain().valid, true);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

test("a check that fails during council execution prevents approval", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-recheck-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  let checkWaits = 0;
  let approved = false;
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path: "docs/typo.md", status: "modified", additions: 1, deletions: 1, patch: "-teh\n+the" }]; },
    async listCommits() { return humanCommits; },
    async waitForChecks() {
      checkWaits += 1;
      return { status: checkWaits === 1 ? "success" : "failure", contexts: [{ name: "test", status: "completed", conclusion: checkWaits === 1 ? "success" : "failure" }], waitedMs: 2 };
    },
    async createComment() { return { id: 200 + checkWaits }; },
    async approve() { approved = true; },
    async setRiskLabel() {},
  } as GitHubApi;
  const model: ReviewModel = { async review() { return { findings: [], inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0 }; } };
  const policies = { async resolve() { return { policy: policy(), digest: "abc123", source: "test" }; } } as unknown as PolicyResolver;
  const evidence = await new ReviewOrchestrator({ github, model, policies, store }).review({ owner: "acme", repo: "service", number: 42, trigger: "test" });
  assert.equal(evidence?.verdict.decision, "checks_failed");
  assert.equal(evidence?.approval.submitted, false);
  assert.equal(approved, false);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

test("a push during evidence publication withholds approval for the old SHA", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-race-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  let headSha = "abc";
  let approved = false;
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ headSha, createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path: "docs/typo.md", status: "modified", additions: 1, deletions: 1, patch: "-teh\n+the" }]; },
    async listCommits() { return humanCommits; },
    async waitForChecks() { return { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 2 }; },
    async createComment() { headSha = "new-head"; return { id: 301 }; },
    async approve() { approved = true; },
    async setRiskLabel() {},
    async listCommentReactions() { return []; },
  };
  const model: ReviewModel = { async review() { return { findings: [], inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0 }; } };
  const policies = { async resolve() { return { policy: policy(), digest: "abc123", source: "test" }; } } as unknown as PolicyResolver;
  const evidence = await new ReviewOrchestrator({ github, model, policies, store }).review({ owner: "acme", repo: "service", number: 42, trigger: "test" });
  assert.equal(approved, false);
  assert.equal(evidence?.approval.submitted, false);
  assert.equal(evidence?.approval.attempted, false);
  assert.match(evidence?.approval.skippedReason ?? "", /new-head/);
  assert.equal(evidence?.approval.error, undefined, "a stale head is not a retryable approval failure");
  const stale = store.db.prepare("SELECT details_json FROM audit_events WHERE event_type='review.stale'").all() as any[];
  assert.equal(stale.length, 1);
  assert.equal(store.verifyAuditChain().valid, true);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

const agentPolicy = () => policy({
  agentIdentities: ["factory-agent[bot]", "dispatch@dispatch.invalid"],
  changeClasses: [{ id: "docs", paths: ["docs/**"], autonomy: "A2" }],
  defaultAutonomy: "A1",
});
const agentCommits = { identities: [{ sha: "abc", authorLogin: null, authorEmail: "dispatch@dispatch.invalid", committerLogin: null, committerEmail: "dispatch@dispatch.invalid" }], complete: true };

async function reviewAgentChange(path: string, author: { login: string; type: "human" | "bot" } = { login: "factory-agent[bot]", type: "bot" }) {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-agent-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  let approved = false;
  const comments: string[] = [];
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ author: author.login, authorType: author.type, createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path, status: "modified", additions: 1, deletions: 1, patch: "-teh\n+the" }]; },
    async listCommits() { return agentCommits; },
    async waitForChecks() { return { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 2 }; },
    async createComment(_owner, _repo, _number, body) { comments.push(body); return { id: comments.length }; },
    async approve() { approved = true; },
    async setRiskLabel() {},
    async listCommentReactions() { return []; },
  };
  const model: ReviewModel = { async review() { return { findings: [], inputTokens: 10, outputTokens: 1, estimatedCostUsd: 0.001 }; } };
  const policies = { async resolve() { return { policy: agentPolicy(), digest: "abc123", source: "test" }; } } as unknown as PolicyResolver;
  const evidence = await new ReviewOrchestrator({ github, model, policies, store }).review({ owner: "acme", repo: "service", number: 42, trigger: "test" });
  store.close();
  rmSync(directory, { recursive: true, force: true });
  return { evidence, approved, comments };
}

test("an agent PR in an A2 class is approved", async () => {
  const { evidence, approved, comments } = await reviewAgentChange("docs/typo.md");
  assert.equal(evidence?.verdict.agentAuthored, true);
  assert.equal(evidence?.verdict.autonomyLevel, "A2");
  assert.deepEqual(evidence?.verdict.hardStops, []);
  assert.equal(approved, true);
  assert.match(comments.join("\n"), /Change class: docs \(autonomy A2\)\. Agent-authored\./);
  assert.equal(evidence?.commits?.identities[0].authorEmail, "dispatch@dispatch.invalid", "commit identities are kept as evidence");
});

test("an agent PR outside an A2 class goes to a person", async () => {
  const { evidence, approved } = await reviewAgentChange("src/app.ts");
  assert.equal(evidence?.verdict.autonomyLevel, "A1");
  assert.equal(approved, false);
  assert.ok(evidence?.verdict.hardStops.some((stop) => /agent-authored change .* need A2/.test(stop)));
});

test("agent commits under a human PR author are still agent work", async () => {
  const { evidence, approved } = await reviewAgentChange("src/app.ts", { login: "leia", type: "human" });
  assert.equal(evidence?.verdict.agentAuthored, true);
  assert.equal(approved, false);
});

test("an exceeded budget withholds approval but still publishes the review", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-budget-"));
  const store = new EvidenceStore(join(directory, "flow.db"));
  let approved = false;
  let label = "";
  const comments: string[] = [];
  const github: GitHubApi = {
    async getPullRequest() { return pullRequest({ createdAt: new Date().toISOString() }); },
    async listFiles() { return [{ path: "src/handler.ts", status: "modified", additions: 1, deletions: 1, patch: "-return 1;\n+return 2;" }]; },
    async listCommits() { return humanCommits; },
    async waitForChecks() { return { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 2 }; },
    async createComment(_owner, _repo, _number, body) { comments.push(body); return { id: comments.length }; },
    async approve() { approved = true; },
    async setRiskLabel(_owner, _repo, _number, risk) { label = risk; },
    async listCommentReactions() { return []; },
  };
  // A source change runs reviewers at $0.001 each, so this review alone passes a $0.0005 daily ceiling.
  const model: ReviewModel = { async review() { return { findings: [], inputTokens: 10, outputTokens: 1, estimatedCostUsd: 0.001 }; } };
  const budgetPolicy = policy({ budget: { dailyUsdCeiling: 0.0005, monthlyUsdCeiling: 100, enforce: true } });
  const policies = { async resolve() { return { policy: budgetPolicy, digest: "abc123", source: "test" }; } } as unknown as PolicyResolver;
  const evidence = await new ReviewOrchestrator({ github, model, policies, store }).review({ owner: "acme", repo: "service", number: 42, trigger: "test" });

  assert.equal(approved, false);
  assert.equal(evidence?.budget.exceeded, true);
  assert.equal(evidence?.budget.enforced, true);
  assert.ok(evidence?.verdict.hardStops.some((stop) => /^daily model spend \$\d+\.\d{2} exceeds the \$0.0005 budget$/.test(stop)));
  assert.equal(label, "medium", "the review is still labeled");
  assert.match(comments.join("\n"), /daily model spend/, "the verdict comment says why");
  store.close();
  rmSync(directory, { recursive: true, force: true });
});
