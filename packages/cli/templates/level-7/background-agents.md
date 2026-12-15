# Running background tasks

Create a task in `tasks/<id>.md` from `templates/TASK.md`. Its ID must match the filename. Cite a requirement in the project's specs and list the paths the worker may change. Commit the task and its inputs before starting the dispatcher.

Run `npm run dispatch -- run <id>` to start a worker in a separate Git worktree. Run `npm run dispatch -- status` to read the outcome. A worker that needs a decision writes `STATUS: needs-input` and a question in `.agent/result.md`. A blocked worker writes `STATUS: blocked` and a reason.

## Runtime configuration

The worker and reviewer commands in `dispatch.config.json` select different models and use `.claude/worker-settings.json`. Supply the Claude CLI on PATH and the worker API key through the configured environment. Worktree setup runs `npm ci` with a scratch home. Ensure dependencies, including the private factory package, are available to that setup environment. Keep Git publishing credentials out of the worker environment.

## Review and publication

The dispatcher validates task paths, checks the worker's changes, runs the installed gate, and records the review result in `.harness/runs.jsonl`. The worker profile denies Git push, Git remote and config commands, GitHub CLI use, and edits to task and harness controls. The worker runs under the current OS account.

Inspect a ready result before using `npm run dispatch -- publish <id>`. Only the dispatcher publishes. Publication requires that command or an explicit `--publish` on the run, and creates a draft PR. Clean up a finished worktree with `npm run dispatch -- clean <id>`.
