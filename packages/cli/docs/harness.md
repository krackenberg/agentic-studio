# Harness (Level 6)

The harness makes the environment push back on bad work and keeps the agent inside a boundary. Requirements: `specs/harness/REQUIREMENTS.md`.

## One gate, three callers
`gate.steps.json` lists the steps; the factory's `scripts/gate.mjs` (`factory gate` in an installed project) runs them in order and stops at the first failure (non-zero exit, step name and last 40 lines of its output on stderr).
Steps are argument vectors with no shell, each with a timeout (default 600 s). A missing, broken or empty steps file fails the gate; it never passes silently.

| Caller | What it does | Bypass |
|---|---|---|
| `.githooks/pre-commit` | rejects the commit when the gate fails | `git commit --no-verify` (a human only; the agent's Bash guard blocks it) |
| `.github/workflows/ci.yml` | runs the gate on push and pull request, read-only token, no secrets | a push that edits the workflow, `[skip ci]` in a message, and no branch protection (a GitHub setting) |
| Stop hook (`scripts/hooks/stop-gate.mjs`) | keeps the agent working when it tries to finish on a red gate | blocks once per stop chain, then lets the turn end |

Run it yourself with `npm run gate`. Install the pre-commit hook once per clone with `npm run setup`; a fresh clone has no hook until you do, and CI is the backstop.
The factory root gate starts with the named `typecheck` step, which also gives immediate feedback after TypeScript edits. Next, the cumulative Level 7 check verifies types, runs the full factory test suite once, checks strict traceability and verifies the harness files. The final step runs the example consumer’s gate.
`HARNESS_GATE_ACTIVE` is set while steps run; a gate started inside a gate refuses, which stops the test suite from recursing into itself.

## Claude Code settings (`.claude/settings.json`)
- **Guards.** PreToolUse on Bash runs `guard-bash.mjs`: blocks `--no-verify`, `core.hooksPath` changes, and a tag created in the same command as a commit unless joined by `&&`. It fails closed. PostToolUse on Edit and Write runs `post-edit.mjs`: typechecks after a `.ts` edit and feeds errors back. Stop runs `stop-gate.mjs`.
- **Deny rules.** Reads of `.env*`, `~/.ssh`, `*.pem`; force push, `reset --hard`, `rm -rf`; edits to the harness files and to the files the gate runs through (`package.json`, `tsconfig.json`, `.npmrc`, `vitest.config.*`, `vite.config.*`, `scripts/check-level.mjs`, `scripts/check-traceability.mjs`), plus `bin/**`, `factory.config.json` and `node_modules/**`, and in the factory repo the example's harness files under `examples/invoice-service/` (its settings, hooks, workflow, gate steps, package files, configs and `node_modules/**`), so an agent at the root cannot turn the example step green. A human changes those files.
- **Allow list.** Only the commands this repo's workflow needs, no bare `Bash`.
- Hook commands start with `node "$CLAUDE_PROJECT_DIR"/scripts/hooks/` so they resolve from any working directory, and carry explicit timeouts (a hook killed by its timeout does not block).

## What this does not stop
- Deny rules and the guard match the command text the agent writes. `sh -c '...'`, command substitution anywhere (even inside double quotes), wrappers with options of their own (`nice -n 5`, `sudo -u x`), other flag spellings and writes through Bash redirects are not caught. They are not a sandbox; real isolation needs an OS sandbox.
- `npm test` is auto-approved and tests stay editable, so a test that shells out to `git` is not seen by the guard.
- A git segment using `$'...'`, `$"..."` or brace expansion is blocked as unparseable, and a mention of `GIT_CONFIG_COUNT` anywhere is blocked: both false positives fail safe.
- A separate `git tag` after a failed `git commit` is not caught; only the same-command chain is.
- The hook tests the working tree, not the index, so a partly staged commit is checked against files that may differ from what is committed.
- A hook killed by its timeout, or one that cannot start (no `node`, a missing script), does not block. The gate's total time can reach 4 x 600 s by default against a 900 s Stop hook timeout.
- Tests, `.gitignore` and the review scripts stay editable, so a test can be weakened; review is what catches that.
- Verified live: the CI workflow ran green on GitHub. The Stop hook blocked live sessions on a red gate. The Stop hook skips dispatched workers (`DISPATCH_WORKER=1`), since the dispatcher gates them itself. Not yet verified live: the Bash guard and the post-edit hook.

## Reading the log
Every gate run appends a line to `.harness/log.jsonl` (gitignored): `{ ts, ok, durationMs, steps: [{ name, ok, durationMs }] }`. Steps skipped after a failure are omitted; a config error logs `steps: []`.
Use it in the codify step: which step fails most, and how long the gate takes.
