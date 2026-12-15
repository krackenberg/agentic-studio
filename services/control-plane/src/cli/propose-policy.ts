import { opendir, readFile, stat } from "node:fs/promises";
import { resolve, relative } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const repository = process.argv[3] ?? root.split("/").at(-1) ?? "repository";
const apiKey = process.env.OPENAI_API_KEY ?? "";
if (!apiKey) throw new Error("OPENAI_API_KEY is required");

const ignored = new Set([".git", "node_modules", "dist", "build", "vendor", ".next", "coverage"]);
const paths: string[] = [];
async function walk(directory: string): Promise<void> {
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (ignored.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.isFile()) paths.push(relative(root, path));
    if (paths.length >= 20_000) return;
  }
}
await walk(root);

const interesting = /auth|authoriz|tenant|organi[sz]ation|credential|secret|encrypt|permission|policy|governance|infra|terraform|migration|schema|backup|restore|workflow|deploy|iam|rbac|kms/i;
const textExtensions = /\.(?:ts|tsx|js|jsx|py|go|rs|java|rb|cs|tf|hcl|ya?ml|json|toml|sql|sh|proto|graphql|md)$/i;
const snippets: string[] = [];
let characters = 0;
for (const path of paths.filter((value) => interesting.test(value) || textExtensions.test(value))) {
  if (characters >= 140_000) break;
  const fullPath = resolve(root, path);
  if ((await stat(fullPath)).size > 500_000) continue;
  const text = await readFile(fullPath, "utf8").catch(() => "");
  const lines = text.split("\n");
  const matches = lines.map((line, index) => ({ line, index })).filter(({ line }) => interesting.test(line)).slice(0, 8);
  if (!interesting.test(path) && matches.length === 0) continue;
  const sample = matches.length > 0
    ? matches.map(({ index }) => lines.slice(Math.max(0, index - 1), index + 2).join("\n")).join("\n…\n")
    : lines.slice(0, 30).join("\n");
  const section = `\n### ${path}\n${sample.slice(0, 4000)}\n`;
  snippets.push(section);
  characters += section.length;
}

const response = await fetch("https://api.openai.com/v1/responses", {
  method: "POST",
  headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
  body: JSON.stringify({
    model: process.env.OPENAI_MODEL ?? "gpt-5.6-terra",
    reasoning: { effort: "high" },
    input: [{
      role: "system",
      content: "Propose a conservative list of repository paths that must always require human approval. Focus on tenant boundaries, authentication, authorization, credentials, secrets, encryption, governance, CI/CD privilege, infrastructure lifecycle, destructive migrations, backups/restores, and irreversible operations. Prefer precise glob patterns over broad guesses. This is a proposal for human audit, never an enforcement decision. Do not omit a candidate merely because it looks correct today.",
    }, {
      role: "user",
      content: `Repository: ${repository}\n\nFile manifest:\n${paths.join("\n").slice(0, 50_000)}\n\nRisk-oriented code samples:\n${snippets.join("")}`,
    }],
    text: { format: { type: "json_schema", name: "policy_proposal", strict: true, schema: {
      type: "object", additionalProperties: false, required: ["repository", "alwaysRequireHuman", "humanAuditNotes"],
      properties: {
        repository: { type: "string" },
        alwaysRequireHuman: { type: "array", items: { type: "object", additionalProperties: false, required: ["pattern", "reason", "evidencePaths"], properties: {
          pattern: { type: "string" }, reason: { type: "string" }, evidencePaths: { type: "array", items: { type: "string" } },
        } } },
        humanAuditNotes: { type: "array", items: { type: "string" } },
      },
    } } },
  }),
});
if (!response.ok) throw new Error(`OpenAI API ${response.status}: ${(await response.text()).slice(0, 500)}`);
const payload = await response.json() as Record<string, any>;
let output = payload.output_text as string | undefined;
if (!output) output = payload.output?.flatMap((item: any) => item.content ?? []).find((item: any) => typeof item.text === "string")?.text;
if (!output) throw new Error("model returned no policy proposal");
const parsed = JSON.parse(output);
console.log(JSON.stringify({
  notice: "PROPOSAL ONLY: humans must audit, edit, and merge this through normal review; PR-3PO will never install it.",
  generatedAt: new Date().toISOString(),
  scannedFiles: paths.length,
  ...parsed,
}, null, 2));
