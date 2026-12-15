# Review contract

Every review subagent's final message is one JSON object and nothing else. `scripts/review-gate.mjs` validates it against the shared findings schema (`findingsJsonSchema` in `@krackenberg/factory-core`), so the format is not optional. The same schema is used by the control plane, so a finding means the same thing locally and on a pull request.

```json
{
  "findings": [
    {
      "ruleId": "unvalidated-owner-id",
      "title": "Owner id taken from the request body",
      "description": "The handler trusts body.ownerId, so a caller can read another user's records.",
      "severity": "critical",
      "confidence": 0.9,
      "file": "src/services/records.ts",
      "line": 42,
      "recommendation": "Take the owner id from the authenticated session.",
      "evidence": "const owner = req.body.ownerId;"
    }
  ]
}
```

`{"findings": []}` is a pass. The orchestrator saves the message verbatim to `.review/results/<name>.json`. A single surrounding Markdown code fence is tolerated; any other text is not.

## Fields
Every field is required, and no other field is allowed. At most 20 findings.
- `ruleId`: a short kebab-case name for the kind of problem. The same problem gets the same `ruleId` every time.
- `title`: one line. `description`: what is wrong and why it matters.
- `severity`: `critical`, `high`, `medium`, `low` or `info`.
  - critical: exploitable now, or leaks data across users or tenants.
  - high: violates a rule in `AGENTS.md` or a requirement in `specs/`, or is a clear defect.
  - medium: likely bug, missing test, or hardening gap.
  - low: polish. info: a note that needs no action.
- `confidence`: 0 to 1, how sure you are that this is a real problem.
- `file` and `line`: the `path` and line in the changed tree. Use `null` only when the problem has no single location (for example a missing file). If you cannot point at the code, it is usually not a finding.
- `recommendation`: how to fix it.
- `evidence`: the exact code or text you are relying on, quoted from the file.

## Rules
- Review only your scope: your entry in `.review/scope.json`. No praise, no restating the diff.
- You are read-only. Never edit files.
- If you cannot complete the review (missing input, unreadable patch), return one `high` finding with `ruleId` `review-incomplete` saying why. Never return an empty list for work you did not do.

## What the gate does with this
- A reviewer that did not run, or whose output is not valid JSON or does not match the schema, is never a pass: the decision is INCOMPLETE (exit 2). The PROBLEM line names the reviewer and the first schema error.
- A `high` or `critical` finding from a non-advisory reviewer blocks, whatever its confidence. Advisory reviewers (currently `review-complexity`) never block. Any blocking finding gives REQUEST_CHANGES (exit 1), even if another reviewer is missing.
- Otherwise APPROVE (exit 0). If no reviewer applies to the change, NO_REVIEW_NEEDED (exit 0).
- The gate also prints `RISK: <low|medium|high> (score N)` from the shared verdict engine: severity weighted by confidence. It is information for the reader; the decision follows the rules above. Each BLOCKING line ends with a short fingerprint that stays the same when only line numbers move. Blocking findings with the same fingerprint print once, with `(N reports)`. With `--rulings <file>`, a fingerprint a person ruled `dismissed` or `non-blocking` prints as a `RULED` line and does not block; `upheld` and `fixed` rulings still block. The format is `Ruling` in `@krackenberg/factory-core`.
