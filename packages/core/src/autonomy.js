import { matchesGlob } from "./glob.js";

// Change classes, autonomy levels and agent authorship. Pure functions over policy and change facts.

/** Ordered from least to most autonomous. */
export const AUTONOMY_LEVELS = Object.freeze(/** @type {const} */ (["A0", "A1", "A2", "A3"]));

/** @param {import("./index.d.ts").AutonomyLevel} a @param {import("./index.d.ts").AutonomyLevel} b */
function stricter(a, b) {
  return AUTONOMY_LEVELS.indexOf(a) <= AUTONOMY_LEVELS.indexOf(b) ? a : b;
}

/**
 * Classify a change by its paths. Each file takes the strictest level among the classes it matches;
 * a file on a human-only path is A0; an unmatched file takes policy.defaultAutonomy. The change takes
 * the strictest level among its files.
 * @param {Pick<import("./index.d.ts").ChangedFile, "path">[]} files
 * @param {import("./index.d.ts").ReviewPolicy} policy
 * @returns {import("./index.d.ts").ChangeClassification}
 */
export function classifyChange(files, policy) {
  const humanOnly = [...policy.neverAutoApprovePaths, ...policy.alwaysRequireHuman];
  /** @type {import("./index.d.ts").ChangeClassification["files"]} */
  const classified = files.map((file) => {
    if (humanOnly.some((rule) => matchesGlob(file.path, rule.pattern))) return { path: file.path, classes: ["human-only"], autonomyLevel: "A0" };
    const matched = policy.changeClasses.filter((entry) => entry.paths.some((pattern) => matchesGlob(file.path, pattern)));
    if (matched.length === 0) return { path: file.path, classes: ["unclassified"], autonomyLevel: policy.defaultAutonomy };
    return {
      path: file.path,
      classes: matched.map((entry) => entry.id),
      autonomyLevel: matched.map((entry) => entry.autonomy).reduce(stricter),
    };
  });
  const autonomyLevel = classified.length === 0 ? "A0" : classified.map((file) => file.autonomyLevel).reduce(stricter);
  return { classes: [...new Set(classified.flatMap((file) => file.classes))].sort(), autonomyLevel, files: classified };
}

/**
 * Decide whether an agent took part in a change: the PR author, or any commit's author or committer,
 * matches a configured agent identity (GitHub login or commit email, case-insensitive). Commit
 * identities that are missing or incomplete count as unknown, which callers must treat as agent work.
 * @param {Pick<import("./index.d.ts").PullRequestRef, "author">} pullRequest
 * @param {import("./index.d.ts").CommitIdentities | undefined} commits
 * @param {string[]} agentIdentities
 * @returns {import("./index.d.ts").AgentAuthorship}
 */
export function agentAuthorship(pullRequest, commits, agentIdentities) {
  const agents = new Set(agentIdentities.map((value) => value.toLowerCase()));
  /** @type {string[]} */
  const matches = [];
  if (agents.size === 0) return { agentAuthored: false, unknown: false, matches };
  /** @param {string | null | undefined} value */
  const isAgent = (value) => Boolean(value) && agents.has(String(value).toLowerCase());
  if (isAgent(pullRequest.author)) matches.push(`PR author ${pullRequest.author}`);
  for (const commit of commits?.identities ?? []) {
    const short = commit.sha.slice(0, 12);
    if (isAgent(commit.authorLogin) || isAgent(commit.authorEmail)) matches.push(`commit ${short} author ${commit.authorLogin ?? commit.authorEmail}`);
    if (isAgent(commit.committerLogin) || isAgent(commit.committerEmail)) matches.push(`commit ${short} committer ${commit.committerLogin ?? commit.committerEmail}`);
  }
  const unknown = !commits || !commits.complete;
  return { agentAuthored: matches.length > 0, unknown, matches };
}
