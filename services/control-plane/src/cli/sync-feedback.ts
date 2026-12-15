import { syncFindingReactions } from "../feedback.ts";
import { GitHubClient } from "../github/client.ts";
import { InstallationTokenProvider } from "../github/auth.ts";
import { EvidenceStore } from "../store.ts";

const store = new EvidenceStore();
const tokens = new InstallationTokenProvider();
const result = await syncFindingReactions({
  store,
  githubFor: async (owner, repo) => new GitHubClient(await tokens.get(await tokens.installationFor(owner, repo))),
  lookbackDays: Number(process.argv[2] ?? process.env.FEEDBACK_LOOKBACK_DAYS ?? 30),
});
console.log(JSON.stringify(result, null, 2));
store.close();
if (result.failedRepositories.length > 0) process.exitCode = 1;
