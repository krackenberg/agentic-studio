# Project instructions

<!-- factory:begin -->
Read [the project overview](docs/index.md) before changing code.

- Follow the [requirements workflow](docs/requirements-workflow.md) when starting a feature.
- Run `npm run typecheck`, `npm test` and `npm run check:trace -- --strict` to verify a change.
- Run `npm run check:level -- --level 7` to verify the project meets Level 7.
- Use `factory.config.json` for project-specific source checks.
- Record lessons from completed work in [the codify log](docs/codify-log.md).
- Use the `pr-review` skill before opening a pull request. See the [review contract](docs/review-contract.md) and [tooling guide](docs/tooling.md).
- Run the shared gate with `npm run gate`. See [the harness guide](docs/harness.md) for the commit, CI and session hooks.
- Follow the [dispatcher guide](docs/background-agents.md) for unattended tasks. Workers stay within the approved paths and leave harness edits to a human. Only the dispatcher may push or open a draft PR, with explicit publication requested.
<!-- factory:end -->
