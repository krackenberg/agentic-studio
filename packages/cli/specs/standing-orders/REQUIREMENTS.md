# Standing orders — Phase 5.1 requirements

This specification defines standing orders in `factory.config.json`, dispatcher enforcement, and
black-box acceptance criteria before implementation. It follows
[Phase 5.1 of the factory plan](../../docs/factory-plan.md) and keeps the
existing [dispatcher](../background-agents/REQUIREMENTS.md) and
[configuration](../factory-config/REQUIREMENTS.md) contracts except where a
policy-enabled behavior is specified below. The project owner confirmed these requirements on December 4, 2026. The plan calls for
change classes by path and kind, the strictest level across affected classes, and question
classes that distinguish delegated decisions from mandatory human escalations.

## REQ-SO-001 Standing orders are opt-in project configuration   [confirmed]

A project can declare its own change classes and question classes in `policy` in the root
`factory.config.json`. A project with no policy in its authoritative configuration retains
the existing dispatcher and worker-result contracts. No language preset supplies policy.

**Acceptance.** In scratch projects with the config file missing and with a valid existing
config that omits `policy`, the same legacy task reaches `ready`, publishes a draft when asked,
and reports a plain `QUESTION:` as `needs-input`. Exercise an opted-in project through the
installed `factory dispatch` entry point with the worker and reviewer stubbed.

## REQ-SO-002 Policy has a strict schema and fails closed   [confirmed]

`policy` is an object with required `changeClasses` and optional `settleQuestions` (default `[]`).
`changeClasses` is an array of `{ name, paths, kinds, level }`. A class name is unique and
matches `^[a-z][a-z0-9-]*$`. `paths` and `kinds` are non-empty arrays without duplicates.
`level` is `A0`, `A1`, `A2` or `A3`. `kinds` draws from `add`, `modify` and `delete`.
`settleQuestions` contains distinct values from REQ-SO-008. An empty `changeClasses` array
is valid and gives every otherwise eligible change A0. Omit the member `policy` for legacy
behavior in a project that has yet to opt in.

A policy path is a case-sensitive, slash-separated Git-root-relative literal file path or
a literal directory followed by `/**` (all descendants at any depth, excluding the directory
path itself). Paths permit internal spaces and UTF-8. Empty segments, `.` and `..` segments,
leading or trailing slashes, drive prefixes, backslashes, ASCII control characters, and
`*`, `?`, `[`, `]`, `{`, `}`, or `!` outside the terminal `/**` are invalid. A literal is an
exact match.
Unknown fields, repeated policy keys in JSON (including two top-level `policy` keys), wrong
types and invalid values produce a configuration error with the offending key, exit 2, and no
worker, push or PR. Configuration readers that validate `factory.config.json` share this contract.

**Acceptance.** Load a valid policy including `docs/**`, `guides/Guide One.md`, `A3`, and an
empty `settleQuestions`. For invalid fixtures such as `null`, `{}`, misspelled or repeated
fields, duplicate names, `A4`, `rename`, `src/*.ts`, `src//file.ts`, `../file.ts`, and an
invalid question class, assert exit 2 and the indexed key where applicable. Exercise both
dispatch commands and an existing config-reading CLI. Check the worker marker, bare remote,
and `gh` log for the absence of side effects.

## REQ-SO-003 Policy comes from committed project authority   [confirmed]

For a run, the authoritative policy is the copy tracked at the fixed run base. The policy,
task definition, and protected-path inputs for each policy-enabled task come from that base.
In particular, config, task files, result files, or policy metadata supplied by a worker cannot
grant authority. A policy entry present in the index or working copy only, or a staged or
unstaged difference to a policy-enabled task's authoritative inputs, produces a config error
for config or protection inputs (exit 2) or a task refusal for the task file (non-zero).
A missing `policy` on a committed authority whose first-parent history has an earlier
valid policy is a config error. When config or history needed for this decision cannot be
read, dispatch cannot assume legacy mode. Phase 5.1 has no policy removal or reset mechanism.

**Acceptance.** Start with a committed A0 rule and stage or leave unstaged a more permissive
policy, a changed deny list, and a broader task file in separate tests. Each refusal precedes
worker startup. Add `policy` in an uncommitted file to a legacy project and verify it gets
an exit-2 diagnostic naming `policy`. Commit a policy, remove it in a subsequent commit,
and verify that removal fails instead of restoring legacy dispatch. A worker that commits
its own edit to `factory.config.json` fails the protected-path check in REQ-SO-005.

