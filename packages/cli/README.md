# Agentic Factory

`@krackenberg/agentic-factory` installs a project harness with requirement tracing, code review, and a shared gate for local commits and CI.

**[Start with the user guide](docs/user-guide.md)** for installation, everyday workflows, configuration and troubleshooting. [See the team, agent and GitHub feedback loops](docs/factory-architecture.md).

## How to level up a project

Start at the level that addresses a problem your team sees today. Each level includes the checks from the levels below it. TypeScript, Python, Go, Java/Kotlin, and C# projects follow the same progression using their own build and test tools.

| Level | When it helps | What changes in daily work |
| --- | --- | --- |
| 3 · Project context | Each new agent needs the same briefing. | Put project rules and commands in `AGENTS.md`. The level check runs the build or typecheck, tests, and source rules for your preset. |
| 4 · Requirements | A green test suite leaves you wondering whether the requested behavior was covered. | Write a requirement, cite its ID in a test, and run strict tracing to find requirements without a matching citation. Record lessons for the next task. |
| 5 · Review | People repeat the same security and test-quality checks on every change. | Scope read-only reviewers to the changed files. The review gate flags missing reports and blocking findings. |
| 6 · Automated gates | A change passes locally but fails a check someone forgot to run. | Use one gate for pre-commit, CI, and the agent’s Stop hook. The post-edit hook gives feedback while the change is still small. |
| 7 · Background work | Well-specified tasks still need someone to supervise each step. | Give the dispatcher a task with allowed paths. It runs a worker in a separate Git worktree, checks the result, and can publish a draft PR when requested. |

For example, once a Level 3 project has a reliable test suite, promote it to Level 4 to connect those tests to written requirements. From the installed project, run:

```sh
npm exec -- factory init --level 4
npm exec -- factory check --level 4
```

Promotion reuses your installed preset. If a required change overlaps a local edit, inspect the conflict reported by `init`, reconcile the proposed `.factory-new` file when present, and rerun the command. Use `factory upgrade` to update the factory release at the current level.

## Registry access for all presets

Use Node 22 or later, npm and Git. Configure the package scope in your user npm settings and authenticate to GitHub Packages with an account that can read the private package. An existing working login is sufficient.

```sh
npm config set @krackenberg:registry https://npm.pkg.github.com --location=user
npm login --scope=@krackenberg --registry=https://npm.pkg.github.com --auth-type=legacy
npm view @krackenberg/agentic-factory@0.3.0 version
```

The version check should print `0.3.0`. If registry access fails, check package read permission and authorization for the organization's SSO.

## TypeScript quickstart

From an empty directory, initialize a Git repository and install the default preset at Level 3. Init installs the package, TypeScript toolchain and lockfile into the project.

```sh
git init
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init
npm exec -- factory check --level 3
```

The same release supports Python, Go, Java/Kotlin and C# as shown below. For an existing project or a later release, see [Installation and upgrades](docs/install-and-upgrade.md). Look up commands in the [CLI reference](docs/cli.md), choose project rules in [Project configuration](docs/configuration.md), or browse the [documentation index](docs/index.md).

## Python quickstart

Use CPython 3.12 and complete the registry setup above.

In an empty project directory, initialize Git and create the project’s virtual environment. Install the tool versions for this release before running the checks.

```sh
git init
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install mypy==2.4.1 pytest==9.2.0 ruff==0.17.6
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --preset python --level 7
npm run check:level -- --level 7
npm run gate
```

Level 7 includes the dispatcher and runs the gate on commit. To start with the Python checks alone, use `--level 3` and run `npm run check:level -- --level 3`.

The generated `requirements-dev.txt` records the Python pins for teammates and CI. Activate the project environment in each new shell before running the gate.

## Go quickstart

Use Node 22, npm, Git, Go 1.27.4 and golangci-lint 2.15.0. Install the official binaries and put `go` and `golangci-lint` on your PATH. Configure npm for GitHub Packages as shown above. From an empty directory, run the following commands.

```sh
git init
go version
golangci-lint version
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --preset go --level 7
npm run check:level -- --level 7
npm run gate
```

## JVM quickstart

Use Node 22, npm, Git and JDK 21. Set `JAVA_HOME` to that JDK and configure npm for GitHub Packages as shown above. The generated Gradle 8.14.3 wrapper downloads Gradle on first use. It builds Java and Kotlin with the Kotlin JVM plugin 2.1.20, Spotless 7.0.3 and JUnit Jupiter 5.11.4. Allow access to the Gradle distribution, plugin portal and Maven Central on the first build.

```sh
git init
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --preset jvm --level 7
./gradlew build
./gradlew test
npm run check:level -- --level 7
npm run gate
```

## .NET quickstart

Use Node 22, npm, Git and .NET SDK 10.0.404. Configure npm for GitHub Packages as shown above and allow NuGet access for the initial restore. The generated C# solution targets .NET 10 and pins the SDK in `global.json`. The gate checks formatting, builds with warnings as errors, and runs xUnit tests.

```sh
git init
npm exec --package=@krackenberg/agentic-factory@0.3.0 -- factory init --preset dotnet --level 7
dotnet --version
npm run check:level -- --level 7
npm run gate
```

## Running the factory gate locally

The root suite builds disposable consumers in all five presets. Install the toolchains above and activate the Python environment before running it. To reuse Gradle and NuGet downloads across the disposable projects, set their cache directories in the shell that runs the gate.

```sh
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$HOME/.gradle}"
export NUGET_PACKAGES="${NUGET_PACKAGES:-$HOME/.nuget/packages}"
npm ci
npm ci --prefix examples/invoice-service
npm run gate
```

The gate runs the TypeScript checks, the packed-consumer acceptance suites, strict requirement tracing, the Level 7 check and the example project's gate.
