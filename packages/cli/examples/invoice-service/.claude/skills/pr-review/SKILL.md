---
name: pr-review
description: Review a code change before merge by running the cheap deterministic checks, dispatching only the specialist reviewer subagents that apply, and gating on their findings. Use when asked to review a branch, PR or diff, or before opening a PR.
---

# PR review

You are the orchestrator. You stage inputs, dispatch reviewers, save their output, run the gate and report. You do not review the code yourself and you do not fix findings. This works on a local diff; `gh` is not required.

## Steps
1. **Scope.** Run `npm run -s review:scope -- --base <ref>` (default `main`; use the branch point or a tag). If it reports that no reviewers apply, say so and stop.
2. **Cheap checks first.** Run `npm run typecheck && npm test && npm run check:trace -- --strict`. If anything fails, report the failures and stop. Reviewing broken code wastes reviewer tokens.
3. **Dispatch.** If the project instructions select a local reviewer provider, run that provider on the scoped commit, then continue at step 5 after it saves the reviewers’ results. Otherwise follow the agent dispatch below. For each reviewer listed in `.review/scope.json`, launch the subagent of that name, all in parallel. Prompt each with only: "Review per your instructions. Your scope is the entry named <name> in .review/scope.json; the patch is .review/diff.patch." Do not paste the diff, offer opinions about the change, or mention that checks passed. Reviewers must form their own view.
4. **Save results.** Write each reviewer's final message verbatim to `.review/results/<name>.json`. Do not edit, merge or summarize it. If a reviewer returns nothing, leave its file out; the gate treats that as not run.
5. **Gate.** Run `npm run -s review:gate`. Exit 0 means approve, 1 request changes, 2 incomplete. On 2, re-run only the reviewers named in PROBLEM lines, once. If they are still bad, report them as incomplete.
6. **Report.** Give the DECISION, each blocking finding with its `path:line` and fix, and the number of non-blocking findings. Say "approved" only when the gate exited 0.

## Rules
- Review only. Fixing blocking findings is a separate step, done by the implementer.
- Prefer a fresh session, not the one that wrote the change. Reviewers always start with clean context either way.
- Reviewer subagents are read-only and pin their own `model:`. Do not override them with the implementer's model.
- Findings format (JSON, shared with the control plane): `docs/review-contract.md`. Tool policy and rationale: `docs/tooling.md`.
