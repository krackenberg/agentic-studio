# agentic-studio

Spec in, merged change out. Coding agents do the work, every step is gated by
code, every decision is recorded, and autonomy is granted per kind of change
based on how that kind has performed.

| Path | What it does |
|---|---|
| [`packages/core`](packages/core) | `@krackenberg/factory-core`: the finding schema, policy layering and validation, the verdict engine and the reviewer catalog. The one place a pass/fail decision is made. |
| [`packages/cli`](packages/cli) | `@krackenberg/agentic-factory`. Runs in a repo: context rules, specs with `@req` traceability, one gate, Claude Code hooks, read-only reviewer subagents, and a background dispatcher that runs coding agents in isolated worktrees and opens draft PRs. |
| [`services/control-plane`](services/control-plane) | PR-3PO, a GitHub App. Waits for CI, reviews each PR with a parallel council of 15 AI reviewers, grades risk with deterministic code and a versioned policy, and approves only eligible low-risk changes. Keeps a hash-chained audit trail and tracks outcomes. |

To use it, read the [user guide](docs/USER_GUIDE.md).

```mermaid
flowchart TB
  subgraph repo["In your repository: the factory CLI"]
    direction LR
    T["Task<br/>you approve it"] --> A["Agent<br/>writes code"] --> G["Gate<br/>tests, checks"] --> R["Reviewers<br/>read-only"] --> D["Draft PR<br/>dispatcher"]
  end
  subgraph gh["On GitHub: the control plane"]
    direction LR
    C["Verdict<br/>risk, change class, budget,<br/>merge rules"] -->|comment| P["Person reviews<br/>everything else"]
    C -->|approve| AA["Auto-approve<br/>low risk, A2 or A3"]
    C -.->|merge| AM["Auto-merge<br/>A3 docs and tests<br/>shadow: recorded, not done"]
    P -->|a person merges| M["Merged"]
    AA -->|a person merges| M
    AM -.->|"planned: the system merges"| M
  end
  repo -->|"draft PR"| gh
  style repo fill:transparent,stroke:#b4b2a9
  style gh fill:transparent,stroke:#b4b2a9
  classDef people fill:#f1efe8,stroke:#5f5e5a,color:#2c2c2a
  classDef cli fill:#eeedfe,stroke:#534ab7,color:#26215c
  classDef cp fill:#e1f5ee,stroke:#0f6e56,color:#04342c
  classDef planned fill:transparent,stroke:#0f6e56,stroke-dasharray:5 4,color:#0f6e56
  class T,P,M people
  class A,G,R,D cli
  class C,AA cp
  class AM planned
```

Grey steps are people. Dashed is automatic merging for A3 changes, which runs
in shadow mode: the control plane records what it would have merged and
compares that with what people did, but it never merges, so a person still
merges every change. For what runs where and which parts share the core, see
the [component diagram](docs/USER_GUIDE.md#architecture).

## What is built

- A shared core (`packages/core`) used by both the CLI gate and the control
  plane, so both decide with the same code.
- JSON reviewer findings with stable fingerprints. A person rules on a claim
  once, and the gate stops raising it again.
- Agent identity and per-class autonomy: agent changes are approved only in
  change classes at A2 (docs and tests by default). Human-only paths are always
  A0.
- Enforced budgets: spend over a repository's daily or monthly ceiling stops
  auto-approval; reviews still run.
- Merge rules and shadow mode for A3. Nothing merges automatically yet.

## Layout

```
agentic-studio/
  docs/USER_GUIDE.md          how to use the CLI, the control plane and the core
  docs/architecture.svg       diagram (regenerate with node docs/architecture.mjs)
  packages/core/              shared core (npm: @krackenberg/factory-core, published from core-vX.Y.Z tags)
  packages/cli/               factory CLI (npm: @krackenberg/agentic-factory)
  services/control-plane/     PR-3PO GitHub App
  .github/workflows/          cli.yml (copy of packages/cli's ci.yml), core-and-control-plane.yml
```

## Develop

Requires Node.js 22.13 or newer.

```bash
npm run setup                 # links the workspaces (core, control plane) and installs CLI dev dependencies
npm test                      # core, control plane + policy check, then CLI tests
npm run test:core
npm run test:control-plane
npm run test:cli
```

Each project's own README, `AGENTS.md` and harness still apply inside its
directory. In particular, the factory's own harness (`.claude/`, `.githooks/`,
`gate.steps.json`) works when `packages/cli` is the project root.

## Releases

The CLI is published to GitHub Packages as `@krackenberg/agentic-factory` from a
`vX.Y.Z` tag that matches `packages/cli/package.json`, once the full CI gate
passes. The shared core is published as `@krackenberg/factory-core` from a
`core-vX.Y.Z` tag (`.github/workflows/publish-core.yml`). The CLI bundles the
core, so CLI users do not need it separately. The control plane is a service,
not a package.

GitHub Packages needs a token to install, even for public packages:

```bash
npm config set @krackenberg:registry https://npm.pkg.github.com --location=user
npm login --scope=@krackenberg --registry=https://npm.pkg.github.com --auth-type=legacy
```

`packages/cli/.github/workflows/ci.yml` is the factory's canonical CI
definition: the factory's own tests check it. GitHub only runs workflows from
the root, so `.github/workflows/cli.yml` is a runnable copy that only adds the
working directory and cache path. Change both together.

## License

[Apache License 2.0](LICENSE).
