# Agentic Factory user guide

## Overview

Agentic Factory is a command-line tool for teams that use coding agents in a Git project. Start with instructions and checks for your language, then add requirements tracing, independent reviews, commit gates and background workers as you need them. [See who does what and how the feedback loops work](factory-architecture.md).

## Getting Started

1. Install Node.js 22 or later, npm and Git. Choose a preset. TypeScript tooling is installed by the factory. Other presets need their language tools available **before** initialization.

   | Init preset | Tools for release 0.3.0 |
   | --- | --- |
   | `ts` | TypeScript and Vitest come with the scaffold. |
   | `python` | Activate a CPython 3.12 virtual environment with mypy 2.4.1, pytest 9.2.0 and Ruff 0.17.6. |
   | `go` | Put Go 1.27.4 and golangci-lint 2.15.0 on your path. |
   | `jvm` | Set `JAVA_HOME` to JDK 21. The generated Gradle wrapper downloads Gradle for Java and Kotlin. |
   | `dotnet` | Install .NET SDK 10.0.404 for C# and allow NuGet access on first restore. |

2. Configure npm for the private package. Use an account with package read access. If you are already logged in, start with the version check.

   ```sh
   npm config set @krackenberg:registry https://npm.pkg.github.com --location=user
   npm login --scope=@krackenberg --registry=https://npm.pkg.github.com --auth-type=legacy
   npm view @krackenberg/agentic-factory@0.3.0 version
   ```

3. For a fresh TypeScript project, run the following in an empty directory. Init installs the local CLI. The final command checks the project and prints a pass or failure for each Level 3 check.

   ```sh
   git init
   npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init
   npm exec -- factory check --level 3
   ```

