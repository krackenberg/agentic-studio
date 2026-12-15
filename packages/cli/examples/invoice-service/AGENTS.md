# AGENTS.md — invoice-service (example consumer of the agentic factory)

Table of contents for coding agents. Keep this file at or under 100 lines; depth lives in `docs/`.
Rules tagged [check] are enforced by `npm run check:level`, [test] by the test suite, [review] by a reviewer.

## What this is
Multi-tenant invoicing service (library only, no HTTP layer yet). Every invoice belongs to a tenant.
Tenants must never see each other's data, and a cross-tenant lookup must look exactly like "not found".
It is the first project that installs `@krackenberg/agentic-factory` (from `../..` with a `file:` dependency).
The harness scripts live in the package; this project owns its code, specs, docs and `factory.config.json`.

## Commands
- `npm ci` once; it links the factory from the repository root.
- `npm test` runs vitest. Unit tests sit next to source as `*.test.ts`; integration tests go in `tests/integration/`.
- `npm run typecheck` runs tsc in strict mode with no emit.
- `npm run check:level -- <n>` verifies this project meets level n of the factory's level specs.
- `npm run check:trace -- --strict` verifies every requirement in `specs/` is cited by a test.
- `npm run gate` runs every gate step (`gate.steps.json`); the pre-commit hook, CI and the Stop hook run it too.
- `npm run review:scope -- --base <ref>` then `npm run review:gate` stage and gate a review (see the `pr-review` skill).
- `npm run dispatch -- run <id>` hands a task in `tasks/` to an unattended worker; `npm run dispatch -- status` lists what needs a person (see `docs/background-agents.md`).

## Directory map
- `src/lib/` pure helpers (`Result`, `EmailService` interface, `tenantKey`). No side effects at import time.
- `src/services/` business logic plus the store interface. Services never touch a DB driver.
- `tests/integration/` multi-component tests using the in-memory store.
- `tests/` also holds tests of this project's `factory.config.json` rules.
- `docs/` deep context; consult the index below before starting a task.
- `specs/` per-feature requirements. `tasks/` work for the dispatcher. `templates/` task and spec templates.
- `.claude/agents/` reviewers and analysts (copies of the factory's, plus `review-tenant-isolation`). `.review/` is generated and gitignored.

## Rules
1. Every store read and write takes `tenantId`. There is no unscoped lookup. [test]
2. Services return `Result<T, AppError>` and never throw for expected failures. [review]
3. Money is integer cents, never floats. [test]
4. No `any`; use `unknown` and narrow it. [check]
5. No `console.log` in `src/`. [check]
6. No `SELECT *`, no raw SQL in services. [check]
7. Files stay at or under 250 lines. [check]
8. A test that proves a requirement carries `@req REQ-X-NNN` in its title. [check]
9. Review subagents are read-only and pin their own `model:`; a reviewer that did not run never counts as a pass. [check]
10. Never build a key by joining `tenantId` with another value; use `tenantKey()` from `src/lib/tenant-key.ts`. [check]
11. Run the required hooks and fix failures. Only the dispatcher may disable hooks for its isolated Git operations under REQ-BG-007 and REQ-BG-012. Before a credential-bearing push it enforces the publication hook contract in REQ-BG-007. [test]
12. Harness files (`.claude/settings.json`, `.claude/settings.local.json`, `.claude/worker-settings.json`, `.githooks/`, `gate.steps.json`, `.github/workflows/`, `package.json`, `tsconfig.json`, `.npmrc`, `vitest.config.*`, `vite.config.*`, `factory.config.json`, `dispatch.config.json`, `node_modules/`) are changed by a human; propose the change and stop. [check]
13. A worker started by the dispatcher never pushes, opens a PR or edits harness files; only the dispatcher publishes, as a draft, and only with `--publish` or `dispatch publish <id>`. A worker that cannot proceed writes `STATUS: needs-input` or `blocked` in `.agent/result.md` instead of guessing. [test]

## Agent behavior
- ASK before adding a dependency, changing the `Result`/`AppError` shape, or altering tenant-isolation semantics.
- PROCEED on feature work that follows existing patterns (see `docs/patterns.md`).
- After any change run `npm run typecheck && npm test` and report the result.
- Before opening a PR run the `pr-review` skill. Fixing its findings is a separate step from reviewing.
- If something still fails after two fix attempts, STOP and report what you tried instead of guessing.

## Where to look
| Task | Doc |
|---|---|
| Understand layers and data flow | docs/architecture.md |
| Add or change a service | docs/patterns.md |
| Write or fix tests | docs/testing.md |
| Start a new feature (spec first) | docs/requirements-workflow.md |
| Gates, hooks, CI and what they do not stop | docs/harness.md |
| See what past cycles taught us | docs/codify-log.md |
| Choose CLI vs script vs skill vs MCP | docs/tooling.md |
| Write a reviewer or read the findings format | docs/review-contract.md |
| Hand work to an unattended agent, read its result and status | docs/background-agents.md |
