import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { ReviewPolicy } from "./domain.ts";
import { dashboardHtml } from "./dashboard.ts";
import { GitHubClient } from "./github/client.ts";
import { InstallationTokenProvider } from "./github/auth.ts";
import { log } from "./logger.ts";
import { ReviewCoordinator, ReviewOrchestrator } from "./orchestrator.ts";
import { PolicyResolver } from "./policy.ts";
import { OpenAIReviewModel } from "./reviewers/model.ts";
import { EvidenceStore } from "./store.ts";
import { syncFindingReactions } from "./feedback.ts";
import { readBody, verifyWebhookSignature } from "./webhook.ts";

const store = new EvidenceStore();
const policies = new PolicyResolver();
const tokens = new InstallationTokenProvider();
const modelForPolicy = (policy: ReviewPolicy) => new OpenAIReviewModel({
  model: process.env.OPENAI_MODEL ?? policy.model,
  inputPricePerMillion: process.env.INPUT_USD_PER_1M ? Number(process.env.INPUT_USD_PER_1M) : policy.modelPricing.inputUsdPerMillion,
  outputPricePerMillion: process.env.OUTPUT_USD_PER_1M ? Number(process.env.OUTPUT_USD_PER_1M) : policy.modelPricing.outputUsdPerMillion,
});
const coordinator = new ReviewCoordinator(async (installationId) => new ReviewOrchestrator({
  github: new GitHubClient(await tokens.get(installationId)),
  model: new OpenAIReviewModel(),
  modelForPolicy,
  policies,
  store,
  publicBaseUrl: process.env.PUBLIC_BASE_URL,
}));

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function authorized(request: IncomingMessage): boolean {
  const expected = process.env.INTERNAL_API_TOKEN;
  if (!expected) return false;
  const supplied = String(request.headers.authorization ?? "");
  const wanted = `Bearer ${expected}`;
  return supplied.length === wanted.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(wanted));
}

function pullRequestLocation(value: any): { repository: string; prNumber: number } | undefined {
  if (value && typeof value.repository === "string" && Number.isInteger(value.number)) return { repository: value.repository, prNumber: value.number };
  if (typeof value === "string") {
    const match = value.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
    if (match) return { repository: `${match[1]}/${match[2]}`, prNumber: Number(match[3]) };
  }
  return undefined;
}

