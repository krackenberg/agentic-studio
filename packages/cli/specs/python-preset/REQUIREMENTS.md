# Python preset requirements

**Approved for acceptance tests.** The first Phase 3 consumer is a Python project that uses the installed Node CLI. A team can initialize it, run its checks, and see a specific failure when it introduces a defect. The stated requirements come from the [Phase 3 roadmap](../../docs/factory-plan.md). The team confirmed the tool environment, citation format and lifecycle scope on 2026-12-03.

**Acceptance environment.** Run the packed factory through its public CLI in disposable Git repositories copied from a minimal Python fixture. Use the real Python tools for gate and mutation cases. Capture exit status, CLI reports, changed files, and gate logs. Start each mutation from the same passing commit and restore it afterward. The existing TypeScript install and upgrade acceptance suite remains a regression suite. With Node 22, CPython 3.12, Ruff, mypy, and pytest on PATH, run the Python cases with `npm test -- python-preset`. The fixture registry uses a loopback port.

## REQ-PY-001 Initialize a Python consumer at the requested level   [stated]

With Node 22 and the documented Python prerequisites available, `factory init --preset python` selects Python. The cumulative levels and CLI reporting contract follow the [install requirements](../factory-install/REQUIREMENTS.md).

**Acceptance.** Try a fresh repository at each level from 3 through 7. Expect exit 0, JSON status `ok`, the requested level, and `python` in the config and manifest. Validate the generated config against the shipped consumer schema. Run the installed `factory check --level N` from each repository and expect exit 0. Omit the level and expect 3. At Level 4, a collected Python bootstrap test covers the generated requirement. At Level 7, the generated dispatcher and worker restrictions pass the installed-mode checks. A fresh install with no preset still selects TypeScript. An unknown preset exits 2, names `--preset`, and leaves the project untouched.

## REQ-PY-002 Run the Python toolchain through the consumer gate   [stated]

At Levels 6 and 7 the generated gate runs Ruff, strict mypy, and pytest alongside the factory checks. The first commit runs that gate through the generated hook. The generated CI workflow can run the same gate with Node and Python available.

**Acceptance.** Initialize a Level 7 fixture, run `factory gate`, and make its first commit with hooks enabled. Both succeed and the gate log records successful checks. In separate runs introduce an unused import, a function missing parameter annotations, and a failing pytest assertion. Each makes the gate exit nonzero and identify the failing tool or step. A commit attempted with the failing assertion leaves HEAD unchanged. Follow the generated CI setup in a clean environment and run the workflow's gate command successfully. The factory’s own CI matrix includes a Python case that provisions the pinned tools, installs the packed factory into the minimal Python fixture, and runs its Level 7 check and gate. Run the matrix case’s commands locally on a clean fixture and verify that the workflow invokes those same commands.

## REQ-PY-003 Detect the Python source bans   [stated]

Level 3 source checks flag a print call, an explicit Any annotation, and a bare except clause in Python production source. Existing project settings control source directories, extensions, test exclusions, and additional banned patterns.

**Acceptance.** Under `src/`, separately introduce `print(value)`, a parameter annotated with `typing.Any`, and `except:`. Each makes `factory check --level 3` and the Level 7 project's gate fail. The level diagnostic identifies the path and violated rule. Restore the clean source and both pass. An explicit typed exception handler passes. Keep the print call in the same Python file under the configured source directory. Select that file with `testPatterns` and verify Level 3 passes. Remove the matching pattern and verify the diagnostic returns for the same file. Override the source directory and verify the same check finds the violation there.

## REQ-PY-004 Trace requirements to Python tests   [confirmed]

The default test paths include both immediate and nested matches of `tests/**/test_*.py`. Strict traceability accepts a literal `@req REQ-…` in a collected test function's docstring. A collected pytest case ID can also carry the literal marker, for example `@req REQ-DEMO-002` in the case ID of a parametrized test. Discovery uses the existing public `testPatterns` setting.

**Acceptance.** Give two requirements separate citations, one in a top-level test file's function docstring and one in a nested parametrized test's collected case name. Verify pytest collects both and `factory trace --strict` exits 0. Remove each citation independently and expect a nonzero exit naming the missing ID. An unknown cited ID fails and names that ID. A marker solely in a helper module, module docstring, or unmatched file cannot satisfy the requirement. Override `testPatterns` to select a different directory. With the tests at their original paths, trace reports both requirements missing. Move the same tests into the selected directory and expect exit 0.

## REQ-PY-005 Give fast feedback after a Python edit   [stated]

The generated post-edit hook runs mypy on the edited Python file in project context and reports a type error back to the agent.

**Acceptance.** Invoke the installed hook with the same JSON payload as a real edit. A valid Python edit exits 0 even with a type error in an unrelated, unimported sibling file. A type-invalid edit exits 2 and its diagnostic names the edited file. Repair the file and retry successfully. A Markdown edit and malformed hook input exit 0. Retain the existing TypeScript hook cases.

## REQ-PY-006 Preserve Python project ownership across the install lifecycle   [confirmed]

Repeat init, promotion, adoption, and upgrade retain the selected Python preset and apply the existing ownership and candidate rules to Python scaffold files.

**Acceptance.** Repeat init without a preset on a complete Python install and expect Python in the manifest and an empty entries array. Edit a managed Python file whose template is identical at Levels 3 and 5. Promote from 3 to 5 without a preset, expect exit 0, and compare its bytes and baseline before and after. Verify the manifest now records Python and Level 5. In separate Level 3 Python and TypeScript installs, explicitly request the other supported preset, first at Level 3 and then at Level 5. Each invocation exits 2 naming `--preset` and preserves the project tree and manifest byte for byte. Adopt a fixture with existing, compatible project-owned Python tool settings twice. On each run expect `ok` and exit 0, a skipped entry identifying the project-owned path, and a passing check at the selected level. Compare the file bytes after each run with their original bytes and verify the manifest claims no baseline for that file. Upgrade between two fixture releases with changes to a pristine managed file and an edited one. Expect exit 1 and status `incomplete` while the candidate is pending. Compare the pristine file and its new baseline with release B, the edited file and baseline with their pre-upgrade values, and its `.factory-new` candidate with release B’s bytes. The manifest still selects Python.

## REQ-PY-007 Reproduce the Python tool environment   [confirmed]

The first supported interpreter is CPython 3.12. A fresh consumer documents how to create a project-local virtual environment and install pinned development tools. The caller provisions the environment, and local and CI checks run against the same declared versions.

**Acceptance.** On a clean machine with Node 22 and CPython 3.12, verify the published README lists both prerequisites for Python consumers. Start with no globally installed Ruff, mypy or pytest. Follow the published prerequisites and setup instructions from an empty Git repository. Check that the active interpreter is inside the project-local virtual environment and that each tool reports the exact version declared by the release. Independently provision a clean environment using the generated CI instructions, compare the three versions, and run the Level 7 gate in both environments. Remove mypy from the active environment and verify the check fails with a diagnostic naming mypy. Restore the documented tools and rerun successfully.

## Compatibility and scope

Python extends the preset choices in REQ-CFG-001 and REQ-INSTALL-001. The TypeScript inventory in REQ-INSTALL-002 remains the TypeScript contract. The remaining language presets and the live dispatch exercise have separate roadmap entries.

## Open questions (blocking)

None.
