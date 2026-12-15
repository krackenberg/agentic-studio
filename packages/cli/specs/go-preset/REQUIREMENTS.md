# Go preset requirements

The Phase 3 roadmap adds Go to the existing init, promotion, adoption and upgrade contracts. The generated project uses a standard Go module and Node for factory commands. The implementation pins Go 1.27.4 and golangci-lint 2.15.0 in its initial release. Each criterion is observable through the packaged CLI or generated project commands.

## REQ-GO-001 Fresh installs at Levels 3–7 [stated]

For each supported level, initialize an empty Git repository with `factory init --preset go --level N`. The manifest records Go and the requested level. Running `factory check --level N` exits zero. The generated module builds, and `go vet ./...`, `go test ./...`, `golangci-lint run ./...` succeed. Levels 6 and 7 additionally provide a passing generated gate. The project contains Go bootstrap tests and introduces no TypeScript or Python project toolchain. Level 4 enables strict traceability, Level 5 installs read-only reviewers, and Levels 6 and 7 run the generated gate on the first commit. A deliberately failing Go test prevents that commit. Level 7 installs the dispatcher with its worker restrictions.

## REQ-GO-002 Go defaults and source checks [stated]

Discover root and nested Go packages. Report `fmt.Println` calls in non-main packages and empty interfaces (`any` and `interface{}`) in exported Go API declarations. Examples include public signatures and public struct fields. Permit printing in package main and use of empty interfaces in private declarations. Ignore comments, quoted examples, dependency directories and Git metadata. Retain the configured line limit and ordinary config overrides.

## REQ-GO-003 Go traceability [stated]

The default test pattern `**/*_test.go` discovers both root and nested Go test files. Override `testPatterns` to select a narrower set. A previously covered requirement fails strict trace when its sole test is excluded and passes again when the configured pattern includes that test. A requirement cited in a line comment directly above a Go `TestXxx` function in a discovered `_test.go` file counts toward strict traceability. Missing and unknown IDs fail strict trace. Citations in strings, helper functions, ordinary source files and detached comments do not satisfy a requirement.

## REQ-GO-004 Go post-edit hook [stated]

At Level 6 and above, editing a Go source or test file runs `go vet` in the containing package. A successful check is silent, and a failing check reports the Go diagnostic using the existing post-edit hook contract. Unrelated file edits leave the tool idle.

## REQ-GO-005 Repeat init, promotion and adoption [stated]

Repeat init at the same level leaves managed files and manifest unchanged. Promoting Level 3 to 5 keeps the Go preset, local edits and their original baselines, and provides candidates for changed managed content. Repeated adoption of an existing Go module preserves the project's module declaration and lint settings byte for byte and leaves project-owned paths without a factory baseline.

## REQ-GO-006 Plain upgrades [stated]

Upgrade a Go installation from a packaged release A to release B. Unmodified managed files receive B's contents and baselines. Edited files retain their contents and their A baselines alongside `.factory-new` candidates containing B's contents. The manifest still records the installed Go preset and level.

## REQ-GO-007 Publishable quickstart and pinned fixture [stated]

The distributed quickstart names the Go and golangci-lint versions, setup, init and gate commands. CI provisions the same pinned versions as the generated workflow and runs a smoke test over a small Go module with a passing real lint, vet and test run. Plant each source ban, a lint violation and a failing Go test independently. The generated Level 7 gate rejects each mutation.

## Open questions (blocking)

None.
