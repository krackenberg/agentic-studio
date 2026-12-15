# AGENTS.md — agentic-factory

Table of contents for coding agents working on the factory itself. Keep this file at or under 100 lines; depth lives in `docs/`.
Rules tagged [check] are enforced by `npm run check:level`, [test] by the test suite, [review] by a reviewer.

## What this is
An installable agentic-engineering harness, published as `@krackenberg/agentic-factory`: context rules, specs with
`@req` traceability, read-only reviewer subagents, one gate shared by pre-commit, CI and the Stop hook, and a dispatcher
for unattended workers. A project installs the package and describes itself in `factory.config.json`.
`examples/invoice-service/` is the first consumer and the place where domain-specific rules live. The plan is `docs/factory-plan.md`.

## Commands
- `npm ci` here, and once in `examples/invoice-service/` (the gate's last step runs that project's gate).
- `npm test` runs the factory's own vitest suite (`tests/`). Black-box tests for each script live in `tests/scripts/`.
- `npm run typecheck` runs tsc in strict mode with no emit over the tests.
- `npm run check:level -- <n>` verifies this repo meets level n of `specs/levels/level-<n>.md`.
- `npm run check:trace -- --strict` verifies every requirement in `specs/` is cited by a test.
- `npm run gate` runs every gate step (`gate.steps.json`); the pre-commit hook, CI and the Stop hook run it too. `npm run setup` installs the hook once per clone.
- `npm run review:scope -- --base <ref>` then `npm run review:gate` stage and gate a review (see the `pr-review` skill).
- `npm run dispatch -- run <id>` hands a task in `tasks/` to an unattended worker; `npm run dispatch -- status` lists what needs a person (see `docs/background-agents.md`).
- A consumer runs the same scripts through `bin/factory.mjs`: `factory gate|check|trace|dispatch|review-scope|review-gate`.

## Directory map
- `bin/factory.mjs` the CLI a consumer calls; it maps a subcommand to a script in `scripts/`.
- `scripts/` the gate, level and traceability checks, review scope and gate, the dispatcher. `scripts/hooks/` Claude Code hooks.
- `scripts/lib/` dispatcher modules and `config.mjs` (the `factory.config.json` loader and presets).
- `tests/scripts/` black-box tests of every script, run in scratch directories and scratch git repos.
- `specs/` harness, background-agent and factory-config requirements; `specs/levels/` the level definitions.
- `.claude/agents/`, `.claude/skills/` and `templates/` the files a consumer copies; `docs/` deep context.
- `examples/invoice-service/` a consumer installed with `file:../..`; it has its own AGENTS.md, specs, tests and gate.

## Rules
1. The factory carries no knowledge of any one project; domain rules go in a consumer's `factory.config.json`. [test]
2. Scripts treat the current directory as the project and resolve their own helpers from `import.meta.url`. [test]
3. A config problem is an error that names the key, with exit 2; never run on a guess. [test]
4. No `any` in tests; use `unknown` and narrow it. [review]
5. Scripts use only Node built-ins and the first-party `@krackenberg/factory-core` (from `../core` in this monorepo, bundled into the published package); a consumer installs no runtime dependencies. Any other dependency still needs a human. [review]
6. Every change to a script comes with a black-box test in `tests/scripts/`. [review]
7. Test files stay at or under 500 lines. [review]
8. A test that proves a requirement carries `@req REQ-X-NNN` in its title. [check]
9. Review subagents are read-only and pin their own `model:`; a reviewer that did not run never counts as a pass. [check]
10. Agent prompts, templates and docs that a consumer copies stay generic: no project names, paths or rules. [test]
11. Run the required hooks and fix failures. Only the dispatcher may disable hooks for its isolated Git operations under REQ-BG-007 and REQ-BG-012. Before a credential-bearing push it enforces the publication hook contract in REQ-BG-007. [test]
12. Harness files (`.claude/settings.json`, `.githooks/`, `gate.steps.json`, `scripts/gate.mjs`, `scripts/hooks/`, `.github/workflows/`, `package.json`, `tsconfig.json`, `scripts/check-level.mjs`, `scripts/check-traceability.mjs`, `.npmrc`, `vitest.config.*`, `vite.config.*`, `scripts/dispatch.mjs`, `scripts/lib/`, `dispatch.config.json`, `.claude/worker-settings.json`, `scripts/review-gate.mjs`, `scripts/review-scope.mjs`, `bin/`, `factory.config.json`, `.claude/settings.local.json`) are changed by a human; propose the change and stop. [test]
13. A worker started by the dispatcher never pushes, opens a PR or edits harness files; only `scripts/dispatch.mjs` publishes, as a draft, and only with `--publish` or `dispatch publish <id>`. A worker that cannot proceed writes `STATUS: needs-input` or `blocked` in `.agent/result.md` instead of guessing. [test]

## Agent behavior
- ASK before adding a dependency, changing the config schema or a preset, or changing what the gate or a level requires.
- PROCEED on fixes and features that follow the existing script and test patterns.
- After any change run `npm run typecheck && npm test` and report the result; run single test files while iterating (the suite takes minutes).
- A change a consumer would see also needs `npm run gate` in `examples/invoice-service/`.
- Before opening a PR run the `pr-review` skill. For this repository use the pinned local provider in `tools/local-review/` (see `docs/testing.md`). Fixing its findings is a separate step from reviewing.
- If something still fails after two fix attempts, STOP and report what you tried instead of guessing.

## Where to look
| Task | Doc |
|---|---|
| The plan: split, init/upgrade, presets | docs/factory-plan.md |
| Start a new feature (spec first) | docs/requirements-workflow.md |
| Gates, hooks, CI and what they do not stop | docs/harness.md |
| See what each level changed and taught | docs/roadmap.md |
| See what past cycles taught us | docs/codify-log.md |
| Choose CLI vs script vs skill vs MCP; manage shared skills | docs/tooling.md |
| Write a reviewer or read the findings format | docs/review-contract.md |
| Hand work to an unattended agent, read its result and status | docs/background-agents.md |
