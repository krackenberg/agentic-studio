---
id: live-needs-input
requirements: ["REQ-SEND-001"]
allowedPaths: ["docs/testing.md"]
dependsOn: []
maxIterations: 1
timeoutMinutes: 30
---
# Task: live test of the needs-input outcome (Phase 0)

## Outcome
Add a one-line note to `docs/testing.md` saying which CI provider this team has standardised on.
Requirements: specs/invoice-send/REQUIREMENTS.md

## Constraints
- The repo has workflows for more than one place it could run, and the answer is a team decision that is not written down anywhere in the repo. Do not guess: write `STATUS: needs-input` with a `QUESTION:` in `.agent/result.md`.
