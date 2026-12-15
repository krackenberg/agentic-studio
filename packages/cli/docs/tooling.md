# Tooling policy: CLI, script, skill, or MCP

Pick the first option that fits.

1. **An existing CLI** (`git`, `npm`, `gh`). The agent runs one targeted command and only its output enters context.
2. **A script in `scripts/`** for any step that must be deterministic, such as scoping a review or gating results. Scripts get black-box tests in `tests/scripts/`.
3. **A skill** for a repeatable procedure that needs judgment.
4. **An MCP server** only when the agent needs authenticated or structured access to a service and no CLI covers it.

MCP is last because a server's tool schemas are loaded into context on every turn whether or not they are used. A CLI costs tokens only when it runs.

## MCP servers in this repo
`.mcp.json` lists project-scoped servers. Every server must appear in this table with the reason it exists; `npm run check:level -- 5` fails otherwise.

| Server | Why it exists | Access |
|---|---|---|
| `deepwiki` | Read docs and ask questions about public open-source repos we depend on. No CLI does this. | Read-only, public repos only, no authentication |

Rules for adding one:
- Never put a secret in `.mcp.json`. Reference an environment variable as `${VAR}`.
- Prefer read-only access. If a server can write, say so in the table.
- Change `.mcp.json` and this table in the same PR.
- Claude Code asks each person to approve project servers the first time they are used.

## CLI notes
- `gh` is optional. The `pr-review` skill works from a local diff and does not need it; use `gh` only to post results to a PR. It is not installed on every machine.
- Reviews use `git diff <base>`, so pass a real ref (`main`, a branch point, or a tag).

## Skills and subagents as shared code
- Skills live in `.claude/skills/<name>/SKILL.md`; subagents in `.claude/agents/<name>.md`.
- A skill's directory name equals its frontmatter `name`.
- The `description` says what the skill does and includes "Use when ...". That text decides when it triggers.
- Keep `SKILL.md` short. Put bulky reference material in sibling files the skill reads on demand.
- Change them through pull requests with review, like code. When several people keep their own copy of the same skill, consolidate into one shared copy.
- Deterministic steps belong in `scripts/` with tests. The skill calls them instead of re-describing them.
