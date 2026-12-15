import test from "node:test";
import assert from "node:assert/strict";
import { agentAuthorship, classifyChange, determineVerdict, layerPolicy, validatePolicy } from "../src/index.js";
import { completed, policy, pullRequest } from "./helpers.js";

const classes = policy({
  changeClasses: [
    { id: "docs", paths: ["docs/**", "**/*.md"], autonomy: "A2" },
    { id: "agent-harness", paths: ["**/AGENTS.md"], autonomy: "A0" },
  ],
  defaultAutonomy: "A1",
});
const file = (path) => ({ path, status: "modified", additions: 1, deletions: 0, patch: "+x" });
const success = { status: "success", contexts: [{ name: "test", status: "completed", conclusion: "success" }], waitedMs: 1 };
const commit = (email, login = null) => ({ sha: "0123456789abcdef", authorLogin: login, authorEmail: email, committerLogin: login, committerEmail: email });

test("the strictest class wins, per file and per change", () => {
  assert.equal(classifyChange([file("docs/a.md")], classes).autonomyLevel, "A2");
  assert.equal(classifyChange([file("pkg/AGENTS.md")], classes).autonomyLevel, "A0", "docs and agent-harness both match; A0 wins");
  assert.equal(classifyChange([file("docs/a.md"), file("src/x.ts")], classes).autonomyLevel, "A1", "an unclassified file takes defaultAutonomy");
  assert.equal(classifyChange([file("src/auth/a.md")], classes).autonomyLevel, "A0", "human-only paths are A0");
  assert.deepEqual(classifyChange([file("docs/a.md"), file("src/x.ts")], classes).classes, ["docs", "unclassified"]);
  assert.equal(classifyChange([], classes).autonomyLevel, "A0");
});

test("agent identities match the PR author, commit authors and committers by login or email", () => {
  const ids = ["factory-agent[bot]", "dispatch@dispatch.invalid"];
  assert.equal(agentAuthorship({ author: "Factory-Agent[bot]" }, { identities: [], complete: true }, ids).agentAuthored, true);
  assert.equal(agentAuthorship({ author: "leia" }, { identities: [commit("DISPATCH@dispatch.invalid")], complete: true }, ids).agentAuthored, true);
  const committer = { ...commit("leia@example.com", "leia"), committerLogin: "factory-agent[bot]" };
  assert.match(agentAuthorship({ author: "leia" }, { identities: [committer], complete: true }, ids).matches[0], /committer factory-agent\[bot\]/);
  assert.equal(agentAuthorship({ author: "leia" }, { identities: [commit("leia@example.com", "leia")], complete: true }, ids).agentAuthored, false);
  assert.equal(agentAuthorship({ author: "leia" }, { identities: [], complete: false }, ids).unknown, true);
  assert.equal(agentAuthorship({ author: "leia" }, undefined, ids).unknown, true);
  assert.deepEqual(agentAuthorship({ author: "leia" }, undefined, []), { agentAuthored: false, unknown: false, matches: [] }, "no identities configured: nothing to detect");
});

/** @param {object} overrides */
const verdict = (overrides) => determineVerdict({
  pullRequest: pullRequest(), files: [file("docs/a.md")], checks: success, reviewerResults: [completed("correctness")],
  policy: policy({ ...classes, agentIdentities: ["factory-agent[bot]", "dispatch@dispatch.invalid"] }),
  evaluatedAt: "2026-12-14T00:00:00Z", diffTruncated: false,
  commits: { identities: [commit("leia@example.com", "leia")], complete: true },
  ...overrides,
});

test("human changes are unaffected by change classes", () => {
  const result = verdict({ files: [file("src/x.ts")] });
  assert.equal(result.agentAuthored, false);
  assert.equal(result.autonomyLevel, "A1");
  assert.equal(result.eligibleForAutoApproval, true);
});

test("agent changes need A2, and an agent PR author is allowed only there", () => {
  const agentPr = pullRequest({ author: "factory-agent[bot]", authorType: "bot" });
  const docs = verdict({ pullRequest: agentPr });
  assert.deepEqual([docs.agentAuthored, docs.eligibleForAutoApproval, docs.hardStops], [true, true, []]);
  const code = verdict({ pullRequest: agentPr, files: [file("src/x.ts")] });
  assert.equal(code.eligibleForAutoApproval, false);
  assert.ok(code.hardStops.some((stop) => stop.startsWith("PR author is non-human")));
  assert.ok(code.hardStops.some((stop) => stop.includes("unclassified (A1)")));
  const otherBot = verdict({ pullRequest: pullRequest({ author: "dependabot[bot]", authorType: "bot" }) });
  assert.ok(otherBot.hardStops.some((stop) => stop.startsWith("PR author is non-human")), "other bots stay human-only, even in A2 classes");
});

test("unreadable commit authors fail closed when agent identities are configured", () => {
  const result = verdict({ commits: { identities: [], complete: false } });
  assert.equal(result.eligibleForAutoApproval, false);
  assert.equal(result.agentAuthored, true);
  assert.ok(result.hardStops.includes("commit authors could not all be read, so agent authorship is unknown"));
  assert.equal(verdict({ commits: undefined }).eligibleForAutoApproval, false);
});

test("policy validation guards classes, levels and identities", () => {
  assert.doesNotThrow(() => validatePolicy(classes));
  assert.throws(() => validatePolicy(policy({ defaultAutonomy: "A3" })), /defaultAutonomy/);
  assert.doesNotThrow(() => validatePolicy(policy({ changeClasses: [{ id: "docs", paths: ["**"], autonomy: "A3" }] })), "a named class may be A3");
  assert.throws(() => validatePolicy(policy({ changeClasses: [{ id: "docs", paths: ["**"], autonomy: "A4" }] })), /autonomy must be one of A0, A1, A2, A3/);
  assert.throws(() => validatePolicy(policy({ changeClasses: [{ id: "docs", paths: ["a"], autonomy: "A2" }, { id: "docs", paths: ["b"], autonomy: "A1" }] })), /duplicate/);
  assert.throws(() => validatePolicy(policy({ changeClasses: [{ id: "Docs", paths: ["a"], autonomy: "A2" }] })), /kebab-case/);
  assert.throws(() => validatePolicy(policy({ changeClasses: [{ id: "docs", paths: [], autonomy: "A2" }] })), /nonempty/);
  assert.throws(() => validatePolicy(policy({ agentIdentities: [" "] })), /agentIdentities/);
});

test("a repository can add agent identities but not remove them", () => {
  const layered = layerPolicy({ agentIdentities: ["factory-agent[bot]"] }, { agentIdentities: ["my-agent[bot]"] });
  assert.deepEqual(layered.agentIdentities, ["factory-agent[bot]", "my-agent[bot]"]);
  assert.deepEqual(layerPolicy({ agentIdentities: ["factory-agent[bot]"] }, { agentIdentities: [] }).agentIdentities, ["factory-agent[bot]"]);
});
