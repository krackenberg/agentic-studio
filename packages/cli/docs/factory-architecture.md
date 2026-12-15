# How a team uses the software factory

A team installs a versioned package into its own Git repository. The language preset supplies the starting checks and workflow. The team supplies the project rules, tests and acceptance criteria. Engineers can use those checks in their usual development workflow, then enable background work when the project is ready.

```mermaid
flowchart TD
    Team["Person · Team engineer"]
    subgraph Factory["Software factory · team repository"]
        Worker["Worker agent"]
        Gate["Project gate"]
        Review["Independent reviewer"]
        Worker -->|Submit change| Gate
        Gate -->|Retryable failure and budget left| Worker
        Gate -->|Pass| Review
    end
    Team -->|Approve a scoped task| Worker
    Worker -->|Needs input| Team
    Review -->|Blocking findings| Team
    Review -->|Pass and explicit publication| GitHub["GitHub · draft PR and CI"]
    GitHub -->|Inspect checks and decide merge| Team
```

**Two feedback loops.** The dispatcher runs the worker again with the failed gate step and its output while attempts remain. An identical failure twice, an exhausted budget or a dispatcher gate timeout ends the run. Independent review follows a passing gate. A worker question or a blocking review returns the decision to a person, who can clarify the requirement or authorize follow-up work. A successful local run stays ready until publication is requested.

## What each team sets up

| Once per organization | Once per repository | For each task |
| --- | --- | --- |
| Grant package read access, approve model providers for the source code, and provide a runner that can reach GitHub. | Choose a preset and level, install or adopt, configure the project gate and review guides. For Level 7, configure worker and reviewer credentials and a Git remote. | Commit a requirement and scoped task, run the dispatcher, answer escalations, and inspect the reviewed draft and CI result. |

Level 3 adds project context and checks. Level 4 adds requirement tracing, Level 5 adds independent review, Level 6 runs the shared gate through hooks and CI, and Level 7 adds the dispatcher. A team can adopt one level and promote later. [Level progression](../README.md#how-to-level-up-a-project) · [Installation and adoption](install-and-upgrade.md)

Today an operator selects the task and requests publication. The proposed next step is for an approved GitHub runner to accept a manually selected task, followed by intake from a queue of approved issues. Both can reuse the same task contract and checks. [User guide](user-guide.md) · [Factory plan](factory-plan.md) · [Dispatcher internals](dispatcher-architecture.md)
