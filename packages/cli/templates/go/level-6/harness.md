# Running the Go gate

Run `npm run gate` from the Go module root. The gate runs golangci-lint, go vet, go test, strict traceability and the level check. Every run records its result in .harness/log.jsonl.

Fresh init activates the pre-commit hook. After cloning, follow the tool setup in docs/index.md, then run `npm ci` and `npm run setup`. The same gate runs in CI, at commit and in the Stop hook. Grant the CI repository read access to the factory package.

The post-edit hook runs go vet in the package containing the edited Go file. Keep the pinned tools available to dispatcher worktrees through PATH.
