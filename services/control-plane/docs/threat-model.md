# Threat model

## Protected assets

- Integrity of approval decisions and repository policy
- GitHub App private key, installation tokens, webhook secret, and model API key
- Customer source code and diff content sent for review
- Audit evidence, reaction data, incident links, and cost data

## Trust boundaries and mitigations

- **GitHub to service:** verify `X-Hub-Signature-256` with constant-time HMAC
  comparison; log delivery IDs; fetch authoritative PR state after the webhook.
- **Checks to review:** require completed checks, re-fetch the head SHA after
  waiting, and abandon stale work. A new synchronize event is queued behind any
  in-flight review for the same PR.
- **Diff to model:** treat PR title/body/diff as untrusted data, constrain output
  with a strict JSON schema, validate again in code, and prohibit model-emitted
  approval/risk decisions. Never expose credentials in prompts.
- **Model to gate:** only validated findings cross the boundary. Deterministic
  code applies confidence thresholds, path/content gates, reviewer health,
  author identity, check state, and policy.
- **Service to GitHub:** use installation-scoped, short-lived tokens and minimal
  permissions. Do not grant merge/admin permission.
- **Operators to evidence APIs:** put all dashboard/API routes behind SSO at the
  ingress. Mutation endpoints additionally require `INTERNAL_API_TOKEN`.
- **Evidence store:** encrypt the disk, restrict filesystem access, back it up,
  alert on audit-chain failure, and export immutable quarterly snapshots.

## Residual risks

- A model can miss a real defect. Human-only policy surfaces, CI, branch
  protection, drift sampling, and incident/revert monitoring reduce but do not
  eliminate this risk.
- GitHub file patches may be absent or truncated. The service treats its own
  context truncation as a hard stop; repositories should also configure human-
  only rules for binary/generated assets where GitHub provides no useful patch.
- SQLite plus an in-process queue is not horizontally durable. Production HA
  requires a durable queue and transactional shared database.
- Content regexes can false-positive or miss novel spellings. Review them per
  repository and retain conservative path rules as the primary control.
