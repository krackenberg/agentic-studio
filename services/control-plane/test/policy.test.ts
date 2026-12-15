import test from "node:test";
import assert from "node:assert/strict";
import { PolicyResolver } from "../src/policy.ts";

test("repository overrides cannot remove universal human-only controls", async () => {
  const resolved = await new PolicyResolver().resolve("example", "example-service");
  assert.ok(resolved.policy.neverAutoApprovePaths.some((rule) => rule.pattern === ".github/workflows/**"));
  assert.ok(resolved.policy.alwaysRequireHumanContent.some((rule) => rule.reason.includes("security")));
});

test("the shared core and PR-3PO's own policy and routing can never be auto-approved, even through an override", async () => {
  const { determineVerdict } = await import("@krackenberg/factory-core");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-floor-"));
  mkdirSync(join(directory, "acme"));
  writeFileSync(join(directory, "acme", "studio.json"), JSON.stringify({ alwaysRequireHuman: [], neverAutoApprovePaths: [] }));
  const resolved = await new PolicyResolver(undefined, directory).resolve("acme", "studio");
  rmSync(directory, { recursive: true, force: true });
  for (const path of ["packages/core/src/verdict.js", "services/control-plane/config/default-policy.json", "services/control-plane/policies/acme/x.json", "services/control-plane/src/reviewers/model.ts"]) {
    const verdict = determineVerdict({
      pullRequest: { owner: "acme", repo: "studio", number: 1, headSha: "a", baseSha: "b", author: "leia", authorType: "human", title: "t", body: "", draft: false, htmlUrl: "", createdAt: "2026-12-01T00:00:00Z", changedFiles: 1 },
      files: [{ path, status: "modified", additions: 1, deletions: 0, patch: "+x" }],
      checks: { status: "success", contexts: [], waitedMs: 0 },
      reviewerResults: [], policy: resolved.policy, evaluatedAt: "2026-12-01T00:00:00Z", diffTruncated: false,
    });
    assert.equal(verdict.eligibleForAutoApproval, false, path);
    assert.match(verdict.hardStops.join(" "), /human-only rule/, path);
  }
});
