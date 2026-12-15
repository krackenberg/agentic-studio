import type { ChangedFile, CheckState, CommitIdentities, PullRequestRef, ReviewPolicy } from "../domain.ts";

export interface GitHubApi {
  getPullRequest(owner: string, repo: string, number: number): Promise<PullRequestRef>;
  listFiles(owner: string, repo: string, number: number): Promise<ChangedFile[]>;
  listCommits(owner: string, repo: string, number: number): Promise<CommitIdentities>;
  waitForChecks(owner: string, repo: string, sha: string, config: ReviewPolicy["checkWait"]): Promise<CheckState>;
  createComment(owner: string, repo: string, number: number, body: string): Promise<{ id: number }>;
  approve(owner: string, repo: string, number: number, body: string, commitSha: string): Promise<void>;
  listCommentReactions(owner: string, repo: string, commentId: number): Promise<CommentReaction[]>;
  setRiskLabel(owner: string, repo: string, number: number, risk: string): Promise<void>;
}

export interface CommentReaction { content: string; user: string; userType: "human" | "bot"; createdAt: string }

type FetchLike = typeof fetch;

export class GitHubClient implements GitHubApi {
  token: string;
  fetcher: FetchLike;
  baseUrl: string;

  constructor(token: string, fetcher: FetchLike = fetch, baseUrl = "https://api.github.com") {
    this.token = token;
    this.fetcher = fetcher;
    this.baseUrl = baseUrl;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "pr-3po/0.1",
        ...(init.headers ?? {}),
      },
    });
    if (!response.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${path} returned ${response.status}: ${(await response.text()).slice(0, 500)}`);
    return response;
  }

  async getPullRequest(owner: string, repo: string, number: number): Promise<PullRequestRef> {
    const value = await (await this.request(`/repos/${owner}/${repo}/pulls/${number}`)).json() as Record<string, any>;
    const login = String(value.user?.login ?? "unknown");
    const type = String(value.user?.type ?? "").toLowerCase();
    return {
      owner, repo, number, headSha: String(value.head.sha), baseSha: String(value.base.sha), author: login,
      authorType: type === "bot" || login.endsWith("[bot]") ? "bot" : "human",
      title: String(value.title ?? ""), body: String(value.body ?? ""), draft: Boolean(value.draft),
      htmlUrl: String(value.html_url), createdAt: String(value.created_at), changedFiles: Number(value.changed_files ?? 0),
    };
  }

  async listFiles(owner: string, repo: string, number: number): Promise<ChangedFile[]> {
    const output: ChangedFile[] = [];
    for (let page = 1; page <= 30; page += 1) {
      const values = await (await this.request(`/repos/${owner}/${repo}/pulls/${number}/files?per_page=100&page=${page}`)).json() as Array<Record<string, any>>;
      output.push(...values.map((value) => ({
        path: String(value.filename), status: String(value.status), additions: Number(value.additions ?? 0),
        deletions: Number(value.deletions ?? 0), patch: String(value.patch ?? ""),
      })));
      if (values.length < 100) break;
    }
    return output;
  }

  /** GitHub lists at most 250 commits for a PR; a list that reaches the cap is reported incomplete. */
  async listCommits(owner: string, repo: string, number: number): Promise<CommitIdentities> {
    const identities: CommitIdentities["identities"] = [];
    for (let page = 1; page <= 3; page += 1) {
      const values = await (await this.request(`/repos/${owner}/${repo}/pulls/${number}/commits?per_page=100&page=${page}`)).json() as Array<Record<string, any>>;
      identities.push(...values.map((value) => ({
        sha: String(value.sha),
        authorLogin: value.author?.login ? String(value.author.login) : null,
        authorEmail: String(value.commit?.author?.email ?? ""),
        committerLogin: value.committer?.login ? String(value.committer.login) : null,
        committerEmail: String(value.commit?.committer?.email ?? ""),
      })));
      if (values.length < 100) break;
    }
    return { identities, complete: identities.length < 250 };
  }

  private async checkSnapshot(owner: string, repo: string, sha: string, required: string[], minimum: number): Promise<CheckState> {
    const [runsResponse, statusResponse] = await Promise.all([
      this.request(`/repos/${owner}/${repo}/commits/${sha}/check-runs?per_page=100`),
      this.request(`/repos/${owner}/${repo}/commits/${sha}/status`),
    ]);
    const runsPayload = await runsResponse.json() as Record<string, any>;
    const statusPayload = await statusResponse.json() as Record<string, any>;
    const contexts: CheckState["contexts"] = [];
    for (const run of runsPayload.check_runs ?? []) contexts.push({ name: String(run.name), status: String(run.status), conclusion: run.conclusion ? String(run.conclusion) : null });
    for (const status of statusPayload.statuses ?? []) contexts.push({ name: String(status.context), status: String(status.state), conclusion: String(status.state) });
    const byName = new Map(contexts.map((context) => [context.name, context]));
    const relevant = required.length > 0 ? required.map((name) => byName.get(name)).filter(Boolean) as CheckState["contexts"] : contexts;
    const missingRequired = required.filter((name) => !byName.has(name));
    const pending = missingRequired.length > 0 || relevant.length < minimum || relevant.some((item) =>
      ["queued", "in_progress", "pending", "requested", "waiting"].includes(item.status) ||
      (item.status === "completed" && !item.conclusion),
    );
    const successful = new Set(["success", "neutral", "skipped"]);
    const failed = relevant.some((item) => item.conclusion && !successful.has(item.conclusion));
    return { status: failed ? "failure" : pending ? "pending" : "success", contexts, waitedMs: 0 };
  }

  async waitForChecks(owner: string, repo: string, sha: string, config: ReviewPolicy["checkWait"]): Promise<CheckState> {
    const started = Date.now();
    const deadline = started + config.timeoutSeconds * 1000;
    while (true) {
      const snapshot = await this.checkSnapshot(owner, repo, sha, config.requiredContexts, config.minimumCompletedChecks);
      snapshot.waitedMs = Date.now() - started;
      if (snapshot.status !== "pending") return snapshot;
      if (Date.now() >= deadline) return { ...snapshot, status: "timed_out" };
      await new Promise((resolve) => setTimeout(resolve, config.pollSeconds * 1000));
    }
  }

  async createComment(owner: string, repo: string, number: number, body: string): Promise<{ id: number }> {
    return await (await this.request(`/repos/${owner}/${repo}/issues/${number}/comments`, { method: "POST", body: JSON.stringify({ body }) })).json() as { id: number };
  }

  async approve(owner: string, repo: string, number: number, body: string, commitSha: string): Promise<void> {
    // commit_id pins the approval to the reviewed SHA; without it GitHub attaches the review to whatever the head is now.
    await this.request(`/repos/${owner}/${repo}/pulls/${number}/reviews`, { method: "POST", body: JSON.stringify({ event: "APPROVE", body, commit_id: commitSha }) });
  }

  async listCommentReactions(owner: string, repo: string, commentId: number): Promise<CommentReaction[]> {
    const output: CommentReaction[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const values = await (await this.request(`/repos/${owner}/${repo}/issues/comments/${commentId}/reactions?per_page=100&page=${page}`)).json() as Array<Record<string, any>>;
      output.push(...values.map((value) => {
        const login = String(value.user?.login ?? "unknown");
        const type = String(value.user?.type ?? "").toLowerCase();
        return { content: String(value.content), user: login, userType: type === "bot" || login.endsWith("[bot]") ? "bot" as const : "human" as const, createdAt: String(value.created_at ?? new Date().toISOString()) };
      }));
      if (values.length < 100) break;
    }
    return output;
  }

  async setRiskLabel(owner: string, repo: string, number: number, risk: string): Promise<void> {
    const desired = `pr-3po:risk-${risk}`;
    const issue = await (await this.request(`/repos/${owner}/${repo}/issues/${number}`)).json() as Record<string, any>;
    const labels = (issue.labels ?? []).map((label: any) => String(label.name)).filter((name: string) => !name.startsWith("pr-3po:risk-"));
    labels.push(desired);
    await this.request(`/repos/${owner}/${repo}/issues/${number}/labels`, { method: "PUT", body: JSON.stringify({ labels }) });
  }
}
