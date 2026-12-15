import { findingsJsonSchema, reviewerSystemPrompt, validateFinding } from "@krackenberg/factory-core";
import type { Finding, PullRequestRef, ReviewerSpec } from "../domain.ts";

export interface ModelReviewResponse {
  findings: Finding[];
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  model?: string;
}

export interface ReviewModel {
  review(spec: ReviewerSpec, pullRequest: PullRequestRef, diff: string, signal?: AbortSignal): Promise<ModelReviewResponse>;
}

function extractOutputJson(payload: Record<string, unknown>): unknown {
  if (typeof payload.output_text === "string") return JSON.parse(payload.output_text);
  const output = Array.isArray(payload.output) ? payload.output : [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = Array.isArray((item as Record<string, unknown>).content) ? (item as Record<string, unknown>).content as unknown[] : [];
    for (const block of content) {
      if (block && typeof block === "object" && typeof (block as Record<string, unknown>).text === "string") {
        return JSON.parse((block as Record<string, unknown>).text as string);
      }
    }
  }
  throw new Error("model returned no JSON output");
}

export class OpenAIReviewModel implements ReviewModel {
  apiKey: string;
  model: string;
  inputPricePerMillion: number;
  outputPricePerMillion: number;

  constructor(options: { apiKey?: string; model?: string; inputPricePerMillion?: number; outputPricePerMillion?: number } = {}) {
    this.apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    this.model = options.model ?? process.env.OPENAI_MODEL ?? "gpt-5.6-terra";
    this.inputPricePerMillion = options.inputPricePerMillion ?? Number(process.env.INPUT_USD_PER_1M ?? 2.5);
    this.outputPricePerMillion = options.outputPricePerMillion ?? Number(process.env.OUTPUT_USD_PER_1M ?? 15);
  }

  async review(spec: ReviewerSpec, pullRequest: PullRequestRef, diff: string, signal?: AbortSignal): Promise<ModelReviewResponse> {
    if (!this.apiKey) throw new Error("OPENAI_API_KEY is not configured");
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      signal,
      body: JSON.stringify({
        model: this.model,
        reasoning: { effort: "medium" },
        input: [
          {
            role: "system",
            content: reviewerSystemPrompt(spec),
          },
          {
            role: "user",
            content: `PR #${pullRequest.number}: ${pullRequest.title}\nAuthor: ${pullRequest.author}\nDescription:\n${pullRequest.body || "(none)"}\n\nUnified per-file diff:\n${diff}`,
          },
        ],
        text: {
          format: {
            type: "json_schema",
            name: "specialist_findings",
            strict: true,
            schema: findingsJsonSchema,
          }
        }
      }),
    });
    if (!response.ok) throw new Error(`OpenAI API ${response.status}: ${(await response.text()).slice(0, 500)}`);
    const payload = await response.json() as Record<string, unknown>;
    const parsed = extractOutputJson(payload) as { findings?: unknown[] };
    const findings = (parsed.findings ?? []).map((finding) => validateFinding(finding, spec.id));
    const usage = (payload.usage ?? {}) as Record<string, unknown>;
    const inputTokens = Number(usage.input_tokens ?? 0);
    const outputTokens = Number(usage.output_tokens ?? 0);
    return {
      findings,
      inputTokens,
      outputTokens,
      estimatedCostUsd: Number(((inputTokens * this.inputPricePerMillion + outputTokens * this.outputPricePerMillion) / 1_000_000).toFixed(6)),
      model: String(payload.model ?? this.model),
    };
  }
}
