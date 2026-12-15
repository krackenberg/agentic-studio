# Go project

Use Node.js 22 or later, Go 1.27.4 and golangci-lint 2.15.0. Install Go using its official distribution and the matching golangci-lint binary from its v2.15.0 release. Place both binaries on PATH for your terminal and dispatcher workers. Run `go version` and `golangci-lint version` to verify.

Run `npm ci` after cloning. Run `go vet ./...`, `golangci-lint run ./...` and `go test ./...` from the directory containing go.mod. Run `npm run check:level -- --level {{level}}` for the installed level. At Level 6 and above, `npm run setup` activates the pre-commit hook after cloning, and `npm run gate` runs every configured check.