## REQ-SO-004 The lowest matching autonomy applies to the whole change   [confirmed]

Each changed path and operation is classified using every class whose path and kind match
it. The lowest matching level wins for that pair. The lowest level across all pairs wins for
the task, regardless of rule order or a more specific path. Unmatched pairs have level A0
in the opt-in policy. Task `allowedPaths` and protected-path rules remain separate
constraints that a matching standing order cannot widen.

**Acceptance.** With A2 for `docs/**` adds, A1 for changes to `src/helpers/**`, and A0 for
`docs/controlled/**` adds, a worker adding both an ordinary doc and a controlled doc finishes
at A0. Reverse rule order and expect the same result. Mix A2 docs and A1 helpers to get A1.
A worker modifying an existing test under an add-only rule, adding a file with no rule, or
adding `docs-other/a.md` under a `docs/**` rule gets A0. A class allowing `src/helpers/**`
does not let a worker change a file outside the task's `allowedPaths`.

## REQ-SO-005 Git change kinds are determined from observed trees   [confirmed]

A regular non-executable file newly present is `add`, one removed is `delete`, and a blob
change with the same mode is `modify`. A rename is an old-path deletion and a new-path
addition, including when Git detects no similarity. A copy with an unchanged source affects
only the destination. File types or modes outside the supported regular non-executable
changes, including `chmod`, executable additions or edits, symlinks, gitlinks, and conflict
entries, fail the task. If Git cannot enumerate or unambiguously decode the changed entries,
the task fails. The same paths are subject to `allowedPaths` and the existing protected-path
checks, including `factory.config.json`. Existing Git integrity checks still apply.

**Acceptance.** Move an A0 source to an A1 destination and move an A1 source to an A0
destination. Neither move is authorized, with Git rename detection both enabled and disabled.
Copy a source with unchanged contents into an allowed destination covered by an add rule and
verify only the destination is classified. Test chmod, a symlink deleted before the final
diff, a gitlink, and changes to a filename with spaces and a non-ASCII character. Assert the
offending path or classification error when refusing. Even a matching A3 class cannot
authorize changing `factory.config.json`.

## REQ-SO-006 A run cannot discard observed restrictions   [confirmed]

Policy applies at the checkpoints after setup, every worker attempt regardless of its exit
or result status, gate, dispatcher commit, and review preparation and execution. It covers
changes from the run base to each
observed committed tip, index and working tree, and the separate tip-to-index and
index-to-working-tree deltas, including unignored untracked files. It also covers each
parent-to-child delta in the task's commit history, including commits reverted by a later
commit or displaced by an observable branch or worktree `HEAD` update. Unchanged ignored
setup artifacts and the untracked `.agent/result.md` are outside the candidate. Setup still
must leave tracked files unchanged. An unignored untracked setup file is checked like a
worker file. A task branch rewind, a merge commit, or unavailable required Git evidence
fails closed. If a checkpoint cannot complete, the candidate cannot become `ready`. A later
step or retry cannot raise the accumulated ceiling or override a prior policy stop.

**Acceptance.** Stage an A0 edit and restore only the working file. Commit an A0 file then
revert that commit while leaving an A1 change. Commit and reset away a restricted edit within
one attempt using normal Git commands. In each case the final patch alone would authorize
more than the dispatcher permits. Test an unignored setup file and an A0 edit from a
failing gate or review step, and verify no retry can remove the restriction. Delete the
history needed to verify an otherwise A1 task and expect `failed`. A normal red
gate followed by a corrected A1 change still reaches `ready`. A mixed parallel run does
not transfer findings between the task branches.

**Observation boundary.** Dispatcher checkpoints and Git history can observe staged,
untracked, and committed content that survives to a checkpoint or remains in Git's recorded
history. They cannot observe a temporary file created and removed entirely inside a worker
process, edits to ignored paths, or arbitrary same-user replacement of repository evidence.

## REQ-SO-007 A0 stops at handoff and A1 permits only a draft PR   [confirmed]

