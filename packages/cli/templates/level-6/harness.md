# Running the gate

Run `npm run gate` to typecheck the project, run its tests, check strict requirement traceability and verify its configured level. The installed factory reads the commands from `gate.steps.json`. Each invocation records its result and completed steps in `.harness/log.jsonl`.

Fresh initialization activates the executable pre-commit hook. After cloning, run `npm ci` and `npm run setup` to activate it in the new checkout. A failed gate blocks the commit. The CI workflow runs the same gate on pushes and pull requests. Give the repository read access to the private factory package for CI installation.

The Claude settings run the Bash guard before shell commands, typecheck TypeScript edits, and run the gate at session stop. Keep changes to these settings, the gate and its hook configuration under human review.
