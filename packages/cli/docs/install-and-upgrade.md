# Installation and upgrades

This guide covers the five presets and Levels 3–7 in release `0.3.0`. Run the commands from your project's Git worktree. The [README](../README.md) covers GitHub Packages access, preset toolchains and a fresh-project quickstart for each language.

| What you want to change | Command |
| --- | --- |
| Bootstrap a fresh project | `npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init` |
| Fit the harness into an existing project | Add `--adopt` to the bootstrap command and select the preset and level |
| Add capabilities at the installed release | `npm exec -- factory init --level 5` |
| Apply a newer release at the installed level | `npm exec -- factory upgrade` |
| Publish an upgrade for review | `npm exec -- factory upgrade --pr` |

## Install or adopt

Fresh init defaults to TypeScript and Level 3. Choose another starting point with `--preset ts|python|go|jvm|dotnet` and `--level 3|4|5|6|7`. The installed TypeScript config spells its preset `typescript`. The factory records its release, preset, level and managed-file baselines in `.factory/manifest.json`. Keep the manifest in Git with the scaffold. At Levels 6 and 7, fresh init also activates the pre-commit gate.

For example, in an existing Python repository with its toolchain available, run:

```sh
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --adopt --preset python --level 3
```

Read the JSON report. Adoption installs missing files and merges factory entries into existing `AGENTS.md` and `.claude/settings.json`. Existing package files, tool settings, workflows and hooks stay project-owned. A skipped file can already satisfy a check. An incompatible setting, missing script or hook that does not run the gate can leave the level incomplete.

Resolve the reported conflicts in the project-owned files, repeat the adoption command, then run `npm exec -- factory check --level 3` for this example. Plain init on an existing scaffold-path collision reports the conflicting paths before writing. Review the resulting diff before committing.

## Promote a level

From a complete installation at Level 3, this moves directly to Level 5 and checks the result:

```sh
npm exec -- factory init --level 5
npm exec -- factory check --level 5
```

Promotion uses the installed release and preset. Repeating init at a completed level is a no-op. A lower requested level is an error. If a locally edited managed file needs a new version for promotion, inspect the reported conflict and any `.factory-new` candidate, resolve it, and repeat `init --level 5`.

## Upgrade the installed release

Run `npm exec -- factory upgrade`. The factory selects the highest newer stable version from the configured registry. An interrupted upgrade resumes its recorded target on retry, even if another release has appeared. A successful up-to-date run with no outstanding work returns an empty entries list.

| What the upgrade finds | What happens |
| --- | --- |
| An unchanged managed file | Install the new version and advance its baseline. |
| A locally edited or deleted managed file with a proposed update | Preserve the local state and baseline. Inspect the reported `<path>.factory-new` candidate. |
| A new release path occupied by a project file | Preserve the project file and report the collision. |
| A retired managed path | Remove the unchanged factory-owned content. Preserve local edits and project-owned content. |
| A changed project `package.json` or lockfile | Report a conflict when the pair must advance. Resolve the reported pair before retrying. |

To accept a candidate, compare it with the live file, save any local edits you want to reapply, then copy the candidate's exact contents into the live path and rerun plain `factory upgrade`. The new baseline is recorded when the live content matches the pending hash. Reapply any desired project changes after reconciliation. An edited candidate or a custom merge that differs from the offered content can leave the proposal pending.

## Review an upgrade in a draft PR

Start with a clean worktree, a configured `origin` with a default branch, and Git and GitHub CLI credentials that can push the upgrade branch and create a draft PR. Run `npm exec -- factory upgrade --pr`.

```mermaid
flowchart TD
    Start["Clean worktree: factory upgrade --pr"] --> Apply["Select release and apply on factory/upgrade-vTARGET"]
    Apply -->|Complete| Publish["Publish upgrade commit and open a draft PR"]
    Apply -->|Pending candidate| Local["Keep the branch and candidate local"]
    Local --> Resolve["Accept candidate and run plain factory upgrade"]
    Resolve -->|Incomplete| Local
    Resolve -->|Complete| Commit["Review diff and commit the resolution"]
    Commit --> Retry["Clean retry: factory upgrade --pr"]
    Retry --> Publish
```

When there is pending work, stay on the recorded upgrade branch. Once plain `upgrade` reports `ok`, inspect the diff, stage the intended upgrade files (including the manifest and lockfile), commit with the normal hooks, and retry `--pr` from the clean worktree. The retry publishes that exact commit. Repeating a successful retry reuses its branch and draft. The default branch stays at its original commit throughout the PR flow.

## Read the result

Both commands write a JSON report with `status`, `level` and `entries`. Each entry identifies a `path`, `action` and `reason`.

| Exit | Status | Next step |
| --- | --- | --- |
| 0 | `ok` | Review the diff or continue to the selected level check. |
| 1 | `incomplete` | Inspect pending candidates, collisions and failed level checks. Resolve the entries and rerun the appropriate command. |
| 1 | `error` | Read the reported operational failure, such as registry access or Git preflight, and retry after correcting it. |
| 2 | `error` | Correct the named argument, configuration or manifest problem before retrying. |
