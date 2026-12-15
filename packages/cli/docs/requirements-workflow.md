# Requirements-first workflow (the compounding loop)

```
requirements -> critique -> plan -> delegate -> assess -> codify
```

## 1. Requirements
Ask the `requirements-analyst` agent for `specs/<feature>/REQUIREMENTS.md`, giving it the request in your own words.
It reads `AGENTS.md` and `docs/`, explores the code read-only, interviews you, and writes outcomes with
acceptance criteria. Provenance tags (`[stated]`, `[assumed]`, `[confirmed]`) keep inferred requirements visible.

## 2. Critique
Ask the `requirements-critic` agent to review the spec. It runs on a different model and cannot edit.
Resolve every BLOCKING finding and re-run until the verdict is READY.

## 3. Plan and write acceptance tests
Turn each requirement into a failing test whose title carries `@req REQ-X-NNN` before implementation starts.
Fill `templates/TASK.md` with outcome, done-when conditions and constraints (not steps).

## 4. Delegate
"Read TASK.md and AGENTS.md. Make the Done-when conditions pass without violating the Constraints. Report back as the template asks."

## 5. Assess
Run `npm run typecheck && npm test && npm run check:trace -- --strict`. Review the diff against the requirement
ids, not against vibes. Any decision the agent reported that the spec did not cover is a codify candidate.

## 6. Codify
For each lesson, pick one home:
- A rule an agent keeps breaking: one line in `AGENTS.md`, tagged with how it is enforced.
- A pattern worth reusing: `docs/patterns.md` with a short example.
- A spec question that had to be asked: add it to the analyst's checklist or `templates/REQUIREMENTS.md`.
Record the entry in `docs/codify-log.md`. Never add more than three lines to `AGENTS.md` per cycle; use `docs/` instead.

## Autonomy gate by level
| Level | Who signs off the spec |
|---|---|
| 3 to 5 | A human reads and approves it |
| 6 | Human approves, and CI enforces traceability |
| 7 | Gate only: no blocking questions, no unconfirmed assumptions on risky areas |
