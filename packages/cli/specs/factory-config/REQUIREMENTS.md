# Factory configuration — Requirements

Request: "Start Phase 1" of `docs/factory-plan.md`: split the factory from the invoice demo so the harness can be installed into any repository.
Provenance: the user approved ideas 1, 2, 3 and 6, chose a separate repository, an npm package on GitHub Packages, and five language presets. `[stated]` items follow directly from the approved plan; field names and defaults are design details inside it.

Terms: the **project** is the repository the factory is installed into (its root is the current directory when a script runs). The **package** is this repository, installed under `node_modules/@krackenberg/agentic-factory` or run in place. **Installed mode** means the project has no `scripts/dispatch.mjs` of its own.

## REQ-CFG-001 One config file with safe defaults   [stated]
Scripts read `factory.config.json` from the project root. A missing file means the `typescript` preset with no additions. Keys: `preset` (`"typescript"`, `"python"`, `"go"`, `"jvm"` or `"dotnet"`), `sourceDirs` (non-empty array of relative directories), `sourceExtensions` (non-empty array starting with "."), `testPatterns` (array of path patterns), `maxFileLines` (positive integer), `bannedPatterns` (array of `{ pattern, flags?, label }`), `reviewers` (array, REQ-CFG-004), `disableReviewers` (array of core reviewer names). An unknown key, a wrong type, an unknown preset, a regular expression that does not compile or JSON that does not parse is a config error naming the key, and every script that reads the config fails with exit 2 instead of running with a guess.
Acceptance: tests for the defaults with no file; one test per kind of error, each asserting the error names the key; a valid file overriding every key is read back exactly.

## REQ-CFG-002 Source checks follow the config   [stated]
Level 3 checks walk `sourceDirs` for files ending in one of `sourceExtensions`. Banned patterns (the preset's plus `bannedPatterns`) apply to source files that do not match `testPatterns`, and each hit names the file and the label. The line limit `maxFileLines` applies to every source file, tests included.
Acceptance: in a scratch project, a custom pattern in `bannedPatterns` fails level 3 naming the file and label and passes once removed; a file under a configured `sourceDirs` entry other than `src` is checked; a test file containing a banned pattern passes; a file one line over `maxFileLines` fails and one at the limit passes.

## REQ-CFG-003 The preset bans what the old hard-coded check banned   [stated]
The `typescript` preset is `sourceDirs: ["src"]`, `sourceExtensions: [".ts"]`, `testPatterns: ["**/*.test.ts", "tests/**"]`, `maxFileLines: 250`, and bans `console.log`, `any` (`: any`, `as any`) and `SELECT *`. Domain rules such as tenant-key joins are not in any preset; a project adds them through `bannedPatterns`.
Acceptance: each preset ban fails level 3 in a scratch project with no config file.

## REQ-CFG-004 Reviewers are chosen by path, from the config   [stated]
`review-scope` picks reviewers from the core set (`review-security`, `review-test-quality`, `review-complexity` advisory, `review-requirements`) minus `disableReviewers`, plus each `reviewers` entry `{ name, reason, paths, advisory?, excludeTests? }`. A path pattern may be a glob or one of the tokens `@source` (source files that are not tests), `@tests`, `@build` (`package.json`, `package-lock.json`, `scripts/**`, `.github/**`) and `@specs` (`specs/**/REQUIREMENTS.md`). Level 5 checks that every selected reviewer exists under `.claude/agents/`, is read-only and pins its own model. A `reviewers` entry that reuses a core name is a config error.
Acceptance: a configured reviewer with `paths: ["src/services/**"]` is selected for a change under `src/services/` and not for one under `src/lib/`; a disabled core reviewer is never selected and level 5 does not require its file; a configured reviewer with no agent file fails level 5.

## REQ-CFG-005 Paths are relative to the project, not the git root   [stated]
`review-scope` lists changed files relative to the project directory, so a project in a subdirectory of its git repository gets the same reviewers as at the root, and changes outside the project are ignored.
Acceptance: in a scratch repo whose project lives in `app/`, a change to `app/src/services/a.ts` selects the service reviewer and a change outside `app/` selects none.

## REQ-CFG-006 Level checks work when the factory is installed   [stated]
`check-level` runs the traceability check and the task validation from the package, not from the project. In installed mode it does not require the factory's own scripts, tests or `scripts/` locks in the project; level 7 instead requires `.claude/settings.json` to deny edits to `factory.config.json`, `dispatch.config.json`, `.claude/worker-settings.json` and `node_modules/**`. When the project is the factory itself, level 7 also requires the deny rules for `scripts/dispatch.mjs` and `scripts/lib/**`.
Acceptance: a scratch project with no `scripts/` directory and the installed-mode deny rules passes the level 7 lock check; removing the `node_modules/**` deny fails it naming the rule; a project with `scripts/dispatch.mjs` but no `scripts/lib/**` deny fails it.

## REQ-CFG-007 The dispatcher runs the gate from its own copy   [stated]
The dispatcher runs `gate.mjs` from its own location (the package or the main checkout), never a `scripts/gate.mjs` found in the worktree, so a worker cannot change what the gate does by editing or adding that file.
Acceptance: a worker that writes a `scripts/gate.mjs` that always passes, while a gate step fails, does not end `ready`.

## REQ-CFG-008 The factory carries no demo knowledge   [stated]
Outside `examples/`, the history files (`docs/codify-log.md`, `docs/roadmap.md`, `docs/factory-plan.md`) and the files that define and test this rule (this spec and its test), no tracked file names the invoice demo or its tenant rules (`invoice`, `tenantKey`, `tenant-key`, `review-tenant-isolation`, `REQ-SEND-`, `REQ-ISO-`). The word "tenant" may appear as general guidance, and the example's path `examples/invoice-service` may be named so the gate and docs can point at it.
Acceptance: a test lists tracked files and fails naming any file and term that breaks the rule.

## REQ-CFG-009 The example is a real consumer   [stated]
`examples/invoice-service` installs the package with a `file:` dependency, has its own `factory.config.json` (adding the tenant-key bans and the `review-tenant-isolation` reviewer) and passes level 7 through the installed package. The factory's gate runs the example's gate as a step.
Acceptance: a test asserts the factory's `gate.steps.json` has a step running the example's gate and that the example depends on the package by `file:`; the tenant-key bans are tested inside the example.

## Out of scope
- Folding `dispatch.config.json` into `factory.config.json` (kept separate in Phase 1 to avoid churning the dispatcher tests).
- `factory init` and `upgrade` (Phase 2) and presets other than `typescript` (Phase 3).
- Running the dispatcher for a project in a subdirectory of its git repository; the dispatcher still uses the git root.

## Open questions (blocking)
None.