async function handleGitHub(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const body = await readBody(request);
  if (!verifyWebhookSignature(body, request.headers["x-hub-signature-256"] as string | undefined, process.env.GITHUB_WEBHOOK_SECRET ?? "")) {
    json(response, 401, { error: "invalid signature" }); return;
  }
  const event = String(request.headers["x-github-event"] ?? "");
  const delivery = String(request.headers["x-github-delivery"] ?? "unknown");
  const payload = JSON.parse(body.toString("utf8")) as any;
  store.appendAudit("github.webhook", String(payload.sender?.login ?? "github"), delivery, { event, action: payload.action, repository: payload.repository?.full_name });

  if (event === "pull_request") {
    const repository = String(payload.repository.full_name);
    const [owner, repo] = repository.split("/");
    const number = Number(payload.pull_request.number);
    if (["opened", "reopened", "synchronize", "ready_for_review"].includes(payload.action)) {
      const installationId = Number(payload.installation?.id);
      if (!installationId) { json(response, 422, { error: "missing installation id" }); return; }
      void coordinator.dispatch(installationId, {
        owner, repo, number, trigger: `${event}.${payload.action}`,
        triggerActor: String(payload.sender?.login ?? "unknown"), triggerDeliveryId: delivery,
      });
    } else if (payload.action === "closed" && !payload.pull_request.merged) {
      store.markClosed(repository, number, String(payload.pull_request.closed_at ?? new Date().toISOString()), String(payload.sender?.login ?? "unknown"));
    } else if (payload.action === "closed" && payload.pull_request.merged) {
      store.markMerged(repository, number, String(payload.pull_request.merged_at), String(payload.pull_request.merged_by?.login ?? "unknown"), payload.pull_request.head?.sha ? String(payload.pull_request.head.sha) : undefined);
      if (/^revert\b/i.test(String(payload.pull_request.title ?? ""))) {
        const text = `${payload.pull_request.title ?? ""}\n${payload.pull_request.body ?? ""}`;
        const references = [...text.matchAll(/(?:reverts?\s+)?(?:[\w.-]+\/[\w.-]+)?#(\d+)/gi)].map((match) => Number(match[1])).filter((target) => target !== number);
        for (const target of new Set(references)) store.recordRevert(repository, number, target, String(payload.pull_request.merged_at));
      }
    }
  } else if (event === "repository_dispatch" && ["incident_declared", "postmortem_filed"].includes(payload.action)) {
    for (const reference of payload.client_payload?.pullRequests ?? []) {
      const location = pullRequestLocation(reference);
      if (location) store.linkIncident({ externalId: String(payload.client_payload.id ?? delivery), source: payload.action, url: payload.client_payload.url, declaredAt: String(payload.client_payload.declaredAt ?? new Date().toISOString()), ...location, details: payload.client_payload });
    }
  }
  json(response, 202, { accepted: true, delivery });
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (request.method === "POST" && url.pathname === "/webhooks/github") return handleGitHub(request, response);
  if (request.method === "GET" && url.pathname === "/healthz") {
    const audit = store.verifyAuditChain(); return json(response, audit.valid ? 200 : 503, { status: audit.valid ? "ok" : "degraded", audit });
  }
  if (request.method === "GET" && url.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }); response.end(dashboardHtml()); return;
  }
  if (request.method === "GET" && url.pathname === "/api/metrics") return json(response, 200, store.metrics());
  if (request.method === "GET" && url.pathname === "/api/reviews") return json(response, 200, store.queryReviews({
    limit: Number(url.searchParams.get("limit") ?? 100),
    approved: url.searchParams.has("approved") ? url.searchParams.get("approved") === "true" : undefined,
    since: url.searchParams.get("since") ?? undefined,
    repository: url.searchParams.get("repository") ?? undefined,
  }));
  if (request.method === "GET" && url.pathname === "/api/shadow") return json(response, 200, store.shadowReport({
    since: url.searchParams.get("since") ?? undefined,
    repository: url.searchParams.get("repository") ?? undefined,
  }));
  if (request.method === "GET" && url.pathname === "/api/digest/weekly") return json(response, 200, store.weeklyDigest(Number(url.searchParams.get("days") ?? 7)));
  const reviewMatch = url.pathname.match(/^\/api\/reviews\/([a-f0-9-]+)$/i);
  if (request.method === "GET" && reviewMatch) {
    const evidence = store.getReview(reviewMatch[1]); return evidence ? json(response, 200, evidence) : json(response, 404, { error: "not found" });
  }
  if (request.method === "POST" && url.pathname === "/api/incidents") {
    if (!authorized(request)) return json(response, 401, { error: "unauthorized" });
    const input = JSON.parse((await readBody(request)).toString("utf8")) as any;
    const location = pullRequestLocation(input.pullRequest);
    if (!location) return json(response, 422, { error: "pullRequest must be a GitHub PR URL or {repository, number}" });
    return json(response, 201, store.linkIncident({ externalId: String(input.id), source: String(input.source ?? "internal"), url: input.url, declaredAt: String(input.declaredAt ?? new Date().toISOString()), ...location, details: input }));
  }
  if (request.method === "POST" && url.pathname === "/api/baselines") {
    if (!authorized(request)) return json(response, 401, { error: "unauthorized" });
    const input = JSON.parse((await readBody(request)).toString("utf8")) as any;
    if (typeof input.repository !== "string" || !Number.isInteger(input.sampleSize) || input.sampleSize < 1) return json(response, 422, { error: "repository and positive sampleSize are required" });
    store.importBaseline(input); return json(response, 201, { imported: true });
  }
  json(response, 404, { error: "not found" });
}

const port = Number(process.env.PORT ?? 8787);
const server = createServer((request, response) => void handle(request, response).catch((error) => {
  log("error", "request failed", { method: request.method, url: request.url, error: error instanceof Error ? error.stack : String(error) });
  if (!response.headersSent) json(response, 500, { error: "internal server error" }); else response.end();
}));
server.listen(port, () => log("info", "PR-3PO listening", { port }));

// Reactions arrive by polling (GitHub has no reaction webhook). Set FEEDBACK_SYNC_MINUTES=0 to disable.
const feedbackSyncMinutes = Number(process.env.FEEDBACK_SYNC_MINUTES ?? 60);
let feedbackSyncRunning = false;
async function runFeedbackSync(): Promise<void> {
  if (feedbackSyncRunning) return;
  feedbackSyncRunning = true;
  try {
    const result = await syncFindingReactions({
      store,
      githubFor: async (owner, repo) => new GitHubClient(await tokens.get(await tokens.installationFor(owner, repo))),
      lookbackDays: Number(process.env.FEEDBACK_LOOKBACK_DAYS ?? 30),
    });
    log("info", "finding reaction sync completed", { ...result });
  } catch (error) {
    log("error", "finding reaction sync failed", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    feedbackSyncRunning = false;
  }
}
const feedbackTimer = feedbackSyncMinutes > 0 ? setInterval(() => void runFeedbackSync(), feedbackSyncMinutes * 60_000) : undefined;
feedbackTimer?.unref();

function shutdown(signal: string): void {
  log("info", "shutting down", { signal });
  if (feedbackTimer) clearInterval(feedbackTimer);
  server.close(() => { store.close(); process.exit(0); });
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
