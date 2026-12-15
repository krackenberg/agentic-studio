import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ChangedFile, CheckState, CommitIdentities, PullRequestRef } from "../domain.ts";
import { PolicyResolver } from "../policy.ts";
import { runCouncil } from "../reviewers/council.ts";
import { OpenAIReviewModel } from "../reviewers/model.ts";
import { determineVerdict } from "@krackenberg/factory-core";

interface Fixture { pullRequest: PullRequestRef; files: ChangedFile[]; checks?: CheckState; commits?: CommitIdentities }
const directory = resolve(process.argv[2] ?? "historical-prs");
const names = (await readdir(directory)).filter((name) => name.endsWith(".json")).sort();
const concurrency = Math.max(1, Number(process.env.SIMULATION_CONCURRENCY ?? 3));
const resolver = new PolicyResolver();
const outcomes: Array<Record<string, unknown>> = [];
let cursor = 0;

async function worker(): Promise<void> {
  while (cursor < names.length) {
    const name = names[cursor++];
    const fixture = JSON.parse(await readFile(resolve(directory, name), "utf8")) as Fixture;
    const { policy } = await resolver.resolve(fixture.pullRequest.owner, fixture.pullRequest.repo);
    const council = await runCouncil({ model: new OpenAIReviewModel({ model: policy.model, inputPricePerMillion: policy.modelPricing.inputUsdPerMillion, outputPricePerMillion: policy.modelPricing.outputUsdPerMillion }), pullRequest: fixture.pullRequest, files: fixture.files, maximumDiffCharacters: policy.maxDiffCharacters });
    const checks = fixture.checks ?? { status: "success", contexts: [{ name: "historical", status: "completed", conclusion: "success" }], waitedMs: 0 };
    const verdict = determineVerdict({ pullRequest: fixture.pullRequest, files: fixture.files, checks, reviewerResults: council.results, policy, evaluatedAt: new Date().toISOString(), diffTruncated: council.diffTruncated, commits: fixture.commits, spend: { dailyCostUsd: 0, monthlyCostUsd: 0 } });
    outcomes.push({ fixture: name, repository: `${fixture.pullRequest.owner}/${fixture.pullRequest.repo}`, number: fixture.pullRequest.number, risk: verdict.risk, autonomyLevel: verdict.autonomyLevel, agentAuthored: verdict.agentAuthored, eligibleForAutoApproval: verdict.eligibleForAutoApproval, findings: verdict.activeFindings.length, costUsd: Number(council.results.reduce((sum, result) => sum + result.estimatedCostUsd, 0).toFixed(6)) });
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, () => worker()));
const totalCost = outcomes.reduce((sum, outcome) => sum + Number(outcome.costUsd), 0);
console.log(JSON.stringify({
  simulatedAt: new Date().toISOString(), samples: outcomes.length,
  averageCostUsd: outcomes.length ? Number((totalCost / outcomes.length).toFixed(4)) : 0,
  totalCostUsd: Number(totalCost.toFixed(4)),
  eligibleForAutoApproval: outcomes.filter((outcome) => outcome.eligibleForAutoApproval).length,
  risk: Object.fromEntries(["low", "medium", "high"].map((risk) => [risk, outcomes.filter((outcome) => outcome.risk === risk).length])),
  outcomes,
}, null, 2));
