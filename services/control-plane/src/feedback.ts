import type { GitHubApi } from "./github/client.ts";
import { log } from "./logger.ts";
import type { EvidenceStore } from "./store.ts";

// GitHub sends no webhook for reactions, so finding feedback is collected by polling each finding comment.
export interface FeedbackSyncResult { comments: number; recorded: number; failedRepositories: string[] }

export async function syncFindingReactions(options: {
  store: EvidenceStore;
  githubFor: (owner: string, repo: string) => Promise<Pick<GitHubApi, "listCommentReactions">>;
  lookbackDays?: number;
  now?: Date;
}): Promise<FeedbackSyncResult> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - (options.lookbackDays ?? 30) * 24 * 60 * 60 * 1000).toISOString();
  const comments = options.store.findingCommentsSince(since);
  const byRepository = new Map<string, typeof comments>();
  for (const comment of comments) byRepository.set(comment.repository, [...(byRepository.get(comment.repository) ?? []), comment]);

  let recorded = 0;
  const failedRepositories: string[] = [];
  for (const [repository, entries] of byRepository) {
    const [owner, repo] = repository.split("/");
    try {
      const github = await options.githubFor(owner, repo);
      for (const entry of entries) {
        const reactions = await github.listCommentReactions(owner, repo, entry.commentId);
        for (const reaction of reactions) {
          if (reaction.userType === "bot") continue;
          const inserted = options.store.recordFeedback({
            commentId: entry.commentId, repository, prNumber: entry.prNumber,
            reaction: reaction.content, actor: reaction.user, occurredAt: reaction.createdAt,
          });
          if (inserted) recorded += 1;
        }
      }
    } catch (error) {
      failedRepositories.push(repository);
      log("error", "finding reaction sync failed", { repository, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { comments: comments.length, recorded, failedRepositories };
}
