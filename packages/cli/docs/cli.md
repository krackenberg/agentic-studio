# Factory CLI reference

These eight commands ship in `@krackenberg/agentic-factory@0.3.0`. In an installed consumer, run `npm exec -- factory` followed by the command and its arguments. Before the first install, select the package explicitly as shown in [Installation and upgrades](install-and-upgrade.md). Levels below indicate when init supplies the corresponding project files.

| Command | What to give it | What to expect |
| --- | --- | --- |
| `init` | Git worktree, optional `--level N` (3–7), `--preset NAME`, `--adopt` | Creates or adopts a project, or promotes an installed project. Fresh defaults are TypeScript and Level 3. Emits a JSON report. |
| `upgrade` | Installed project and its manifest, optionally `--pr` | Applies the selected stable release at the installed level. PR mode publishes completed work as a draft and can resume a local resolution. Emits a JSON report. |
| `check` | `--level N` or positional `N` | Runs cumulative checks through the requested level and prints each result and a count. Specify the installed level explicitly. The command defaults to 3. |
| `trace` | Level 4 specs and tests, optionally `--strict` | Checks requirement headings, blocking questions and requirement IDs cited by tests. Strict mode also rejects any remaining `[assumed]` headings. |
| `review-scope` | Level 5 project, optionally `--base REF` (default `main`) | Replaces `.review/` with the staged scope, tracked diff and an empty results directory. Lists untracked files for reviewers to read. Save any results you need before restaging. |
| `review-gate` | Current `.review/scope.json` and each selected reviewer's `.review/results/<name>.json`. Optional `--rulings <file>` | Aggregates the results, merges repeated blocking claims by fingerprint and prints a decision. With `--rulings`, a claim a person dismissed is listed as `RULED` and does not block. Run the selected reviewers between scoping and gating. |
| `gate` | Level 6 `gate.steps.json` | Runs the configured command vectors in order and stops on the first failure. Writes step timings and outcomes to `.harness/log.jsonl` when the log is writable. |
| `dispatch` | Level 7 `dispatch.config.json`, a Git repository and a subcommand below | Runs tasks in worktrees, shows outcomes, publishes a draft or cleans up local task state. |

### Dispatcher subcommands

| Invocation | Effect |
| --- | --- |
| `factory dispatch run TASK` | Runs one task. Its definition is `tasks/TASK.md`. Specify several IDs, or use `--all`. |
| `factory dispatch run --all --parallel 2 --publish` | Runs tasks with up to two concurrent workers. After execution the dispatcher can publish ready tasks as draft PRs. The parallel range is 1–4. |
| `factory dispatch status` | Shows the latest recorded outcome for each task, with items needing a person first. |
| `factory dispatch publish TASK` | Publishes a ready task or retries a failed publication. Requires the local candidate branch, a compatible remote and GitHub CLI access. |
| `factory dispatch clean TASK` | Removes the selected task's local worktree, scratch homes and agent branch. Save work you want to keep first. With no ID, cleans all dispatcher worktrees it finds. |

### Exit codes

| Commands | Exit codes and meaning |
| --- | --- |
| `init`, `upgrade` | 0 success or no-op. 1 incomplete or operational failure. 2 invalid input. Read the report's `status`, `level` and per-path `entries`. |
| `check`, `trace` | 0 checks passed. 1 failed checks. 2 invalid project configuration. |
| `review-scope` | 0 scope staged, including an empty reviewer list. 2 invalid project configuration or missing base ref. |
| `review-gate` | 0 `APPROVE` or `NO_REVIEW_NEEDED`. 1 `REQUEST_CHANGES`. 2 `INCOMPLETE`, a bad argument or a rulings file that does not validate. |
| `gate` | 0 all steps passed. 1 step failure, unusable step configuration or recursive gate invocation. |
| `dispatch` | For a run, 0 means every requested task reached `ready` or `published`. 1 indicates unsuccessful work or publication, 2 indicates usage or preflight errors, and 130 indicates interruption. Inspect `dispatch status` for individual outcomes. |

For report examples and recovery, see [Installation and upgrades](install-and-upgrade.md), [Review contract](review-contract.md) and [Background agents](background-agents.md).
