# C# and .NET preset requirements

The [Phase 3 roadmap](../../docs/factory-plan.md) specifies C# on .NET. The preset follows the [install lifecycle](../factory-install/REQUIREMENTS.md), uses Node 22 for the factory and targets .NET 10. SDK 10.0.404 and xUnit are the implementation choices for this release. A managed solution contains a buildable source project and a test project. Gates and acceptance cases run actual SDK commands from the consumer directory.

## REQ-NET-001 Initialize a C# consumer at each level   [stated]

`factory init --preset dotnet` selects C# and defaults to Level 3. Explicit Levels 3–7 add the existing cumulative factory capabilities. Config, manifest and consumer schema recognize `dotnet`.

**Acceptance.** Run the packed CLI in a separate disposable Git project for each level. Require status `ok`, exit 0, matching level and preset, and a passing installed `factory check --level N`. Level 4 includes a traced bootstrap requirement. At Level 7 inspect the dispatcher models and worker permissions and invoke dispatcher status. An unsupported level fails with exit 2 before creating the scaffold.

## REQ-NET-002 Share a strict build, format check and tests across the gate   [stated]

At Levels 6 and 7 the generated gate uses `dotnet build -warnaserror`, `dotnet format --verify-no-changes`, and `dotnet test`, in addition to traceability and the level check. Both local and generated CI checks use the declared SDK and test dependencies.

**Acceptance.** Run the gate in a clean minimal consumer. Commit with hooks enabled and verify a new successful gate log entry. In independent clean states introduce a compiler warning, incorrect whitespace formatting, and a failing xUnit assertion. Each mutation yields nonzero with evidence identifying the failed check. A failed commit preserves HEAD. Repair each case and rerun successfully.

## REQ-NET-003 Apply C# source rules in production code   [stated]

The source checks flag use of `dynamic` as a type and calls to `Console.WriteLine` outside an entry point. Entry points include top-level statements and the body of a conventional static `Main` method. A helper method remains subject to the rule even in Program.cs. The default source directory is `src`, and the existing `sourceDirs` and `testPatterns` overrides govern source and test classification.

**Acceptance.** Use compilable C# mutations under a configured source root for a dynamic local and a console call in a helper method. Verify the Level 3 check identifies the rule and file and the Level 7 gate fails. Positive controls exercise console output in a static Main and top-level statements, and rule names appearing only in comments or string literals. Toggle a test pattern on the same source path to verify test exclusion. Restore clean source and verify a green check.

## REQ-NET-004 Trace C# test metadata in configured test files   [stated]

Strict tracing recognizes xUnit Fact and Theory methods in files matching `**/*Tests/**/*.cs`, or the project's configured test patterns. A `Trait("req", "REQ-…")` on a test or a literal `@req REQ-…` within its Fact or Theory DisplayName cites the requirement. The normal missing, unknown and assumed requirement checks apply.

**Acceptance.** Place separate citations in a test method's req trait and another test method's display name, with one file nested in a test project. Both resolve. Remove each valid citation independently and require the missing ID in the diagnostic. An undefined cited ID yields its identifier. Markers in unrelated traits, comments, helper methods and unselected files supply no coverage. Override testPatterns, move tests to the selected directory and repeat. Tracing does not execute test bodies.

## REQ-NET-005 Check the edited C# project   [stated]

After a C# edit, the installed post-edit hook invokes a warnings-as-errors build of the containing project in consumer context. A file with no enclosing C# project or an unrelated edit produces no build.

**Acceptance.** Invoke the generated hook with a real edit payload. Clean C# exits 0 even when an independent sibling project fails compilation. An invalid edit exits 2 with the edited file in the diagnostic. Fix it and expect success. Editing invalid C# outside any project exits 0. A Markdown edit also exits 0.

## REQ-NET-006 Preserve C# ownership through install, promotion and upgrade   [stated]

Repeat init, promotion, adoption and upgrade retain the recorded preset, factory baselines and project-owned content under the shared install contract.

**Acceptance.** Repeat Level 3 init without a preset, then promote to Level 5 after editing a common managed C# file. Check bytes, original baseline and promoted level. Adopt twice around an intervening edit of compatible, project-owned SDK settings. On each run expect successful validation, a skipped path and no factory baseline. Upgrade a fixture from release A to B with one changed pristine file and one edited managed file. Verify the pristine file and baseline advance, the original local bytes and baseline survive, and the candidate matches release B. Accept the candidate and retry to a clean no-op.

## REQ-NET-007 Reproduce the local and CI toolchain   [stated]

The published quickstart describes Node 22 and the supported .NET SDK, and generated project metadata pins the SDK and test packages. The factory CI exercises the packed .NET Level 7 fixture. Consumer CI provisions the matching tools and runs its generated gate.

**Acceptance.** Read the packed release documentation, initialize an empty Git project, and verify that `dotnet --version` agrees with the generated global.json. Restore and execute tests with the declared test SDK, xUnit and adapter versions. Verify factory CI invokes the executable fixture smoke suite; verify generated consumer CI uses the declared SDK and gate. Run the fixture commands locally.

## Open questions (blocking)

None.
