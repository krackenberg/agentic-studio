# Level 6 — Harness Engineering

**Goal:** the environment, not the agent's memory, stops bad work. Checks run automatically (backpressure) and the agent cannot weaken or skip them (security boundaries).

## Acceptance checks (`npm run check:level -- 6`, includes Levels 3 to 5)
- [ ] `gate.steps.json` and `scripts/gate.mjs` exist; `npm run gate` and `npm run setup` are defined
- [ ] `.githooks/pre-commit` is executable and calls `scripts/gate.mjs` (a test also asserts git tracks it with mode 100755)
- [ ] `.github/workflows/ci.yml` exists (tests assert it calls the gate with `permissions: contents: read`, pinned actions and no persisted token)
- [ ] `.claude/settings.json` parses and registers PreToolUse, PostToolUse and Stop hooks (tests assert the deny and allow rules and the hook timeouts)
- [ ] `.harness/` is gitignored
- [ ] `docs/harness.md` exists; `AGENTS.md` still fits in 100 lines
- [ ] Typecheck and all tests pass, including the harness tests under `tests/scripts/`

## Design notes
- **One gate, many callers.** The pre-commit hook, CI and the Stop hook all run `scripts/gate.mjs`, which reads `gate.steps.json`. The gates cannot drift apart.
- **Fail closed where it matters.** A missing or broken gate config fails the gate. The Bash guard blocks malformed input. The Stop hook fails open on bad input so a broken hook cannot trap a session; the post-edit hook does too, which is harmless because PostToolUse cannot block.
- **The agent cannot edit its own harness.** Deny rules cover the settings, the hook, the gate, the hook scripts, the workflow, and the files the gate runs through (`package.json`, `tsconfig.json`, `scripts/check-level.mjs`, `scripts/check-traceability.mjs`); humans change those.
- **Hooks are bypassable by a human** (`--no-verify`). CI is the backstop against a local `--no-verify`; it is not unbypassable (a push can edit the workflow or use `[skip ci]`, and branch protection is a GitHub setting).
- **Deny rules are not a sandbox.** They match the command text the agent writes. Real isolation needs an OS sandbox.
- **What is not yet verified:** the Bash guard and the post-edit hook in a live session. The CI workflow has run green on GitHub, and the Stop hook has blocked live sessions on a red gate.