The plan defines A0 as proposing work or asking for help, A1 as opening a draft PR, A2 as
merging to an integration branch after gate and review, and A3 as merging to `main`.
The Phase 5.1 execution cap is A1, preserving REQ-BG-007. A2 and A3 can be recorded
as policy ceilings, with the same available dispatcher actions as A1. Enabling A2 requires a
separate decision. A3 stays off until the Phase 5.6 evidence supports it.

At each checkpoint Git integrity, protected paths and `allowedPaths` violations take
precedence and yield `failed`. Otherwise an observed A0 yields `blocked` before processing
the worker result or step outcome. Preserve the path, operation, worktree and any commits
for human handoff, along with a valid worker question when available. An A0 cannot become
`ready`, satisfy a task dependency, enter a later stage, or be published. An A0 known before
`git commit` prevents the dispatcher from invoking it. If the commit hook itself introduces
A0, an already-created commit may remain local, and the post-commit check still blocks it.
An A0 proposal or question without a candidate diff uses the existing result/status workflow.
At A1 or above, the existing gate and review still determine `ready`. Explicit `--publish`
or `dispatch publish <id>` may push only `agent/<id>` and open a draft PR.

**Acceptance.** Run an A0 worker using `STATUS: done` with and without `--publish`. Assert
non-zero exit, `blocked` in `status`, no dispatcher commit, no `gh` call, and no new remote ref.
Its dependent is skipped. An A0 edit with a valid `needs-input` result is `blocked` and keeps
the question. An A0 edit plus a protected-path edit is `failed` for the protected path. A
proposal without edits appears in `status` using `needs-input`. A failing gate that edits an
A0 path does not start another attempt. A pre-commit hook that stages an A0 file and exits 0
can leave a local commit, but the task is `blocked` and neither reviewer nor publisher runs.
Exercise an A1 run with gate failure, reviewer failure, successful local run, and explicit
draft publication. Repeat successful publication for declared A2 and A3 classes and confirm
the target refs are unchanged and no merge is requested.

## REQ-SO-008 Question classes identify human escalations   [confirmed]

The settleable class names are `naming`, `existing-pattern`, and `test-layout`. These
qualify for the `eligible` routing label only when enabled in `policy.settleQuestions`. The
classes `spec-gap`, `public-api`, `delete-data`, and `new-dependency` always require human
escalation and are invalid in `settleQuestions`. `delete-data` refers to deleting application
or user data and is distinct from the Git `delete` operation. The worker must report
any question the spec leaves uncovered as `spec-gap` and include the substantive question.

In a policy-enabled task the worker may add one `QUESTION_CLASS:` line to a valid
`STATUS: needs-input` result. `dispatch status` shows the question, reported class and
provisional routing label `eligible` or `escalate`. An absent, unknown, repeated, or
multi-valued class gets `escalate` and a valid question still ends `needs-input`. Routing
uses the reported class only. Dispatcher actions never depend on that label. Phase 5.1
hands every question to a human without answering, restarting, or promoting the task.

**Acceptance.** With only `naming` enabled, submit a naming question plus fixtures for
unlisted `test-layout`, every mandatory class, absent and unknown labels, and repeated or
multi-valued labels. Only the single enabled naming label is marked `eligible`. Also submit
`QUESTION_CLASS: naming` with a question asking to add a dependency. It gets the same
provisional label and stops for a human, with the dependency question intact. A config
attempting to allow `public-api` to be settled fails validation. No fixture is retried or
published.

## REQ-SO-009 Both publish paths revalidate policy and the exact Git candidate   [confirmed]

For `run --publish` and `publish <id>`, the policy, task `allowedPaths` and protected-path
inputs from three commits apply together. Those commits are the original run base, `HEAD`
of the dispatcher's main checkout at publication, and the actual destination base commit
read from the configured remote. At least one policy across these authorities activates
verification. Each policy present can narrow the result and every required path constraint
applies. The original run must have opted in. A removed policy fails under REQ-SO-003.

The original run must verifiably bind the task, run base and intended remote repository and
base branch. The current destination comes from the committed dispatcher configuration
(`remote` defaults to `origin`, `baseBranch` defaults to the main checkout branch). A changed
destination, a detached checkout without a configured base, or an `agent/*` destination
is refused. The candidate is the actual local `refs/heads/agent/<id>` commit. The actual
current remote base must contain the independently verified run base. Check the candidate's
task history from that run base, the prospective PR diff from the actual merge base, and
the observed-change ceiling from the run. Missing or unreadable required Git or task inputs,
missing evidence, or a rewritten remote base that no longer contains the run base cause refusal.

