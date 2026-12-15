# Running the gate

With the project virtual environment active, run `npm run gate`. The gate runs Ruff, strict mypy and pytest, then checks requirement traceability and the configured level. The installed factory reads the commands from `gate.steps.json`. Each invocation records its result and completed steps in `.harness/log.jsonl`.

Fresh initialization activates the executable pre-commit hook. After cloning, run `npm ci`, follow the [Python environment setup](index.md), and run `npm run setup` to activate the hook. A failed gate blocks the commit. The CI workflow runs the same gate on pushes and pull requests. Give the repository read access to the private factory package for CI installation.

The Claude settings run the Bash guard before shell commands, run strict mypy on the edited Python file, and run the gate at session stop. Keep changes to these settings, the gate and its hook configuration under human review.
