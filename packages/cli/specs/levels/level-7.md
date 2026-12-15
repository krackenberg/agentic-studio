# Level 7 — Background Agents

**Goal:** work runs without a person watching and comes back as something a person can review. The human owns intent and review, not logistics. Requirements: `specs/background-agents/REQUIREMENTS.md`.

## Acceptance checks (`npm run check:level -- 7`, includes Levels 3 to 6)
- [ ] `scripts/dispatch.mjs`, its modules in `scripts/lib/` and `dispatch.config.json` exist; the config names a worker and a review command and two different model labels
- [ ] `.claude/worker-settings.json` denies `git push` and `gh`; `.claude/settings.json` denies edits to the dispatcher, its modules, the config and the worker profile
- [ ] `package.json` defines `dispatch`; `.gitignore` lists `.agent/`
- [ ] Every file in `tasks/` passes the dispatcher's own task validation
- [ ] `templates/TASK.md` has the front matter fields; `docs/background-agents.md` exists; `AGENTS.md` still fits in 100 lines
- [ ] Typecheck and all tests pass, including `tests/scripts/dispatch-*.test.ts`

## Design notes
- **Hand-off is a file.** A task names its requirements and the paths it may touch. A task that does not is refused before anything runs.
- **The worker is untrusted.** It runs in its own worktree with a scrubbed environment and a scratch home; it never holds push or PR credentials. Only the dispatcher publishes, as a draft, and only with `--publish` or `dispatch publish <id>`.
- **The environment decides done.** The dispatcher runs the gate itself, checks the changed paths and the git state after every step that ran untrusted code, and never treats a missing or unparseable result as success.
- **The loop is bounded.** Iterations, timeouts, and a no-progress rule stop it; a stuck worker asks (`needs-input`) instead of failing silently.
- **Not an OS sandbox.** A worker can still read or write what its user account can reach by absolute path.
- **What is not yet verified:** the reviewer subagents, a red gate driving a second attempt, `--parallel` and `worker.inheritHome`. A live worker, gate, `gh` push and draft PR, and the ready, blocked and needs-input outcomes have run.
