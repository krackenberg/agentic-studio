# Running the gate

Install Node 22 and the SDK selected by global.json. Run `npm ci` after cloning and `npm run setup` to activate the pre-commit hook. Run `npm run gate` to check formatting, build with warnings as errors, execute xUnit tests and verify traceability and the configured level. Results are written to .harness/log.jsonl.

CI installs the SDK from global.json and invokes the same gate. Give the workflow read access to the factory package. Editing a C# file runs a build of its enclosing project.
