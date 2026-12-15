# Level 3 — Context Engineering

**Goal:** an agent can start a task in this repo with dense, accurate context and no manual briefing.

## Acceptance checks (`npm run check:level -- 3`)
- [ ] `AGENTS.md` exists and is at most 100 lines (table of contents, not an encyclopedia)
- [ ] `CLAUDE.md` imports `AGENTS.md` instead of duplicating it
- [ ] Every `docs/*.md` file referenced from `AGENTS.md` exists
- [ ] No banned patterns in the source directories of `factory.config.json` (the preset bans `console.log`, `any`, `SELECT *`; projects add their own)
- [ ] No source file over `maxFileLines` lines (250 in the preset)
- [ ] `npm run typecheck` passes
- [ ] `npm test` passes

## Design notes
- Each rule in `AGENTS.md` names how it is enforced. A rule nothing enforces is a wish.
- Depth goes in `docs/`; the agent reads it on demand.
