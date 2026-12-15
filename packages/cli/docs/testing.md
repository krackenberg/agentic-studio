# Testing the factory

Run these checks from the factory checkout. The tests exercise the same CLI and scripts that an installed project calls.

1. Use Node 22 or later. Install the root and example dependencies with `npm ci` and `npm ci --prefix examples/invoice-service`.
2. Provision the pinned Python, Go, JVM and .NET tools used by the packed-preset suites. Keep the language tools on the test process’s path. Use the [preset quickstarts](../README.md#python-quickstart) and the [CI toolchain setup](../.github/workflows/ci.yml) for versions and cache settings.
3. Run the test file you are changing, for example `npm test -- tests/scripts/standing-orders-publish.test.ts`. Dispatcher tests create temporary repositories, worktrees and a bare remote, with fixture workers, reviewers and a recording GitHub CLI. Install and upgrade tests also need a loopback port for their npm registry.
4. Run `npm run typecheck`, `npm test`, and `npm run check:trace -- --strict`. Before a PR, run `npm run gate` for the full sequence, including Level 7 and the example consumer gate.

## What to assert

- Start at the public command and assert observable results. For dispatch, inspect the exit code, ledger outcome, changed refs, and whether the worker or GitHub CLI was invoked.
- For an authorization refusal, check that the action stopped before its first prohibited side effect. For a retryable failure, clear the fixture failure and check the *same* candidate succeeds on retry.
- Put the applicable `@req REQ-…` citation in the test title. Include an allowed case alongside refusals so a check that rejects everything cannot pass.
- Give each test its own fixture. For concurrency and timeout cases, synchronize on an observable event such as the transport starting.

## Review a committed factory PR on this Mac

1. Commit the changes and run the root gate.
2. From the clean repository root, run `node tools/local-review/run.mjs origin/main`. This prepares a fresh scope and runs security, test-quality and requirements reviewers when selected. The role prompts are shared with the consumer agents. The repository-local model assignments live in `tools/local-review/reviewers.json`.
3. Run `npm run -s review:gate`. Inspect the individual reports under `.review/results/` and the reviewed commit under `.review/local-run.json`. A missing report leaves review incomplete. A blocking finding requires changes and fresh review.

The provider checks the AFM 3 Core Advanced variant and the exact macOS build before inference. It requires Apple Intelligence and Swift command-line tools. The API exposes the model variant, while individual weight revisions are managed by macOS. Update the pins deliberately after a system upgrade. Review sessions can search the committed snapshot. Only the host writes reports. Each role reviews its diff in windows and retains findings across windows.

```mermaid
flowchart LR
    Head["Clean PR commit"] --> Gate["Root gate"]
    Gate --> Scope["Compute diff and reviewer scopes"]
    Scope --> Pin{"Model variant and macOS build match?"}
    Pin -->|Yes| Roles["Independent local security, test-quality and requirements reviews"]
    Pin -->|No| Missing["Missing report"]
    Roles --> Verdict["Review gate aggregates role verdicts"]
    Missing --> Verdict
```
