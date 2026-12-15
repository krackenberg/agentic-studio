# Dispatcher architecture

Review these diagrams each turn. After a change to dispatcher behavior or an approved decision, update the affected flow, add a diagram if the existing views cannot show it clearly, and display the affected diagrams for review.

## How a task runs today

In the factory repository, a maintainer selects a GitHub issue, checks the cited requirements, and commits a task with a narrow file scope. The root CLI can then dispatch that task from the checked-out commit. The first prepared task is [document-run-triage](../tasks/document-run-triage.md). The root configuration runs a workspace-write Codex worker (gpt-6.2-sol) and a separate read-only reviewer (gpt-6.2-astra) with the operator’s existing login. Both use scratch homes. The reviewer checks operator docs against the requirements even for a docs-only change. Phase 5.5 covers automatic issue intake.

```mermaid
flowchart LR
    Issue["GitHub issue"] --> Spec["Maintainer checks approved requirements"]
    Spec --> Task["Commit scoped task file"]
    Task --> Dispatch["Dispatch locally from the root checkout"]
    Dispatch --> Worker["Codex worker in isolated worktree"]
    Worker --> Gate["Root gate"]
    Gate -->|Pass| Review["Read-only Codex review"]
    Review -->|Pass| Ready["Ready locally"]
    Ready -->|Explicit publish| PR["Draft PR"]
```

```mermaid
flowchart TD
    Run["Pin run base and validate project config"] --> Mode{"Standing orders enabled?"}
    Mode -->|Yes| Pin["Read verified commands, policy and scope from the run base"]
    Mode -->|No| Legacy["Check for local opt-in or prior policy removal"]
    Pin -->|Verified| Work["Worker edits isolated worktree"]
    Legacy -->|Verified| Work
    Pin -->|Refused| Stop["Stop before worker startup"]
    Legacy -->|Refused| Stop
    Work --> Check["Verify Git integrity, dirty main edits and path constraints"]
    Work -->|Interrupted| Recovery["Restore shared Git files and check ledger before releasing lock"]
    Recovery -->|Verified| Fail
    Recovery -->|Incomplete| Hold["Keep recovery marker and block run and publish"]
    Check -->|Violation| Fail["Fail task"]
    Check -->|With policy| Level{"Lowest observed autonomy level?"}
    Level -->|A0| Block["Block for human handoff"]
    Level -->|A1 to A3| Result["Process worker result"]
    Check -->|Legacy run| Result
    Result -->|Question| Human["Hand question to a person with policy routing label when applicable"]
    Result -->|Done| Setup{"Setup dependencies still match their recorded modes and contents?"}
    Setup -->|No| Fail
    Setup -->|Yes| Gate["Run gate"]
    Gate -->|Retryable failure| Snapshot["Record ignored files and link targets left by the gate"]
    Snapshot --> Work
    Check -->|Retry inputs changed| Fail
    Gate -->|Terminal failure| Fail
    Gate -->|Pass| Review["Commit remaining edits and run independent review"]
    Review -->|Fails| Fail
    Review -->|Pass| Ready["Ready locally"]
    Ready -->|Clean| Owned{"Git registration, branch and directory identities match ownership record?"}
    Owned -->|Yes| Remove["Remove with Git, then remove owned scratch homes and branch"]
    Owned -->|No| Keep["Preserve worktree and local data"]
    Ready -->|Explicit publication| PR["Dispatcher opens draft PR"]
```

## Where standing orders fit

Run-start authority (REQ-SO-003) and classification of ordinary observed changes (REQ-SO-004) are implemented on the standing-orders branch. The dispatcher records the lowest level seen for the task and displays its execution ceiling in `dispatch status`. At each policy checkpoint, Git change detection (REQ-SO-005) verifies regular-file modes across reachable task history, staged and unstaged changes, and untracked files. The dispatcher checks branch and worktree reflogs for displaced history (REQ-SO-006). Both publication paths revalidate the candidate against committed authority (REQ-SO-009). [Standing-orders requirements](../specs/standing-orders/REQUIREMENTS.md)

