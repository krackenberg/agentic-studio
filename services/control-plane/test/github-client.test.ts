import test from "node:test";
import assert from "node:assert/strict";
import { GitHubClient } from "../src/github/client.ts";

function response(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

test("check waiter requires a completed successful check", async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("check-runs")) return response({ check_runs: [{ name: "test", status: "completed", conclusion: "success" }] });
    return response({ statuses: [] });
  };
  const client = new GitHubClient("token", fetcher);
  const state = await client.waitForChecks("acme", "service", "abc", { timeoutSeconds: 1, pollSeconds: 1, minimumCompletedChecks: 1, requiredContexts: [] });
  assert.equal(state.status, "success");
  assert.equal(state.contexts.length, 1);
});

test("a completed check without a conclusion is not treated as success", async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("check-runs")) return response({ check_runs: [{ name: "test", status: "completed", conclusion: null }] });
    return response({ statuses: [] });
  };
  const client = new GitHubClient("token", fetcher);
  const state = await client.waitForChecks("acme", "service", "abc", { timeoutSeconds: 0, pollSeconds: 1, minimumCompletedChecks: 1, requiredContexts: [] });
  assert.equal(state.status, "timed_out");
});

test("missing named required context waits instead of accepting unrelated success", async () => {
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("check-runs")) return response({ check_runs: [{ name: "lint", status: "completed", conclusion: "success" }] });
    return response({ statuses: [] });
  };
  const client = new GitHubClient("token", fetcher);
  const state = await client.waitForChecks("acme", "service", "abc", { timeoutSeconds: 0, pollSeconds: 1, minimumCompletedChecks: 1, requiredContexts: ["test"] });
  assert.equal(state.status, "timed_out");
});

test("approval review is pinned to the reviewed commit", async () => {
  let sent: Record<string, unknown> = {};
  const fetcher: typeof fetch = async (_input, init) => { sent = JSON.parse(String(init?.body)); return response({ id: 1 }); };
  await new GitHubClient("token", fetcher).approve("acme", "service", 42, "ok", "abc123");
  assert.equal(sent.event, "APPROVE");
  assert.equal(sent.commit_id, "abc123");
});

test("comment reactions are mapped with reactor type", async () => {
  const fetcher: typeof fetch = async (input) => {
    assert.match(String(input), /\/issues\/comments\/7\/reactions/);
    return response([
      { content: "+1", user: { login: "leia", type: "User" }, created_at: "2026-12-01T00:00:00Z" },
      { content: "-1", user: { login: "dependabot[bot]", type: "Bot" }, created_at: "2026-12-01T00:01:00Z" },
    ]);
  };
  const reactions = await new GitHubClient("token", fetcher).listCommentReactions("acme", "service", 7);
  assert.deepEqual(reactions.map((r) => [r.content, r.user, r.userType]), [["+1", "leia", "human"], ["-1", "dependabot[bot]", "bot"]]);
});

test("commit identities come from the PR's commits, and a list at GitHub's 250 cap is incomplete", async () => {
  const commit = (index: number) => ({
    sha: `sha${index}`, author: index === 0 ? { login: "leia" } : null, committer: { login: "web-flow" },
    commit: { author: { email: `a${index}@example.com` }, committer: { email: "noreply@github.com" } },
  });
  const pages: string[] = [];
  const fetcher = (total: number): typeof fetch => async (input) => {
    const page = Number(new URL(String(input)).searchParams.get("page"));
    pages.push(String(input));
    return response(Array.from({ length: Math.max(0, Math.min(100, total - (page - 1) * 100)) }, (_, i) => commit((page - 1) * 100 + i)));
  };
  const small = await new GitHubClient("token", fetcher(2)).listCommits("acme", "service", 42);
  assert.equal(small.complete, true);
  assert.deepEqual(small.identities[0], { sha: "sha0", authorLogin: "leia", authorEmail: "a0@example.com", committerLogin: "web-flow", committerEmail: "noreply@github.com" });
  assert.equal(small.identities[1].authorLogin, null);
  assert.match(pages[0], /\/repos\/acme\/service\/pulls\/42\/commits\?per_page=100&page=1$/);
  const capped = await new GitHubClient("token", fetcher(250)).listCommits("acme", "service", 42);
  assert.deepEqual([capped.identities.length, capped.complete], [250, false]);
});
