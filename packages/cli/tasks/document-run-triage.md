---
id: document-run-triage
requirements: ["REQ-BG-003", "REQ-BG-007", "REQ-BG-009"]
allowedPaths: ["docs/run-triage.md", "docs/index.md"]
dependsOn: []
maxIterations: 2
timeoutMinutes: 15
---
# Help a maintainer triage a dispatcher run

Write a short operator guide in `docs/run-triage.md` and link it from `docs/index.md`. Start at `npm run dispatch -- status`. Show how a maintainer distinguishes a worker question, a failed gate or review, a locally ready task, and a failed publication. For each, identify the evidence to inspect and the next supported action. Verify the commands against the dispatcher and the three cited requirements in `specs/background-agents/REQUIREMENTS.md`.

Keep the example usable in a consumer project. Use illustrative task IDs and outcomes. The dispatcher runs the gate and independent review. Report the change in `.agent/result.md` using the documented result format.

## Rerun after independent review

Start from the two documentation files in corrected local commit `c99e5e6e06df2b1606eab49777970ddb3ce0c1bf`. Restore only those files into your worktree. Check the guidance against the current dispatcher, then report the candidate for the dispatcher's gate and independent review.

- Diagnose failures from recorded evidence. Run candidate code only in the dispatcher's isolated environment.
- Distinguish a failed gate step from a dispatcher gate timeout, which ends the run immediately.
- For a failed draft after a successful push, preserve the remote ref. Retry publication only with the exact verified candidate under continuing authority. New work needs a fresh task ID if the original remote branch is occupied.

The dispatcher runs the complete gate after the handoff. Leave publication to the maintainer.