```mermaid
flowchart TD
    Select["Register a new generation for each selected task"] --> Validate["Check publishing TLS settings before workers and bind origin and proxy trust, TLS version and ciphers"]
    Validate --> Input["Committed policy and observed Git changes"]
    Input --> Guard{"Integrity and task scope pass?"}
    Guard -->|No| Fail["Fail task"]
    Guard -->|Yes| Match{"For each path and operation, any matching classes?"}
    Match -->|Yes| Pair["Take the lowest matching level"]
    Match -->|No| Default["Assign A0"]
    Pair --> Task["Keep the lowest level observed across the task"]
    Default --> Task
    Task -->|A0| Block["Record decision and block"]
    Task -->|A1 to A3| Continue["Record decision and continue; execution capped at A1"]
    Continue --> Ready["Passing gate and review on exact candidate"]
    Ready -->|Owned task cleanup| Revoke["Revoke both receipts before removing worktree or branch"]
    Ready -->|Explicit publish| Receipt{"Private receipt verifies reviewed tip, base and publication target?"}
    Receipt -->|Missing or stale| Denied
    Receipt -->|Verified| Proof["Check checkout and run-base policy; verify evidence before Git transport"]
    Proof --> Resolve{"Stock gh draft repository resolved, or custom adapter selected?"}
    Resolve -->|No| Stop
    Resolve -->|Yes| URL{"GH_REPO valid and transport URL safe?"}
    URL -->|No| Stop["Refuse before transport"]
    URL -->|Target fetch fails| Retry["Keep reviewed evidence for publish retry"]
    URL -->|Yes| Tools["Refuse unbound CA directories; apply verified settings and resolve effective helpers"]
    Tools --> Manifest{"PATH, script interpreters and Python libraries match enrollment?"}
    Manifest -->|Missing or changed| Fresh
    Manifest -->|Verified| Prepare["Verify publisher file arguments and require a bound script for resolved transport interpreters, including aliases"]
    Prepare --> Route{"Local mirror?"}
    Route -->|Yes| Local["Use credential-free Git transport"]
    Route -->|No| Network["Verify enrolled helpers and isolate stock SSH, including aliases"]
    Local --> Authority
    Network --> Authority["Apply run, checkout and remote base policy"]
    Authority -->|Base missing, lagging, or ancestry check unavailable| Retry
    Authority -->|Refusal| Denied["Block and require a new run"]
    Authority -->|Invalid configuration| Config["Report key, exit 2, preserve receipt"]
    Authority --> Base{"Installed path, tracked path and run-base blob match run evidence?"}
    Base -->|Old policy-free run without enrollment| Old{"Verified base and both trees free of pre-push files?"}
    Old -->|Yes| Verify
    Old -->|No| Fresh["Require a fresh run"]
    Base -->|Mismatch or non-executable committed hook on policy run| Denied
    Base -->|Required| Hook["Prepare checkout and run hook with its verified interpreter"]
    Base -->|No hook required| Verify
    Hook -->|Required check missing or rejected| Denied
    Hook -->|Check passed| Verify{"Same default branch and base, candidate still absent?"}
    Verify -->|Base missing or behind| Retry
    Verify -->|Conflicting ref| Denied
    Verify -->|Yes| Push["Push verified tip to the pinned endpoint without submodule recursion"]
    Push -->|Indirect target| Fork{"API confirms reviewed head and evaluated base?"}
    Push -->|Direct target| Recheck{"Remote base, candidate and default branch still safe?"}
    Fork -->|Yes| Recheck
    Recheck -->|Yes| PR
    PR --> Link{"Publisher URL matches known host, owner and repository?"}
    Link -->|Yes| Readback{"Created PR is open, draft, and matches both evaluated SHAs?"}
    Readback -->|No| Inspect["Revoke publication receipts, block, and report PR for inspection"]
    Readback -->|Yes| Record["Record published outcome and URL"]
    Link -->|No| Retry["Keep reviewed tip available for retry"]
    Fork -->|No| Retry
    Recheck -->|Base missing or behind| Retry
    Recheck -->|Conflicting ref| Denied
```

