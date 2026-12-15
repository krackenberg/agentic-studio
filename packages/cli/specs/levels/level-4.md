# Level 4 — Compounding Engineering

**Goal:** every task runs the loop *requirements → plan → delegate → assess → codify*, and what each cycle learns is written back so the next cycle starts smarter.

## Acceptance checks (`npm run check:level -- 4`, includes Level 3)
- [ ] `templates/TASK.md` and `templates/REQUIREMENTS.md` exist
- [ ] `requirements-analyst` and `requirements-critic` are defined with name, description and model
- [ ] The critic runs on a different model than the analyst (the author never reviews itself)
- [ ] At least one feature spec exists under `specs/`
- [ ] `npm run check:trace -- --strict` passes: every requirement is cited by a test, every cited id exists, no blocking questions, no unconfirmed assumptions
- [ ] `docs/codify-log.md` has at least one dated entry

## The loop
See `docs/requirements-workflow.md`.

## Worked example
The example project in `examples/` took a feature spec through the loop: its integration tests carry `@req` tags, and its `docs/codify-log.md` records what was written back.
