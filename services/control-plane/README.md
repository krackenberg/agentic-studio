# PR-3PO

PR-3PO is a GitHub App that waits for CI, reviews a pull request with a
parallel council of specialist AI reviewers, assigns a low/medium/high risk
grade with deterministic TypeScript, and automatically approves only eligible
low-risk changes.

The model never decides whether to approve. It emits bounded, schema-validated
findings with severity, confidence, evidence, and a stable rule ID. The verdict
engine in [`packages/core/src/verdict.js`](../../packages/core/src/verdict.js) is ordinary code driven by the
versioned policy in [`config/default-policy.json`](config/default-policy.json)
and optional per-repository overrides under [`policies/`](policies/).

The default model is `gpt-5.6-terra`, selected as the current balance of quality
and cost in the [official OpenAI model guide](https://developers.openai.com/api/docs/models/gpt-5.6-terra).
Model name and token pricing are policy fields, and each specialist records the
actual model identifier returned by the API in its evidence.

## Safety invariants

- At least one configured CI check must complete successfully. Required check
  names can be pinned per repository. Failed, missing, pending, or timed-out
  checks cannot lead to approval.
- Bot-authored PRs can be reviewed but never autonomously approved. Agent work
  is the one exception, and only in change classes at autonomy A2: a PR whose
  author, or any commit's author or committer, matches `agentIdentities` is
  approved only when every file is in an A2 class (docs and tests by default).
  If the commit list cannot be read in full, the PR is treated as agent work.
  See [the user guide](../../docs/USER_GUIDE.md#give-agents-autonomy).
- Authentication, authorization, tenant, secret, encryption, infrastructure,
  CI/CD, migration, and governance changes are human-only based on deterministic
  path and content rules—not model judgment.
- A failed applicable reviewer, truncated diff, draft PR, qualifying finding,
  or stale head SHA fails closed. The head SHA is re-checked immediately before
  approval, and the approval is submitted with `commit_id` set to the reviewed
  SHA, so a push during review can never inherit the approval. Also enable
  "Dismiss stale pull request approvals when new commits are pushed" in branch
  protection.
- PR-3PO approves; it never merges. Existing branch protection remains the
  final shipping control.
- The service never edits its prompts or policy. Suppressions are ordinary,
  human-reviewed policy changes and expire within 90 days.
- Changes to PR-3PO policy, reviewer prompts/routing, or the deterministic
  verdict engine are themselves human-only paths, so the bot cannot approve a
  change to its own authority.

## Council

Fifteen reviewers live in [`packages/core/src/catalog.js`](../../packages/core/src/catalog.js):
correctness, security and tenant isolation, test adequacy, blast radius,
revertibility, performance, supportability, infrastructure as code, database
migrations, GitHub Actions, supply chain, backup/restore correctness, API
compatibility, privacy/data governance, and concurrency/resilience.

All applicable reviewers start together with `Promise.all`. Reviewers with no
relevant changed path or diff content record an explicit skip and spend no model
tokens. They cannot see one another's output.

```mermaid
flowchart LR
  A["Signed GitHub webhook"] --> B["Wait for required checks"]
  B --> C["Fetch and freeze head SHA, diff and commit authors"]
  C --> D1["Correctness"]
  C --> D2["Security"]
  C --> D3["Tests"]
  C --> DN["12 other lenses"]
  D1 --> E["Validated findings"]
  D2 --> E
  D3 --> E
  DN --> E
  E --> F["Deterministic verdict engine: risk, change class and autonomy level, agent check, budget"]
  P["Versioned repo policy: classes, agent ids, budgets"] --> F
  F --> G["Risk label + evidence comments"]
  F -.->|"Shadow: would it merge?"| S["Shadow merge record, no merge call"]
  S --> I
  F -->|"Low risk, class allows it, within budget"| R["Recheck head SHA and spend"]
  R --> H["GitHub APPROVE review"]
  G --> I["SQLite audit + metrics"]
  H --> I
```

## Run locally

Requirements: Node.js 22.13 or newer. There are no third-party runtime
dependencies. The only package dependency is the shared core,
`@krackenberg/factory-core` (`packages/core`), which npm workspaces link
when you run `npm install` once at the repository root.

```bash
(cd ../.. && npm install)
cp .env.example .env
# Export the values from .env with your preferred secret manager.
npm test
npm run policy:check
npm start
```

The use of `node:sqlite` may print an experimental-module warning on Node 22.
The dashboard is at `http://localhost:8787/`; health is at `/healthz`.

## GitHub App configuration

Grant these repository permissions:

- Checks: read
- Commit statuses: read
- Contents: read
- Issues: write (risk labels and finding comments)
- Pull requests: write (review approval)
- Metadata: read

Subscribe to `Pull request` and `Repository dispatch` events. GitHub has no
reaction webhook, so reaction feedback is collected by polling (see below). Point
the webhook to `https://YOUR_HOST/webhooks/github`, set the same secret in
`GITHUB_WEBHOOK_SECRET`, and provide the App ID and PEM private key through the
environment. Configure branch protection independently; do not grant this App
merge or administration permission.

## Repository policy

The default is intentionally conservative. Add
`policies/<owner>/<repository>.json` for each onboarded repository. Nested
objects merge, while arrays replace the defaults. This means a repository that
overrides `alwaysRequireHuman` should copy the default entries it still needs.
Four universal arrays are exceptions: `neverAutoApprovePaths`,
`alwaysRequireHumanContent`, `agentIdentities` and `neverMergePaths` are always inherited and may only be extended, so a
repository override cannot remove the system's security and self-governance
floor.

Before enabling `autoApprove.enabled`, a human should audit the proposed
human-only paths against that repository's tenant boundaries, credential flows,
deployment topology, data migrations, and irreversible operations. Start in
observe-only mode by setting `autoApprove.enabled` to `false`, compare results
to historical PRs, then enable repositories individually.

`OPENAI_API_KEY=... npm run policy:propose -- /path/to/repo owner/repo` scans a
repository and prints an AI-generated candidate list to stdout. It never writes
or installs policy. Humans must audit the output and submit the chosen rules as
a normal PR.

Suppressions require a reviewer ID, stable rule ID, justification, approver,
and expiry. Runtime ignores expired suppressions, and policy validation rejects
an expiry more than 90 days away.

## Evidence, feedback, and outcomes

Each review stores the PR/head SHA, policy digest, check results, every reviewer
status and finding, verdict reasons, approval result, token-derived cost,
latency, and diff size. Audit events form a SHA-256 hash chain; `/healthz`
verifies the chain. Query a single record at `/api/reviews/:runId` or up to 1,000
records at `/api/reviews?limit=1000`. Filters make the quarterly approval pull a
single request, for example
`/api/reviews?approved=true&since=2026-07-01T00:00:00Z&limit=1000`; `repository`
is also supported.

Every finding is a separate GitHub comment. 👍, 👎, and 🤔 reactions are linked
to its reviewer and rule ID. Because GitHub does not deliver reaction events to
Apps, the server polls the reactions on finding comments from the last
`FEEDBACK_LOOKBACK_DAYS` (default 30) every `FEEDBACK_SYNC_MINUTES` (default 60;
`0` disables it). `npm run feedback:sync` runs one pass on demand. Each
reaction is stored and audited once; reactions from bot accounts are ignored,
and a removed reaction is not retracted. `npm run digest` produces the weekly
calibration digest. No feedback changes behavior automatically.

Shadow merge: each evidence record has `shadowMerge`, whether the system would
have merged that head SHA and why not, also written as a `review.shadow_merge`
audit event. Nothing calls GitHub's merge API, even with `merge.enabled` on.
`GET /api/shadow`, the dashboard's "Shadow merge" table and `npm run
shadow:report -- [days] [owner/repo]` compare each PR's first would-merge SHA
with what happened: agreed (merged at that SHA), changed (merged after more
commits), rejected (closed unmerged), reverted, open, or unverified (merged
before head SHAs were recorded). Merge events now store the merged head SHA, and
closed-unmerged PRs are recorded.

Merged PR events provide time-to-merge. Merged revert PRs link back to their
targets. Incidents and post-mortems can link PRs through `repository_dispatch`
or the authenticated `POST /api/incidents` endpoint; the evidence record and
whether it was AI-approved are resolved immediately. `npm run quarterly`
produces the 92-day control review packet and a deterministic sample of up to 25
reviews.

Import pre-bot baselines with an internal-token-protected request:

```bash
curl -X POST https://YOUR_HOST/api/baselines \
  -H "Authorization: Bearer $INTERNAL_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"repository":"owner/repo","sampleSize":500,"medianTimeToFirstReviewMs":7200000,"medianTimeToMergeMs":64800000,"revertRate":0.018,"incidentRate":0.004}'
```

The dashboard and `/api/metrics` show volume, risk distribution, approvals,
cost, first-review latency, merge latency, reverts, linked incidents, baselines,
and audit integrity. Each evidence record includes daily/monthly cost versus its
repository policy ceilings. With `budget.enforce` on (the default), spend over
either ceiling is a hard stop: reviews still run and publish, but nothing is
auto-approved until the next UTC day or month or a higher ceiling. Model calls
are not stopped.

For pre-launch cost and eligibility modeling, export historical PRs as one JSON
fixture per file with `{pullRequest, files, checks, commits}` in a directory, then run
`OPENAI_API_KEY=... npm run simulate -- ./historical-prs`. The command performs
no GitHub writes and reports the full distribution plus average/total model
cost. `commits` is `{identities, complete}` in the shape `listCommits` returns;
without it, every PR counts as agent work because the default policy names agent
identities. `SIMULATION_CONCURRENCY` controls parallel PRs; each PR's council is also
parallel internally.

## Incident dispatch shape

Status-page or post-mortem automation can send a `repository_dispatch` with
event type `incident_declared` or `postmortem_filed`:

```json
{
  "event_type": "incident_declared",
  "client_payload": {
    "id": "INC-2041",
    "url": "https://status.example/incidents/2041",
    "declaredAt": "2026-08-12T03:14:00Z",
    "pullRequests": ["https://github.com/owner/repo/pull/42"]
  }
}
```

## Deployment notes

Run one writer process per SQLite database and place the database on durable,
encrypted storage with backups. For horizontal scaling, replace
`EvidenceStore` with a transactional PostgreSQL implementation and use a durable
queue for review jobs; the current in-process coordinator is intentionally
single-service. Terminate TLS at the ingress, keep the dashboard behind SSO,
rotate GitHub/OpenAI/internal tokens, and set log retention to the control's
evidence-retention period.

See [`docs/control-mapping.md`](docs/control-mapping.md) and
[`docs/threat-model.md`](docs/threat-model.md) before production rollout.