Delayed publication runs its authority checks under the dispatcher lock. An unreadable receipt or a changed authority file blocks publication and requires a new run. A transport failure while fetching the destination base retains the evidence for retry. Every push uses the reviewed commit ID and requires the destination branch to remain absent until the update. GitHub drafts name the repository from the effective push URL, including github.com when SSH uses ssh.github.com on port 443. For a policy-free run, an explicit GH_REPO selects the draft target. An explicit draft target requires an identifiable push repository. For a cross-repository draft, GitHub must resolve the fork owner’s qualified branch to the reviewed SHA in the target repository’s fork network. A failed check leaves the candidate available for retry. Authenticated fetches disable submodule recursion. Selection invalidates older receipts before task-file validation. The dispatcher uses the publisher command and arguments saved with the current generation. A migrated receipt can retain the run’s recorded base branch after a checkout switch when the receipt or committed run-base configuration identifies the branch and corroborates the publisher. Publication verifies the matching receipt before contacting the remote. The temporary Git remote inherits the configured remote’s proxy, proxy authentication method, and receive command. With a local push mirror and no GH_REPO, a policy-free run can infer the draft repository from the fetch URL and must verify the selected head through its API. Legacy HTTPS transport accepts a username with a credential helper. Passwords in URLs are refused. Stock gh refuses an unresolved draft target before pushing. API verification and draft creation share an isolated publisher context. Repository-owned publishers use the run base. External publishers with no repository arguments or project tools use an empty directory. Before workers start, the dispatcher binds each remote’s receivepack override, proxy settings, and Git helper configuration. Before workers start, bind SSH and askpass environment overrides (including absence), the effective HTTPS public-key pin, and the proxy and proxy authentication method selected for the original HTTPS push URL. Preserve remote-specific proxy overrides, including an explicitly empty proxy. A historical receipt with an unbound executable configured through `core.askPass` requires a fresh run before remote discovery. The dispatcher selects external Git and a sanitized PATH before repository discovery and uses them for publication authority, hook checks and transport. HTTPS setting and helper lookups keep the original username out of command arguments. Publication excludes registered worker worktrees, the configured worktree root and executable aliases into either from tool lookup. Each accepted external PATH directory gets a private snapshot of its entries. Mutable executables run from private copies so replacing a name or rewriting the original file cannot change the selected program. Before workers start, the dispatcher binds the contents of configured external transport helpers and their file arguments for each push destination. Bare helper filenames resolve against the run base. Publication verifies transport bindings before discovery and uses the same pinned files through push. Before workers start, the dispatcher also records the identity of the configured publisher executable and its external script files. Before remote discovery, delayed publication verifies the enrolled publisher PATH directories in order, their executable names and content digests, and the contents of each private Python standard library. Hook checkout, hook execution, authenticated Git, and draft publication use the verified pre-worker PATH. External executable scripts and project publisher and transport entry points bind their shebang interpreter chains. Delayed publication starts authority checks with system Git and an independent system PATH. Before any remote discovery, the dispatcher prepares the publisher, verifies its files, and retains that instance through draft creation. All runs capture their selected remote, effective push destination and base branch before worker startup. The dispatcher reloads the selection before completing the receipt. Select a local mirror before starting the worker. A retry requires the enrolled push URL and Git directory identity. To switch mirrors, configure the new destination and start a fresh run. Local transport addresses an open Git directory by filesystem identity. Git verifies a distinct remote default branch before pushing. The dispatcher identifies stock SSH by its verified executable, including aliases and matching copies. It disables SSH configuration files and refuses custom SSH options before remote discovery. GitHub tokens go to the draft publisher. SSH Git transport may receive the agent socket. An indirect draft target must confirm its base matches the evaluated commit. Node TLS verification must be enabled and publication ignores NODE_EXTRA_CA_CERTS. The dispatcher checks the remote candidate again immediately before every draft. A missing or lagging base at either final observation preserves the reviewed receipt. Required pre-push hooks also bind their interpreter. A required hook runs from an unchanged run-base checkout. The dispatcher launches its enrolled interpreter directly. Nested executable hook scripts use an immutable interpreter or a command selected by an immutable /usr/bin/env from the verified PATH. Project publishers and transport adapters verify the full executable inventory, including recursively pinned submodules, before remote discovery. Authenticated Git transport and the publisher clear SSL_CERT_FILE, SSL_CERT_DIR, REQUESTS_CA_BUNDLE and CURL_CA_BUNDLE. They also remove ambient RubyGems and Bundler settings, exported Bash functions, and Git trace destinations. Git trace redaction stays enabled. Use a script file for interpreter publishers. Keep module directories in the run base and pass external input files separately. Publication verifies Git’s HTTP helpers and selects them through a private Git exec directory. Python processes ignore external bytecode cache overrides. GitHub Enterprise tokens use the same credential boundary as GitHub tokens. Directories added only for a retry stay outside it. An explicit Python transport helper also binds its private standard library digest, even outside PATH. Removed or reordered enrolled directories, changed executable entries, changed Python modules, or a missing binding require a fresh run. Both GitHub API verification and draft creation use the verified snapshots. Keep publishers with relative imports in the project so the run-base checkout includes their dependencies. A delayed run with an unbound or changed external publisher requires a fresh run. For every draft attempt, the dispatcher rechecks the remote base and candidate after publisher preparation and any API comparison, immediately before draft creation. Changed helper contents, or proxy environment settings on a historical run without a proxy binding, require a fresh run. Local Git transport uses a temporary home and a credential-free environment. The draft publisher receives its credentials separately. Private Git enforces the operator’s bound protocol policy and applies matching credential.useHttpPath settings in order for the original URL. Git and the publisher start with dynamic-loader overrides removed. Python publishers start with user-site imports disabled. A run requested with --publish refuses GIT_SSL_NO_VERIFY before worker startup. Delayed publication also requires it to be unset. The dispatcher binds the effective proxy CA file selected for the original HTTP(S) destination, including the GIT_PROXY_SSL_CAINFO override, and installs its verified bytes separately from the origin CA. Record a published outcome only when the publisher returns a valid pull-request URL. A GitHub URL must identify the repository and pull number. When the target is known, every publisher, including a custom adapter, must return a URL matching its host, owner, and repository. Invalid output leaves the reviewed tip available for retry. A missing or lagging remote base preserves the receipt for retry once the branch contains the run base. A committed pre-push hook must be executable. A generation started with GIT_SSL_CAPATH, a publish environment with GIT_SSL_CAPATH, or an effective HTTP CA directory requires a fresh run using a CA bundle. Bind the CA bundle and redirect policy selected for the original push URL before workers start. Private Git uses verified copies of CA and pin files (up to 16 MiB each) and the bound redirect policy. Apply matching credential helper resets before resolving the remaining executable paths in order. Historical receipts without a helper binding require a fresh run when executable transport helpers are configured. The dispatcher uses the same verified external Git for checkout preparation, index inspection, recursive submodule preparation, and private transport. Explicit project helper paths resolve against the run base. A timeout while verifying the draft head is recorded as `gh api timed out`. A changed override or invalid GH_REPO stops publication before transport. Authenticated Git uses an external executable and a PATH that excludes project-owned helper targets. Publisher helper aliases into the project resolve in the isolated run base. Git hooks are disabled in both publisher contexts. Custom publishers retain their adapter’s destination handling.

