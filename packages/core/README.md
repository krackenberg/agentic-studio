# @krackenberg/factory-core

The shared core of agentic-studio. Models produce findings; this package decides.

| Module | Exports | Used by |
|---|---|---|
| `finding.js` | `SEVERITIES`, `SEVERITY_ORDER`, `findingsJsonSchema`, `validateFinding`, `validateFindingsDocument`, `findingFingerprint` | Control plane model adapter. CLI review gate |
| `policy.js` | `layerPolicy`, `mergePolicy`, `validatePolicy`, `policyDigest`, `INHERITED_RULE_LISTS` | Control plane policy resolver |
| `autonomy.js` | `AUTONOMY_LEVELS`, `classifyChange`, `agentAuthorship` | Verdict engine |
| `rulings.js` | `RULING_DISPOSITIONS`, `groupByFingerprint`, `validateRulings`, `applyRulings` | CLI review gate |
| `verdict.js` | `determineVerdict` (risk, hard stops, and the `action`: comment, approve or merge), `isBlockingFinding` | Control plane orchestrator and simulator. CLI review gate |
| `catalog.js` | `reviewerCatalog`, `reviewerApplies`, `reviewerSystemPrompt` | Control plane council and model adapter |
| `glob.js` | `globToRegex`, `matchesGlob`, `anyPathMatches` | Policy paths, reviewer relevance |

## Rules for this package

- **Plain JavaScript (ES modules) with JSDoc, plus `src/index.d.ts` for types.** It runs unbuilt under Node 22+, from the CLI's `.mjs` scripts and from the control plane's TypeScript. Node will not strip types from `.ts` files inside `node_modules`, so a published `.ts` core would break installs.
- **No dependencies and no I/O.** The only built-in it uses is `node:crypto`, for digests. Reading policy files, calling models and talking to GitHub belong to the callers.
- **Behavior here is authority.** A change to the verdict engine, policy layering, the finding contract or a lens prompt changes what the system may approve. The default policy lists `packages/core/**` in the inherited `neverAutoApprovePaths`, so these changes always need a human.

## Develop

```bash
npm install            # at the repository root: links this package into the control plane
npm run test:core      # at the repository root
```

The CLI (`packages/cli`) is not a workspace. It depends on this package as `file:../core` and lists it in `bundleDependencies`, so the published CLI tarball carries a copy and consumers install nothing extra. The CLI review gate prints `findingFingerprint` on blocking lines; the control plane does not use it yet.
