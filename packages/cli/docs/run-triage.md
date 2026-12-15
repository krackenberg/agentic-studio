# Triage a dispatcher run

```sh
npm run dispatch -- status
```

Run this from the consumer project's checkout where the run started. If the project has no `dispatch` npm script, use `npx factory dispatch status` with the factory package installed. The same substitution works for `run`, `clean` and `publish` below.

`status` puts **Needs a person** first and shows the latest recorded outcome per task. The command exits 0 even when it lists failed tasks. For more detail, find the last line for that task in `.harness/runs.jsonl` in the same checkout. Use its `worktree` path to inspect the files left by the run. [`REQ-BG-009`](../specs/background-agents/REQUIREMENTS.md#req-bg-009-every-run-is-recorded-and-what-needs-a-person-comes-first---confirmed)

The task IDs and outcomes below are illustrative.

| What `status` shows | Evidence to inspect | Next action |
| --- | --- | --- |
| `clarify-export  needs-input` | Read the printed question and `QUESTION:` in the worktree's `.agent/result.md`. The worker stopped and the dispatcher kept its worktree. | Resolve the question and put the answer in `tasks/clarify-export.md` or the relevant requirement in the main checkout. Commit the updated inputs and start a fresh run as described below. |
| `fix-export-test  failed` with a failing gate step or `no progress` | Read the ledger's `reason` and `iterations`. Look up the named step in the worktree's `gate.steps.json` and check `.harness/log.jsonl` in that worktree for recorded step outcomes. | A failed step can trigger another worker attempt. Two consecutive failures with the same fingerprint, or exhaustion of the attempt limit, end the run. Correct the inputs and start a fresh dispatcher run. |
| `fix-export-test  failed` with `gate timeout` | Read the ledger's reason and check `gate.timeoutMinutes` in `dispatch.config.json`. The gate may have been killed before writing its log entry. | A dispatcher gate timeout ends the run immediately, even with attempts remaining. Use available records to investigate the delay or correct the limit before starting a fresh dispatcher run. |
| `check-export-format  failed` with a review error | Read the ledger's `reason` for the failing phase (`review.prepare` or `review`), error and any captured output tail. Inspect review findings in the worktree if the configured reviewer saved them. | Address the findings or fix the reviewer setup if review could not complete, then start a fresh run. |
| `document-export  ready` under **Other** | Read the ledger's `summary`, `base`, `tip`, `gate` and `review`. Inspect the diff from `base` to `tip` before deciding to publish. | Keep the result locally or run `npm run dispatch -- publish document-export` to open a draft PR. |
| `add-export-note  publish-failed` | Read the ledger's `reason` for the failing operation and any error output. Compare the local and remote `agent/add-export-note` refs to the recorded `tip`. Check that the remote `baseBranch` contains the recorded `base`. | Fix the reported issue, then retry `npm run dispatch -- publish add-export-note` only with the exact verified candidate and while publication is still authorized. |

If `gh pr create` failed after the push, preserve the remote task ref and the local candidate and review evidence. When both refs match the reviewed `tip`, the dispatcher skips the push and retries draft creation. If the local ref was lost, retry only after recovering the exact reviewed ref and confirming that the verification evidence and publication authority still hold. In projects with standing orders, the dispatcher rechecks the recorded destination and current committed authority. If authority is denied, follow the recorded `blocked` reason. Use a fresh task ID and obtain a new gate and review if the remote ref points to a different commit or if the work needs a new commit and the remote ref is already occupied.

After a worker reports `done`, the dispatcher checks the changes, runs the gate, then runs independent review on the gated commit. A missing or invalid worker result is recorded as `incomplete`. Publication accepts only a task whose latest outcome is `ready` or `publish-failed` and whose local branch still matches the reviewed tip. [`REQ-BG-003`](../specs/background-agents/REQUIREMENTS.md#req-bg-003-the-workers-result-is-a-contract-and-a-missing-result-is-never-success---confirmed), [`REQ-BG-007`](../specs/background-agents/REQUIREMENTS.md#req-bg-007-only-the-dispatcher-publishes-as-a-draft-and-never-to-the-default-branch---confirmed)

Use the dispatcher to run candidate code in its isolated worktree with a scratch home and scrubbed environment. To rerun an existing task ID, first save any worktree changes, commits or artifacts you want to keep. `clean` removes the local worktree, agent branch and any saved publication evidence. Remote refs persist after cleanup. From the main checkout, with the corrected inputs committed to the intended run base, run:

```sh
npm run dispatch -- clean clarify-export
npm run dispatch -- run clarify-export
```