Adding a file covered by both an A2 docs rule and an A0 controlled-docs rule blocks the task in either rule order. Modifying a file covered only by an add rule also blocks the task. A task with an A2 doc addition and an A1 helper change receives A1 and proceeds to the gate and review.

Setup ownership applies in both policy modes. The dispatcher reads NUL-delimited Git paths and records each setup file’s mode and digest, including ignored dependencies. It records the modes and entries of directories created during setup, including empty ones. When setup is configured, each worker attempt may create only one new ignored file, its report at `.agent/result.md`. It rechecks them after the worker, gate, commit and review. Links to regular files bind both the target and its contents. Linked dependency directories must resolve inside the worktree. The file must stay unchanged in the worktree and outside every task commit, even if a later commit would remove it from the final diff.

## Git change detection for opted-in runs (REQ-SO-005)

The dispatcher compares the run base with the observed tip, index and working tree, each reachable task commit with its parent, the tip with the index, and the index with the working tree. It also inspects unignored untracked files. A staged executable bit, a gitlink, or a symlink introduced and removed by successive commits fails the task before the matching policy class can authorize it.

```mermaid
flowchart TD
    Logs["Verify branch and worktree reflogs"] --> History
    History["Each reachable task commit against its parent"] --> Read["Read path and both Git modes"]
    Base["Run base to tip, index and working tree"] --> Read
    Staged["Tip to index"] --> Read
    Working["Index to working tree"] --> Read
    Read --> Verify{"Complete evidence and supported file modes?"}
    Base --> Deleted["For base paths reported deleted, inspect remaining files even if ignored"]
    Deleted --> Canonical["Directory: classify descendants. File: compare bytes and permitted CRLF checkout"]
    Canonical --> Verify
    Untracked["Unignored untracked paths and file types"] --> Verify
    Verify -->|No| Fail["Fail with offending path or evidence error"]
    Verify -->|Yes| Ops["Derive add, modify and delete by path"]
    Ops -->|Move| Move["Delete source and add destination"]
    Ops -->|Copy with unchanged source| Copy["Add destination only"]
    Ops -->|Ordinary change| One["Use observed path and kind"]
    Move --> Guard["Check protected paths, task scope and strictest policy level"]
    Copy --> Guard
    One --> Guard
```

A supported Git entry is absent on one side or has regular-file mode `100644`. The dispatcher disables rename similarity detection so the same path rules apply to moves with identical or rewritten contents. Unmerged entries, unsupported modes, unreadable evidence and undecodable pathnames fail the check. The observed history must be linear from the pinned run base.