Ledger fields alone cannot authenticate a run, its policy ceiling, or passing gate and
review results. Both publication paths require independently verifiable evidence bound
to the exact candidate, its task, run base and destination. Verified evidence for an
unchanged candidate can be reused. Later policy widening cannot lift the original or any
stricter already-applied ceiling for that candidate. A candidate blocked by policy needs a
new run. A candidate from a legacy run needs a new run after the project opts in.

Push the verified object ID only, into an absent remote `agent/<id>` ref, and never
overwrite a different remote tip. The same tip already on the remote requires no push.
Immediately before draft creation, observe the remote base and remote agent head again.
An observed change invalidates the earlier preflight. Revalidate or refuse before taking
the next action. After a successful push and failed `gh`, a later refusal creates no draft
and leaves the existing remote ref intact. Ref changes by another actor after the final
remote check are outside the dispatcher's observation boundary.

**Acceptance.** For both entry points, assert no push or `gh` call for an A0 path. For later
publish, prepare an A1 branch, commit and push a stricter policy on the target, then verify
refusal even if the latest ledger line claims A3. Test a forged `ready` line naming the actual
tip of a hand-made A0-change-then-revert branch, a forged later base that hides that change,
an alternate base name in the ledger, a missing history object, a moved local branch tip, and
forged gate/review passes for an A1 candidate whose gate or review fails when run. Verify
refusal without publication. Publish with a fixture that moves the actual remote agent head
or tightens the remote base policy after initial preflight and before draft creation. Confirm
no overwrite and no draft. Enable policy after a legacy `ready` run and require a new run.
With genuine evidence and unchanged A1 authority, later publish succeeds. Force `gh` to fail after a push. An unchanged
retry can open the draft without a second push, and a stricter target policy before retry
prevents any `gh` invocation or additional remote write.

## REQ-SO-010 Policy decisions are visible with the task outcome   [confirmed]
A policy pre-push hook refusal blocks the candidate and invalidates its receipt. Repair requires a fresh run and review before publication.

For an evaluated policy-enabled task, `dispatch status` and the run record expose its lowest
declared level and the applied execution ceiling. For a restriction, they identify the
triggering path and Git kind and the matched class or unmatched fallback, or name the evidence
or authority that could not be verified. A run-time A0 stop is `blocked`, Git or path integrity
violations are `failed`, and publication authorization refusals are `blocked`. Existing
retryable transport failures are `publish-failed`. Config errors, including an invalid policy found only on the remote base, report the offending key and exit 2. They preserve ready evidence for retry after correction. Restricted and
refused outcomes are non-zero and retain existing redaction and sanitization. Enhanced audit
output cannot authorize a future publish.

**Acceptance.** Check `status` and the last JSONL record for a mixed A2/A1 task, an unmatched
A0 `modify`, a protected path, and a policy tightening during later publication. Assert
outcomes, levels where evaluated, and decision details, and confirm an existing sensitive
value emitted in worker text is still redacted.

## Out of scope

- Foreman decisions, a precedent log, automatic task resumption, stop-the-line controls,
  shifts, sampling, and merge execution. Phase 5.1 does not ship preset change classes.
- Content classifiers for money, isolation, dependencies, public API, or data deletion.
  Projects own their path rules and trusted task scope. Git kinds cannot infer the intent
  of a change inside an otherwise permitted file. Where paths cannot separate sensitive
  changes from routine ones, give the affected path A0 and use the human handoff.
- Operating-system isolation and tamper-proofing against arbitrary repository or Git binary
  replacement by a same-user process. Policy checks build on the dispatcher trust boundary.

## Decisions confirmed

1. Policy is opt-in. Once enabled, unmatched changes receive A0, observed restrictions survive retries, and a project cannot silently restore legacy behavior by deleting its policy.
2. Phase 5.1 caps execution at A1. Declared A2 and A3 levels are recorded. Explicit publication opens a draft PR. Merge execution is deferred.
3. Every question goes to a human. Publication verifies the exact reviewed commit against the original and current authorities. Transport failures are retryable. Policy denials and candidates prepared before opt-in require a new run.

## Open questions (blocking)
None.
