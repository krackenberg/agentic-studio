// Run each selected review in its own read-only Codex session. The host writes its final response.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const scopePath = ".review/scope.json";
const scope = JSON.parse(readFileSync(scopePath, "utf8"));
const docs = scope.files.filter(path => path.startsWith("docs/"));
if (docs.length && !scope.reviewers.some(r => r.name === "review-requirements")) {
  scope.reviewers.push({ name: "review-requirements", advisory: false, reason: "verify operator guidance", files: docs });
  writeFileSync(scopePath, JSON.stringify(scope, null, 2) + "\n");
}
for (const { name } of scope.reviewers) {
  if (!/^review-[a-z0-9-]+$/.test(name)) throw Error("Invalid reviewer name");
  const role = readFileSync(`.claude/agents/${name}.md`, "utf8");
  const prompt = [role, `Review the ${name} scope in .review/scope.json and .review/diff.patch.`,
    "Verify documented actions against the source and task requirements. Your final message is only the JSON object docs/review-contract.md defines."].join("\n");
  execFileSync("codex", ["exec", "--ignore-user-config", "--ephemeral", "--sandbox", "read-only",
    "--model", "gpt-6.2-astra", "-o", `.review/results/${name}.json`, "-"], {
    input: prompt, stdio: ["pipe", "ignore", "inherit"],
    env: { ...process.env, CODEX_HOME: join(userInfo().homedir, ".codex") },
  });
}
execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/review-gate.mjs", import.meta.url))], { stdio: "inherit" });
