# Running the JVM gate

After cloning, follow the [JVM setup](index.md), then run `npm run setup` to activate the Git hook. Fresh initialization activates it automatically. Run `npm run gate` to compile Java and Kotlin, run Spotless and JUnit, and check traceability and the installed level. The gate records each result in .harness/log.jsonl. Pre-commit, CI and the session Stop hook use this gate.

The generated CI workflow installs the factory using a repository token with package read access. The post-edit hook invokes Gradle classes or testClasses so compiler diagnostics reflect the edited source set and project dependencies.
