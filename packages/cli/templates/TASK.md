---
id: <task id, equal to the file name without .md; lower-case letters, digits, hyphens>
requirements: ["REQ-XXX-001"]
allowedPaths: ["src/**", "tests/**"]
dependsOn: []
maxIterations: 3
timeoutMinutes: 30
---
<!-- Front matter is read by `scripts/dispatch.mjs` (see docs/background-agents.md). Delete it for a task you give to an interactive session. -->
# Task: <one line>

## Outcome
<Observable end state. Point at requirements instead of restating them.>
Requirements: specs/<feature>/REQUIREMENTS.md

## Done when
- `npm run typecheck && npm test` pass
- `npm run check:trace -- --strict` passes
- <any extra verifiable condition>

## Constraints
- <boundaries: what must not change, what must be reused, what needs asking first>

## Out of scope
- <explicitly excluded work>

## Context to read first
- `AGENTS.md`, then the `docs/` entries for this task
- <specific files>

## Report back
- What changed and the test results
- Decisions you made that the requirements did not cover (candidates for the codify step)
