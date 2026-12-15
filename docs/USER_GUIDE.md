# agentic-studio user guide

agentic-studio turns a written requirement into a reviewed pull request. Coding agents do the work. Code, not models, decides whether a change passes. A person merges.

Parts that are planned but not built are listed at the end. For how the code fits together, see [Architecture](#architecture).

## How a team uses agentic-studio

A team installs the factory CLI into its own Git repository and installs the control plane on its GitHub organization. People approve the work and merge it. Agents write the code. Code decides whether a change passes.

```mermaid
flowchart TD
    Team["Person · team engineer"]
    subgraph Repo["Factory CLI · team repository"]
        Worker["Worker agent"]
        Gate["Project gate"]
        Review["Independent reviewers"]
        Worker -->|Submit change| Gate
        Gate -->|Retryable failure and budget left| Worker
        Gate -->|Pass| Review
    end
    subgraph CP["Control plane · GitHub App"]
        Council["Reviewer council"]
        Verdict["Verdict engine + repo policy"]
        Evidence[("Evidence and outcomes")]
        Council --> Verdict --> Evidence
    end
    Team -->|Approve a scoped task| Worker
    Worker -->|Needs input| Team
    Review -->|Blocking findings| Team
    Review -->|Pass and explicit publication| GitHub["GitHub · draft PR and CI"]
    GitHub -->|CI finished| Council
    Verdict -->|Findings, risk label, approval if low risk| GitHub
    GitHub -->|Inspect review and decide merge| Team
    GitHub -->|Merges, reverts, incidents| Evidence
    Evidence -->|Weekly digest and quarterly packet| Team
```

**Three feedback loops.**

1. **Gate.** The dispatcher runs the worker again with the failed gate step and its output while attempts remain. An identical failure twice, an exhausted budget or a gate timeout ends the run.
2. **Review.** Independent reviewers check a change once its gate passes. Blocking findings, a failed review or a worker question end the run and go to a person, who can clarify the requirement or authorize follow-up work.
3. **Outcomes.** On the pull request, the control plane reviews the change again, independently, and labels its risk. Merges, reverts, incidents and reactions on its comments are recorded against that review. People read the digests and change the policy. Nothing changes the system's behavior automatically.

A successful local run stays ready until someone asks to publish it. The control plane approves at most. A person always merges.

## What each team sets up

| | Once per organization | Once per repository | For each task |
|---|---|---|---|
| **Factory CLI** | Grant package read access. Approve model providers for the source code. Provide a CI runner that can reach GitHub. | Choose a preset and level, install or adopt, configure the gate and the review guides. For Level 7, set worker and reviewer credentials and a Git remote. | Commit a requirement and a scoped task, run the dispatcher, answer questions, inspect the reviewed draft PR. |
| **Control plane** | Create the GitHub App, host the service, set its secrets and the OpenAI key. Keep the dashboard behind SSO. | Add `policies/<owner>/<repo>.json`: human-only paths, change classes and their autonomy levels, any extra agent identities, and budgets. Start in observe mode, compare with past PRs, then enable auto-approval. Turn on "dismiss stale approvals" in branch protection. | Nothing. Read the verdict comment and the risk label, react to findings with 👍 👎 🤔, and merge. |

You can use either part alone. The CLI works without the control plane, and the control plane reviews any PR, whoever wrote it.

| Part | Path | What it is |
|---|---|---|
| Factory CLI | [`packages/cli`](../packages/cli) | Runs coding agents in your repository, behind specs, a gate and read-only reviewers. Published as `@krackenberg/agentic-factory`. |
| Control plane (PR-3PO) | [`services/control-plane`](../services/control-plane) | A GitHub App that reviews every PR with up to 15 AI reviewers, grades its risk and approves only eligible low-risk changes. |
| Shared core | [`packages/core`](../packages/core) | The finding format, policy, verdict engine and reviewer catalog that both parts use. A `high` finding means the same thing on your laptop and on a PR. Changes here always need a human reviewer. |

## Set up the repository

You need Node.js 22.13 or newer, npm and Git.

```bash
git clone https://github.com/krackenberg/agentic-studio.git
cd agentic-studio
npm run setup      # links core into the control plane, installs the CLI's dev dependencies
npm test           # core, control plane + policy check, then the CLI
```

You can also run one part at a time: `npm run test:core`, `npm run test:control-plane` or `npm run test:cli`.

> [!NOTE]
> The CLI is not an npm workspace. Run its own commands, such as `npx vitest run`, from `packages/cli`, because its tests resolve paths from the current directory. The CLI suite also contains tests for the Python, Go, JVM and .NET presets. They fail unless those toolchains are installed.

## Use the factory CLI in a project

The CLI is installed into a project, not run from this repository. Its full guide is [packages/cli/docs/user-guide.md](../packages/cli/docs/user-guide.md), and the command reference is [packages/cli/docs/cli.md](../packages/cli/docs/cli.md). This section is the short version.

### 1. Install

```bash
npm config set @krackenberg:registry https://npm.pkg.github.com --location=user
npm login --scope=@krackenberg --registry=https://npm.pkg.github.com --auth-type=legacy
git init
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init
npm exec -- factory check --level 3
```

For an existing project add `--adopt`. For another language add `--preset python|go|jvm|dotnet`. The shared core is bundled in the CLI package, so you install nothing else.

### 2. Pick a level

Each level adds to the ones below it. Promote with `factory init --level N`, then check with `factory check --level N`.

| Level | What it adds |
|---|---|
| 3 | `AGENTS.md` instructions for agents, typecheck and tests, source rules |
| 4 | Requirements in `specs/` and `@req` citations in tests (`factory trace`) |
| 5 | Independent reviewers chosen by changed paths (`review-scope`, `review-gate`) |
| 6 | One gate (`gate.steps.json`) run by a Git hook, Claude Code hooks and CI |
| 7 | A dispatcher that runs agents in separate worktrees and publishes draft PRs |

### 3. Review a change (level 5)

1. Stage the review: `npm exec -- factory review-scope --base main`. This replaces `.review/` and lists each selected reviewer as blocking or advisory.
2. Run each selected reviewer. In Claude Code, the `pr-review` skill does this. You can also use `tools/codex-review.mjs` (needs the `codex` CLI) or the on-device reviewer in `tools/local-review` (macOS, needs `swiftc`).
3. Each reviewer writes one JSON object to `.review/results/<name>.json`, in the format in [review-contract.md](../packages/cli/docs/review-contract.md). `{"findings": []}` means no findings.
4. Decide: `npm exec -- factory review-gate`.

| Result | Exit code | What to do |
|---|---|---|
| `APPROVE` or `NO_REVIEW_NEEDED` | 0 | Continue. |
| `REQUEST_CHANGES` | 1 | Fix each `BLOCKING` line. A `high` or `critical` finding from a blocking reviewer blocks, whatever its confidence. |
| `INCOMPLETE` | 2 | A result is missing or invalid. Rerun that reviewer. A leftover `.md` result means the reviewer used the old text format. |

The gate also prints `RISK: <grade> (score N)` and a 12-character fingerprint on each blocking line. The same problem keeps the same fingerprint across runs, and repeated reports of one claim print once, as `(N reports)`.

#### Rule on a claim once

When you have checked a blocking claim and it is wrong, record a ruling so the next run does not ask again. Keep the rulings in a file a worker cannot edit, such as `.harness/rulings.json`, and pass it explicitly:

```sh
npm exec -- factory review-gate --rulings .harness/rulings.json
```

The file is a JSON array. Each entry needs the full 64-character `fingerprint`, a `disposition`, a `reason`, `ruledBy` and `ruledAt`:

| Disposition | Effect on a later run |
|---|---|
| `dismissed` | The claim is listed as `RULED` and does not block. |
| `non-blocking` | The same, for a valid point that should not hold the change. |
| `upheld` | The claim still blocks, marked `(previously upheld)`. |
| `fixed` | The claim still blocks, marked `(previously fixed)`, because its return may be a regression. |

A ruling covers only the same reviewer making the same claim about the same file. A reworded claim gets a new fingerprint and needs a new ruling. Without `--rulings` no ruling applies, and the plain command a worker may run takes no arguments. A rulings file that does not validate stops the gate with exit 2.

In a replay of five review rounds on one real pull request, this cut the claims a person faced after the first round from about 144 per round to 12 to 23, and no claim a person had upheld was cleared.

### 4. Dispatch background agents (level 7)

1. Set the worker and reviewer in `dispatch.config.json`. The default worker is the Claude CLI and needs `ANTHROPIC_API_KEY`.
2. Write a task from `templates/TASK.md` into `tasks/<id>.md`. Cite an approved requirement and limit `allowedPaths`.
3. Run it: `npm exec -- factory dispatch run <id>`, then `npm exec -- factory dispatch status`.
4. After a retryable gate failure the worker gets another attempt, up to three by default. A blocking or failed review, or a worker question, ends the run for a person to look at.
5. When a task is `ready`, inspect the diff, then `npm exec -- factory dispatch publish <id>` opens a draft PR.

A person always reviews and merges. In this release the CLI can at most open a draft PR.

## Run the control plane

The control plane is a GitHub App. One Node process receives webhooks, runs the reviews and stores the evidence. Its full reference is [services/control-plane/README.md](../services/control-plane/README.md).

### 1. Run it locally

```bash
npm install                        # at the repository root
cd services/control-plane
cp .env.example .env               # then export the values with your secret manager
npm test
npm run policy:check
npm start
```

The dashboard is at `http://localhost:8787/` and health is at `/healthz`.

| Variable | Purpose |
|---|---|
| `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET` | The App's identity and the webhook signature secret |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | The reviewer model (default `gpt-5.6-terra`) |
| `INPUT_USD_PER_1M`, `OUTPUT_USD_PER_1M` | Token prices, for cost tracking |
| `DATABASE_PATH`, `POLICY_DIRECTORY` | SQLite evidence store and per-repository policy files |
| `INTERNAL_API_TOKEN` | Protects `POST /api/incidents` and `POST /api/baselines` |
| `FEEDBACK_SYNC_MINUTES`, `FEEDBACK_LOOKBACK_DAYS` | Reaction polling (default every 60 minutes, last 30 days; `0` turns it off) |

### 2. Connect it to GitHub

1. Create a GitHub App with these repository permissions: Checks read, Commit statuses read, Contents read, Issues write, Pull requests write, Metadata read. Do not grant merge or administration access.
2. Subscribe to `Pull request` and `Repository dispatch` events, and point the webhook at `https://YOUR_HOST/webhooks/github`.
3. In branch protection, turn on "Dismiss stale pull request approvals when new commits are pushed".

### 3. What happens to each pull request

1. The App checks the webhook signature, then waits for the required CI checks on the head commit.
2. It sends the diff to every relevant reviewer lens at once. Lenses that do not apply are skipped and cost nothing.
3. The core verdict engine grades the risk as low, medium or high from the findings, the checks and the repository's policy.
4. It posts each finding as a comment, sets a `pr-3po:risk-*` label and posts a verdict comment.
5. It approves only if the change is low risk, every check passed and no hard stop fired. The approval is pinned to the reviewed commit. It never merges.
6. It records the whole review in the evidence store with a hash-chained audit log.

A change always needs a human when:
- a bot other than a configured agent identity authored it
- an agent took part and the change's class is below A2 (see [Give agents autonomy](#give-agents-autonomy))
- it touches authentication, secrets, infrastructure, CI, migrations, the policy or the core
- the diff was truncated
- a reviewer failed
- the repository's model spend is over its daily or monthly budget (see [Set a budget](#set-a-budget))

### 4. Set the policy

The defaults are in `config/default-policy.json`. You can override them per repository in `policies/<owner>/<repo>.json`. Nested objects merge, but arrays replace the defaults. The exception is `neverAutoApprovePaths`, `alwaysRequireHumanContent` and `agentIdentities`: those are always inherited and can only be extended, so no repository can remove the safety floor.

Roll out in this order:
1. Start in observe mode, with `autoApprove.enabled: false`.
2. Compare the results with past PRs, for example with `npm run simulate -- ./historical-prs`.
3. Turn on auto-approval one repository at a time.

### Set a budget

`budget` sets a daily and a monthly ceiling, in US dollars, on each repository's model spend. Spend is the token cost of the reviews stored for that repository in the current UTC day and month, including the review being decided.

With `budget.enforce` on (the default), spend over either ceiling stops auto-approval. Reviews still run, post their findings and set the risk label, so a person reviews with the same evidence. The verdict comment says which ceiling was passed. The check runs again just before approving, so other reviews that finished in between count. Spend equal to a ceiling is within budget.

Approval resumes when the next UTC day or month starts, or when a person raises the ceiling in the policy. With `enforce` off, spend is recorded and shown on the dashboard but blocks nothing.

### Give agents autonomy

Each change gets an **autonomy level** from the paths it touches:

| Level | Meaning |
|---|---|
| A0 | A person owns the change. |
| A1 | The system comments; a person approves. |
| A2 | The system may approve a low-risk change. |
| A3 | The system may merge. A class may be set to A3, but merging is not built yet: the control plane only approves and records what it would have merged (shadow mode, below). |

The policy sets the levels:
- `changeClasses` lists path patterns and a level for each class. A file in several classes takes the strictest level, and so does a change with several files.
- `defaultAutonomy` is the level of a file no class matches. The default is A1.
- Files on human-only paths are always A0.

The levels apply to **agent work**. A change is agent work when the PR author, or any commit's author or committer, matches `agentIdentities` (GitHub logins or commit emails). The control plane reads every commit of the PR to check. If it cannot read them all (GitHub lists at most 250), it treats the change as agent work. Agent work is approved only at A2. A configured agent account may open PRs at A2; other bots still need a person. Human changes are not affected by the levels.

The default policy:
- **Agents:** `factory-agent[bot]` and `dispatch@dispatch.invalid`, the factory dispatcher's default commit email. If you change the dispatcher's `commit.author`, add that email. A repository can add identities but cannot remove these.
- **A2:** `docs` (`docs/**`, `**/*.md`) and `tests-only` (test files and folders).
- **A0:** `agent-harness`: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.githooks/`, the gate, dispatcher and factory config, `specs/` and `tasks/`. An agent may not approve a change to its own rules.
- **A1:** everything else.

The verdict also gives an `action`: `comment` (a person decides), `approve` or `merge`. `merge` needs every file in an A3 class, an agent author, no finding above `low` at any confidence, green checks, at most `merge.maxChangedLines` changed lines and `merge.maxFiles` files, no file on `neverMergePaths`, and `merge.enabled` on. `neverMergePaths` is inherited, like `agentIdentities`, and by default lists the agent-harness paths. With `merge.enabled` off (the default) an A3 class behaves like A2, and the verdict's `wouldMerge` records whether it would have merged.

#### Shadow mode

The control plane never merges. For every review it records whether it would have merged that head SHA, in the evidence record (`shadowMerge`) and as a `review.shadow_merge` audit event. The verdict comment says "Shadow merge: the system would merge this change" when it would, and lists up to three reasons when a change in an A3 class would not merge. Even with `merge.enabled` on, the change is only approved.

To see how its decisions compare with what people did, open the dashboard's "Shadow merge" table, call `GET /api/shadow`, or run `npm run shadow:report -- [days] [owner/repo]`. For each PR, the first head SHA the system would have merged is judged:

| Outcome | Meaning |
|---|---|
| agreed | A person merged that same SHA. |
| changed | A person merged after more commits, so the system would have merged too early. |
| rejected | The PR was closed without merging. |
| reverted | The PR was merged and later reverted. |
| open | Not merged or closed yet. |
| unverified | Merged before the control plane recorded the merged head SHA. |

The pilot's exit rule is at least 20 agreed and no changed, rejected or reverted. CI on the default branch after a merge is not tracked yet, so check it by hand before turning merging on.

The verdict comment shows the change class, its level and whether an agent took part. Factory PRs open as drafts, and drafts are never approved, so a person still marks an agent PR ready for review.

`npm run policy:propose -- /path/to/repo owner/repo` drafts a candidate list of human-only paths. It only prints them. A person reviews the list and submits it as a normal PR.

### 5. Operate it

| Command | What it does |
|---|---|
| `npm run feedback:sync` | Pulls 👍 👎 🤔 reactions on finding comments once |
| `npm run digest` | Weekly calibration digest per reviewer and rule |
| `npm run quarterly` | 92-day control review packet with a sample of up to 25 reviews |
| `npm run simulate -- DIR` | Runs the council on exported PRs with no GitHub writes, and reports cost and eligibility |
| `npm run policy:check` | Validates every policy file |
| `npm run shadow:report -- [days] [owner/repo]` | Shadow merge decisions and how people handled each PR |

API: `GET /api/reviews`, `GET /api/reviews/:runId`, `GET /api/metrics`, `GET /api/digest/weekly`, `GET /api/shadow`, plus the token-protected `POST /api/incidents` and `POST /api/baselines`. No feedback changes the system's behavior automatically.

## Change the shared core

`packages/core` is plain JavaScript (ES modules) with JSDoc and an `index.d.ts`. It has no dependencies and does no I/O.

| Module | Holds |
|---|---|
| `finding.js` | The finding schema, validation and fingerprints |
| `policy.js` | Policy layering, validation and the policy digest |
| `verdict.js` | `determineVerdict` and `isBlockingFinding`, including the agent and budget hard stops and the merge rules |
| `autonomy.js` | Change classes, autonomy levels and agent detection |
| `rulings.js` | Merging findings by fingerprint and applying a person's earlier rulings |
| `catalog.js` | The 15 reviewer lenses, their prompts and when each applies |
| `glob.js` | Path matching for policy rules and lenses |

A change here changes what the system may approve. The control plane never auto-approves a change under `packages/core/**`. Run `npm run test:core`, then run the control plane and CLI tests too, because both import the core.

## Life of a change today

1. A person writes a requirement in `specs/` and a task in `tasks/`.
2. `factory dispatch run` starts a coding agent in its own worktree.
3. The agent edits code until the gate passes.
4. Read-only reviewers check the change, and `review-gate` decides. Blocking findings end the run and go to a person.
5. `factory dispatch publish` opens a draft PR.
6. GitHub runs CI. The control plane reviews the PR, labels its risk and may approve it.
7. A person merges, or asks for changes.
8. Merges, reverts and incidents are recorded against the review.

## Troubleshooting

| What you see | What to do |
|---|---|
| CLI tests fail when run from the repository root | Run them from `packages/cli`, or use `npm run test:cli`. |
| `review-gate` says a result is not valid JSON | The reviewer added text around the JSON. Only one surrounding code fence is allowed. Rerun the reviewer. |
| `review-gate` says "results are JSON now" | A `.md` result from the old text format is still in `.review/results/`. Rerun that reviewer. |
| npm returns 401 or 403 when installing the CLI | Check the `@krackenberg` registry setting and your package read access. |
| The control plane does not approve a low-risk PR | Check the verdict comment. Common reasons: a check is missing or failed, the head SHA moved, a bot authored the PR, a human-only path matched, or the budget is spent. |
| Node prints an experimental warning for `node:sqlite` | This is expected on Node 22. |

## Architecture

The component view: what runs where, and which parts import the core. The dashed box at the bottom lists planned parts. Regenerate the image with `node docs/architecture.mjs`.

![agentic-studio architecture](architecture.svg)

## Not built yet

These are planned but not in the code:

- **Hosting and identity:**
  - a sandboxed worker-runner service
  - a separate publisher App identity that opens PRs
  - issue intake
  - Postgres with a job queue
- **Learning loop:**
  - a learning loop that proposes promoting or demoting a change class from its outcomes (levels are set by hand today)
  - change classes by kind of change, such as dependency patch bumps, not only by path
- **A3 automatic merging:** the verdict's merge rules and shadow mode are built; the merge itself, post-merge reverts and demotion, and the digest and sampling are not
