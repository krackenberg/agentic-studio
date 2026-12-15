---
id: example-testing-tip
requirements: ["REQ-SEND-001"]
allowedPaths: ["docs/testing.md"]
dependsOn: []
maxIterations: 2
timeoutMinutes: 30
---
# Task: add a "run one test file" tip to the testing guide

## Outcome
`docs/testing.md` tells a reader how to run a single test file (`npx vitest run <path>`) in one or two lines.
Requirements: specs/invoice-send/REQUIREMENTS.md

## Done when
- `docs/testing.md` contains the tip and is still short
- The dispatcher runs the gate after you finish; do not run `npm run gate` yourself

## Constraints
- Change only `docs/testing.md`.

## Out of scope
- Any code or test change.

## Report back
- One sentence in `SUMMARY:` of `.agent/result.md` naming what you added.
