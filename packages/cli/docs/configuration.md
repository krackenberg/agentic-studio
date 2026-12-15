# Project configuration

The factory reads `factory.config.json` from the directory where you invoke a project check. Paths in that file are relative to the project. The dispatcher operates from the Git worktree root. Init also writes `.factory/factory-config.schema.json` for editor validation. Configure the editor to associate that schema with the file. The loader rejects unknown top-level keys, including `$schema`.

## Project settings in 0.3.0

A missing file or an empty object selects TypeScript defaults. Init writes the preset explicitly. The following example adds a source check and opts an advisory reviewer into API changes. For Level 5, provide its read-only reviewer definition at `.claude/agents/review-api.md` with the model and findings contract required of project reviewers.

```json
{
  "preset": "typescript",
  "sourceDirs": ["src", "lib"],
  "maxFileLines": 300,
  "bannedPatterns": [
    { "pattern": "\\bdebugger\\b", "label": "debugger statement" }
  ],
  "reviewers": [
    {
      "name": "review-api",
      "reason": "Check compatibility of public API changes",
      "paths": ["src/api/**"],
      "advisory": true,
      "excludeTests": true
    }
  ]
}
```

| Key | Accepted value and behavior |
| --- | --- |
| `preset` | `typescript`, `python`, `go`, `jvm` or `dotnet`. In the init command, use `--preset ts` for TypeScript. |
| `sourceDirs` | Nonempty array of project-relative directories. Replaces the preset list. A Go project normally uses `["."]`. |
| `sourceExtensions` | Nonempty array of suffixes beginning with `.`, such as `[".java", ".kt"]`. Replaces the preset list. |
| `testPatterns` | Array of project-relative patterns. Replaces the preset list used to identify tests for checks and review scoping. TypeScript trace scans `src/` and `tests/` for `.test.ts` files. |
| `maxFileLines` | Positive integer. All five presets default to 250. The level check applies this to files with a configured source extension under the source directories. |
| `bannedPatterns` | Additional checks on source files outside the configured test patterns. Each entry has a JavaScript regular-expression string `pattern`, a nonempty diagnostic `label`, and optional `flags`. Use JSON string escaping for backslashes. Global and sticky flags are rejected. |
| `reviewers` | Additional reviewers. Each requires a unique lowercase name made of letters, digits or hyphens, a nonempty `reason` and nonempty `paths`. Optional booleans `advisory` and `excludeTests` both default to false. |
| `disableReviewers` | Array of core reviewer names to remove from the selected set. Core names are `review-security`, `review-test-quality`, `review-complexity` and `review-requirements`. |

For reviewer paths, `*` matches within one path segment and `**` spans segments. Four scope tokens are available: `@source` selects configured source files classified as non-tests, `@tests` selects test paths, `@specs` selects requirement files below `specs/`, and `@build` selects `package.json`, `package-lock.json`, `scripts/**` and `.github/**`. Add explicit paths to cover other build files, such as `build.gradle.kts`.

To inspect the example, run `npm exec -- factory review-scope --base HEAD` with an edited source file under `src/api/`. Inspect the selected reviewer and its files in `.review/scope.json`. Check the project's configured source rules with `npm exec -- factory check --level 3`.

## Standing orders in 0.3.0

Version 0.3.0 supports the optional `policy` shown below. The published `0.2.0` project-config loader rejects `policy` as an unknown key. Use the released fields above in projects running that version.

```json
{
  "policy": {
    "changeClasses": [
      { "name": "documentation", "paths": ["docs/**"], "kinds": ["add", "modify"], "level": "A1" },
      { "name": "controlled-docs", "paths": ["docs/controlled/**"], "kinds": ["add", "modify", "delete"], "level": "A0" }
    ],
    "settleQuestions": ["naming"]
  }
}
```

The branch validates the schema and pins run authority to the run-base commit. Commit policy, task and protected-path settings before an opted-in run. Dirty authority inputs and the removal of a previously committed policy can cause refusal before worker startup.

| Policy field | Contract |
| --- | --- |
| `changeClasses` | Required array. Each class has a unique `name` matching `^[a-z][a-z0-9-]*$`, nonempty distinct `paths`, nonempty distinct `kinds` and a `level`. An empty class list gives every eligible change the unmatched default of A0 under the approved enforcement design. |
| `paths` and `kinds` | Paths are case-sensitive Git-root-relative literals or a directory followed by `/**`. Operations are `add`, `modify` and `delete`. A path and its operation must both match. |
| `level` | A0 calls for human handoff. A1 permits explicitly requested draft publication after gate and review. A2 and A3 describe higher ceilings. Phase 5.1 caps execution at A1. |
| `settleQuestions` | Optional array, default `[]`. Allowed labels are `naming`, `existing-pattern` and `test-layout`. Phase 5.1 routes questions to a person. An eligible label grants no execution permission. |

Under REQ-SO-004, an ordinary addition to `docs/controlled/` matches both example rules and the stricter A0 wins. A change under a path with no matching path-and-operation pair also takes A0. REQ-SO-004 applies this rule to ordinary observed changes on the branch. Complete Git history coverage, question routing labels and publication-time policy revalidation are later Phase 5.1 work. Follow the [dispatcher architecture](dispatcher-architecture.md) for the current implementation boundary.

## Gate and dispatcher settings

At Level 6, `gate.steps.json` is a nonempty JSON array. Each step has a unique `name` and a `command` array containing the executable and its arguments. An optional positive `timeoutSeconds` defaults to 600. The runner executes the steps in file order. Steps can invoke the shared check command, so a project-config problem can also surface as a failed gate step. [Harness](harness.md)

At Level 7, place execution settings in `dispatch.config.json`. Edit the generated file for the worker and reviewer CLIs actually installed on the machine. [Background agents](background-agents.md)

| Dispatcher settings | Purpose |
| --- | --- |
| `worktreeRoot` | Required directory outside the repository for isolated task worktrees. |
| `worker.model`, `worker.command`, `review.model`, `review.command` | Required model labels and nonempty argument vectors. Worker and review labels must differ. Configure the commands themselves to use those models. |
| `workerEnv`, `worker.inheritHome` | The environment allowlist contains variable **names**. Git and publishing credential variables are excluded. The worker normally uses a scratch home. Enabling `inheritHome` gives it access to the user's home and CLI login. |
| `setup`, `gate.timeoutMinutes` | Optional setup command (an argument array or an object with `command` and `timeoutMinutes`), and a time limit for the task gate. A worker's own time limit is in its task definition. |
| `review.prepare`, `review.timeoutMinutes` | Optional review preparation command and review time limit. Review arguments can reference `{base}` and `{task}`. |
| `worker.identity`, `commit.author`, `commit.trailers`, `commit.timeoutMinutes` | Git identity for the worker, and identity, message trailers and timeout for the dispatcher's completion commit. |
| `remote`, `baseBranch`, `gh`, `publish.timeoutMinutes` | Destination remote (default `origin`), PR base (defaults to the current branch at run start), GitHub CLI command vector (default `["gh"]`) and publication timeout. |

The factory maintains version, level and managed-file baselines in `.factory/manifest.json`. Use the install and upgrade commands to change that state. [Installation and upgrades](install-and-upgrade.md)
