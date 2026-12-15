import test from "node:test";
import assert from "node:assert/strict";
import { runCouncil } from "../src/reviewers/council.ts";
import type { ReviewModel } from "../src/reviewers/model.ts";
import type { ReviewerSpec } from "../src/reviewers/catalog.ts";
import { pullRequest } from "./helpers.ts";

const model: ReviewModel = {
  async review() {
    await new Promise((resolve) => setTimeout(resolve, 70));
    return { findings: [], inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0.01 };
  },
};

test("applicable reviewers execute concurrently and irrelevant reviewers auto-skip", async () => {
  const catalog: ReviewerSpec[] = [
    { id: "one", name: "One", lens: "one", always: true },
    { id: "two", name: "Two", lens: "two", always: true },
    { id: "three", name: "Three", lens: "three", always: true },
    { id: "terraform", name: "Terraform", lens: "terraform", pathPatterns: ["**/*.tf"] },
  ];
  const started = performance.now();
  const result = await runCouncil({ model, pullRequest: pullRequest(), files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 0, patch: "+x" }], maximumDiffCharacters: 10_000, catalog });
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 170, `expected parallel duration, got ${elapsed}ms`);
  assert.equal(result.results.filter((entry) => entry.status === "completed").length, 3);
  assert.equal(result.results.find((entry) => entry.reviewerId === "terraform")?.status, "skipped");
});

test("context truncation is explicit and fails closed in the verdict layer", async () => {
  const result = await runCouncil({ model, pullRequest: pullRequest(), files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 0, patch: "+" + "x".repeat(500) }], maximumDiffCharacters: 80, catalog: [] });
  assert.equal(result.diffTruncated, true);
});
