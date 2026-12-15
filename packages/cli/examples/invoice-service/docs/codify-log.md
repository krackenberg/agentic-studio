# Codify log

One entry per loop cycle. Newest first. Format: what the cycle surfaced, then where it was written back.
The history before this project moved out of the factory repository is in the factory's `docs/codify-log.md`.

## 2026-12-02 moved out of the factory (Phase 1)
- **Surfaced:** the factory's checks hard-coded this project's tenant-key lint and tenant-isolation reviewer, so no other project could install the harness.
- **Written back:** the two tenant-key bans are `bannedPatterns` in `factory.config.json`, tested by `tests/config-tenant-key.test.ts`; `review-tenant-isolation` is a configured reviewer for `src/services/**`; rule 10 in `AGENTS.md` is now enforced through the config.
