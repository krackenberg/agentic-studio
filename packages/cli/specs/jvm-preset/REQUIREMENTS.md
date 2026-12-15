# JVM preset requirements

Reviewed for acceptance tests. The [Phase 3 roadmap](../../docs/factory-plan.md) defines the Java and Kotlin consumer. Acceptance exercises the packed factory through its public CLI in disposable Git repositories. The test environment uses Node 22 and JDK 21. This release chooses Gradle 8.14.3, Kotlin JVM plugin 2.1.20, Spotless 7.0.3 and JUnit Jupiter 5.11.4 as reproducible implementation pins. Fetch dependencies once and reuse the Gradle cache between runs.

## REQ-JVM-001 Initialize Java and Kotlin projects [stated]

Fresh `factory init --preset jvm --level N` supports cumulative Levels 3 through 7. For each level expect status ok, exit 0, JVM in the config and manifest, a schema-valid config and a passing installed level check. Omitting the level selects 3. At Level 4 the bootstrap JUnit test covers its generated requirement. At Level 7 inspect dispatcher configuration and worker restrictions using the installed level check.

## REQ-JVM-002 Run the real Gradle gate [stated]

At Levels 6 and 7 the first commit runs the generated gate. The gate runs `./gradlew build` including Spotless checks and `./gradlew test` for JUnit. Verify successful gate logs and JUnit results for Java and Kotlin in the mixed-language fixture. Independently introduce invalid Java, invalid Kotlin, a formatting violation and a failing assertion. Expect a nonzero gate with the offending Gradle task identified. Attempt a commit with the failing assertion and verify HEAD stays unchanged. Restore the fixture and rerun successfully.

## REQ-JVM-003 Detect production source violations [stated]

Default production roots cover src/main/java and src/main/kotlin. Exercise System.out.println and printStackTrace calls. Reject raw Object in Java public fields and method signatures, including implicit public interface members. In Kotlin, reject explicit Object, java.lang.Object, Any and nullable Any? in public function parameters and return types, and in the declared or explicit getter type of public properties, including primary-constructor val/var properties. Kotlin's default visibility is public. Private members, local declarations and ordinary constructor parameters that do not declare properties are outside this API rule.

**Acceptance.** Plant each source ban in a passing mixed-language consumer. The Level 3 diagnostic identifies the rule and file and the generated gate fails. Exercise public fields, method parameters/returns, properties, explicitly typed getters and constructor properties. Replace them with typed public declarations and verify the check passes. Verify private and local Object/Any declarations pass. Confirm test exclusions and an explicitly configured source root control the scan.

## REQ-JVM-004 Trace JUnit requirements [stated]

Default test paths select src/test/**/*Test.java and src/test/**/*Test.kt at any nesting depth. A JUnit Jupiter test may cite a requirement in a literal @DisplayName or a comment immediately above the test declaration or its annotations. Create separate Java and Kotlin tests using the two conventions. Strict trace succeeds. Remove each citation and verify the missing ID is named. An unknown cited ID fails. A helper method, unmatched filename or unrelated comment cannot cover the requirement. Override testPatterns and move the tests to the selected location to restore coverage.

## REQ-JVM-005 Check edits in Gradle project context [stated]

For Java and Kotlin production edits the installed post-edit hook compiles the project production classes with the wrapper. For test source edits it compiles test classes. Pass actual hook JSON for a valid edit, introduce a compilation error in the edited file, and verify exit 2 and a diagnostic naming the source. Repair the file and verify exit 0. An unrelated Markdown edit or malformed input exits 0.

## REQ-JVM-006 Preserve project ownership across the lifecycle [stated]

Repeat init without a preset on a complete JVM install and verify an empty change report. Promote an edited Level 3 install to Level 5 without a preset and compare the edited managed file and its baseline byte for byte. Explicitly requesting a different preset must fail with exit 2 and preserve the install. Adopt an existing compatible Gradle project twice and verify its project-owned build settings survive with no baseline. For an A-to-B upgrade with changes to both a pristine and an edited managed path, compare the advanced pristine bytes and baseline with release B, the local bytes and baseline with their pre-upgrade values, and the pending .factory-new bytes with release B. Expect exit 1 and status incomplete with the JVM preset retained.

## REQ-JVM-007 Reproduce the published quickstart and CI [stated]

From an empty Git repository follow the packed README with Node 22 and JDK 21. The generated executable wrapper and build files select exact Gradle, Kotlin JVM plugin, Spotless and JUnit versions. Run the same wrapper and Level 7 gate used in the generated CI job. Inspect the factory workflow and exercise its published-package installation, Level 7 check and gate on a minimal mixed Java/Kotlin fixture. Verify the Gradle and JDK versions and declared plugin and test versions in the smoke run.

The JVM preset uses Gradle's Kotlin DSL and a single mixed-language project.

## Open questions (blocking)

None.