4. Inspect the generated files and commit them, including the lockfile and `.factory/manifest.json`. Run subsequent commands from the project root. For a different language, add its `--preset` value to the init command. [Language quickstarts](../README.md#typescript-quickstart)

## Core Workflows

### Adopt an existing project or move up a level

1. In an existing Git project, use `--adopt` on the first install. For example, run `npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --adopt --preset python --level 3`. Adoption fills gaps and merges managed instructions and permissions into existing files.
2. Read the JSON report. For an `incomplete` result, inspect each entry's `path` and `reason`. Reconcile project-owned settings or hooks, repeat the adoption command, then check the selected level.
3. Promote when you need the next capability. For example, run `npm exec -- factory init --level 5` and then `npm exec -- factory check --level 5`. You can skip intermediate levels. Promotion keeps the installed preset and release.

| Level | What you can do from this level onward |
| --- | --- |
| 3 | Give agents shared instructions in `AGENTS.md`. Use `npm run typecheck` and `npm test` for fast feedback, then run the level check for source rules. |
| 4 | Write requirements and check which tests cite them. |
| 5 | Select independent reviewers for a change and check their findings. |
| 6 | Run one gate locally, on commit and in CI. Claude Code hooks also give edit feedback and run the gate on Stop. |
| 7 | Dispatch scoped tasks in separate Git worktrees and publish reviewed work as draft PRs. |

### Trace a requirement to a test · Level 4

1. Copy `templates/REQUIREMENTS.md` to `specs/<feature>/REQUIREMENTS.md`. Give each requirement its own ID, heading and provenance tag, for example `## REQ-APP-001 Reject empty names   [confirmed]`.
2. Have the `requirements-analyst` draft observable acceptance criteria and the `requirements-critic` check them. Resolve blocking questions before delegating the work.
3. Cite the ID in a test that proves the behavior. A TypeScript test title might be `@req REQ-APP-001 rejects an empty name`. Other presets have their own test naming and discovery conventions. [Language quickstarts](../README.md#python-quickstart)
4. Run `npm exec -- factory trace`. Resolve blocking questions and missing or unknown test citations. Run `npm exec -- factory trace --strict` when every assumption should be settled. [Requirements workflow](requirements-workflow.md)

### Review a change · Level 5

1. Run `npm exec -- factory review-scope --base main` with your intended base ref. Restaging replaces the previous `.review/` directory, so save any reports you need first.
2. Check the project guides named by the selected reviewer prompts. The TypeScript scaffold references `docs/testing.md` and `docs/patterns.md`. Supply your test conventions and design patterns there before the first review. Run the selected read-only reviewers using the supplied `pr-review` skill. Each selected reviewer must produce its own report in `.review/results/`.
3. Run `npm exec -- factory review-gate`. `APPROVE` or `NO_REVIEW_NEEDED` exits successfully. For `REQUEST_CHANGES`, address blocking findings. For `INCOMPLETE`, obtain the missing or corrected report. [Review contract](review-contract.md)

### Check a change before committing · Level 6

1. In a new clone of a generated Level 6 or 7 project, run `npm ci`, prepare the preset’s language tools, then run `npm run setup` to activate its Git hook. Fresh init at these levels activates the hook.
2. Run `npm exec -- factory gate`. It runs the commands listed in `gate.steps.json` in order and stops at the first failure.
3. In Claude Code, the Bash guard can block commands that bypass Git hooks. Read its reason and correct the command. After an edit, the post-edit hook gives language-specific feedback.
4. Fix the named step and run the gate again. Step outcomes and timings are recorded in `.harness/log.jsonl` when writable. [Gate and hooks](harness.md)

### Dispatch a task and review its outcome · Level 7

1. Configure the worker and a different reviewer in `dispatch.config.json`. Version 0.3.0 defaults to the Claude CLI and expects `ANTHROPIC_API_KEY` for the worker. Choose credentials approved for the project. To publish, configure a reachable GitHub remote, Git push access and an authenticated GitHub CLI.
2. Create `tasks/` if needed. Copy `templates/TASK.md` to `tasks/update-guide.md`, set its ID to `update-guide`, cite an approved requirement, and limit `allowedPaths` to the files the worker may change. Commit the baseline and task. Push the base branch before requesting a draft.
3. Run `npm exec -- factory dispatch run update-guide`, then `npm exec -- factory dispatch status`. The worker gets another attempt after a retryable gate failure, with the failure details. The default budget is three attempts. A repeated identical gate failure or a dispatcher gate timeout ends the run.
4. Read the outcome in `.harness/runs.jsonl`. For `needs-input`, answer the question and update the task before running again. A failed or incomplete independent review ends the run. Inspect the findings and prepare follow-up work. [Run triage](run-triage.md)
5. For `ready`, inspect the diff between the recorded base and tip. Run `npm exec -- factory dispatch publish update-guide` when you want a draft. GitHub Actions runs the project gate on the PR. A human checks the results and decides whether to merge. If checkout fails because of an organization IP allow list, use a runner with approved egress and rerun the GitHub check.

**Publication retries in 0.3.0.** The dispatcher binds the publisher, transport tools and destination before the worker starts and verifies the reviewed tip again before draft creation. Retain the enrolled tools and remote branch on a retry. A changed binding can require a fresh run.

> [!WARNING]
> `npm exec -- factory dispatch clean update-guide` removes the local task worktree and agent branch. Save work and reports first. Omitting the ID cleans all dispatcher worktrees it finds. Remote task branches survive cleanup.

### Upgrade the installed release

1. Run `npm exec -- factory upgrade` to apply a newer stable release at the current level. Unchanged managed files advance automatically. Local edits keep their baseline, and a proposed replacement can appear as `<path>.factory-new`.
2. Compare each candidate with the live file and save any edits you want to reapply. To accept the proposal, put its exact contents at the live path and repeat plain upgrade. An interrupted upgrade resumes its recorded release.
3. To deliver an upgrade as a draft PR, start from a clean worktree with a configured `origin` and run `npm exec -- factory upgrade --pr`. If it leaves pending work, stay on the upgrade branch, reconcile with plain `upgrade`, commit the resolution and retry `--pr` from the clean worktree. The retry publishes that resolution commit. [Installation and upgrade details](install-and-upgrade.md)

## Configuration & Options

| Where | Option | Default and effect |
| --- | --- | --- |
| `init` | `--preset`, `--level`, `--adopt` | Fresh install uses `ts` and Level 3. Adoption is opt-in. Installed projects retain their preset and level unless promoted. |
| `check`, `trace`, `review-scope` | `--level N`, `--strict`, `--base REF`, respectively | Check defaults to 3 and also accepts positional `N`. Strict tracing is off. Review scope defaults to `main`. |
| `upgrade` | `--pr` | Off. Plain upgrade works locally. |
| `factory.config.json` | `preset`, `sourceDirs`, `sourceExtensions`, `testPatterns` | A missing file selects `typescript`. Its defaults are `src`, `.ts`, and the patterns `**/*.test.ts` and `tests/**`. Explicit lists replace preset lists. |
| `factory.config.json` | `maxFileLines`, `bannedPatterns`, `reviewers`, `disableReviewers` | The TypeScript line limit is 250. Custom bans and reviewers extend the defaults. Core reviewers are enabled and selected by changed paths. |
| `gate.steps.json` | `timeoutSeconds` | 600 seconds per step unless the step sets its own limit. |
| `dispatch run` | Task IDs, `--all`, `--parallel N`, `--publish` | Name one or more tasks, or select all with `--all`. One worker by default, range 1–4. Publication is opt-in. |
| Task front matter | `dependsOn`, `maxIterations`, `timeoutMinutes` | No dependencies, up to 3 worker attempts, 30 minutes per attempt. |
| Generated `dispatch.config.json` | `worktreeRoot`, `remote`, `baseBranch`, `workerEnv` | Worktrees under `../agent-worktrees`, remote `origin`, current branch as the default base. The generated environment allowlist includes `ANTHROPIC_API_KEY`, `NODE_USE_SYSTEM_CA` and `NODE_EXTRA_CA_CERTS`. |

For all dispatcher settings, including per-stage time limits and the worker environment, see the [dispatcher settings reference](configuration.md).

**Standing orders in 0.3.0.** In this release, a committed `policy` in `factory.config.json` can limit tasks by path and change kind. The strictest matching level wins. Unmatched changes receive A0 and stop for a person. Higher levels currently permit at most an explicitly requested draft PR. Worker questions still go to a person. Published 0.2.0 rejects the `policy` key. [Configuration reference and preset defaults](configuration.md)

## Troubleshooting / FAQ

| What you see | What to do |
| --- | --- |
| npm returns 401 or 403 during install | Verify the registry scope, package read access and organization SSO authorization. Repeat the version check under Getting Started. |
| Init reports a collision or rejects a lower level | Use adoption to integrate existing files. To repeat an installed level, omit `--level` or specify that level. Promotion only moves upward. |
| A configuration error names a key and exits 2 | Correct its spelling, type or value in `factory.config.json`. Put editor schema associations in the editor settings. [Accepted keys](configuration.md) |
| Review scope reports that the base ref is missing | Choose an existing Git ref with `--base`, then restage and rerun the selected reviewers. |
| Dispatch reports an existing branch or worktree | Inspect and preserve the previous run first. Clean that task before reusing its ID. A dispatcher gate timeout ends the run immediately. A failed gate step can trigger another attempt. |
| Setup reports a TLS certificate-chain error on a corporate network | Configure the trusted CA for Node and pass its setting through `workerEnv`. Verify registry access with certificate checks enabled. [Dispatcher environment](background-agents.md) |
