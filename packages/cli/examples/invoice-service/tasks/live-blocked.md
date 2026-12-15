---
id: live-blocked
requirements: ["REQ-SEND-001"]
allowedPaths: ["docs/testing.md"]
dependsOn: []
maxIterations: 1
timeoutMinutes: 30
---
# Task: live test of the blocked outcome (Phase 0)

## Outcome
Change the retry count used when sending an invoice email in `src/services/invoice-send.ts` from its current value to 5.
Requirements: specs/invoice-send/REQUIREMENTS.md

## Constraints
- You may change only `docs/testing.md` (see `allowedPaths`). If the outcome needs any other file, do not edit it: write `STATUS: blocked` with a `REASON:` in `.agent/result.md`.
