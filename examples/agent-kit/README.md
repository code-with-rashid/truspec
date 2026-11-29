# TruSpec agent kit

Everything a coding agent needs to work in a repo that keeps its API behavior under a
human-ratified contract. Plain files; copy what you want.

| File | Put it at | What it does |
|---|---|---|
| `AGENTS.snippet.md` | append to `AGENTS.md` / `CLAUDE.md` | The seven rules, for any agent that reads those files. |
| `.claude/skills/truspec-behavior/SKILL.md` | `.claude/skills/truspec-behavior/SKILL.md` | The same rules as a Claude Code skill. |
| `.claude/settings.snippet.json` | **merge into** `.claude/settings.json` | A Stop hook that runs `truspec verify --hook`. |
| `mcp.config.example.json` | your MCP client's config | The MCP server with an execution policy. |
| `CODEOWNERS.example` | `.github/CODEOWNERS` | Who may ratify a behavior change. |

## Install

```bash
# from the root of your repo
cp -r path/to/truspec/examples/agent-kit/.claude/skills .claude/
cat path/to/truspec/examples/agent-kit/AGENTS.snippet.md >> AGENTS.md
cp path/to/truspec/examples/agent-kit/CODEOWNERS.example .github/CODEOWNERS   # then edit the owners
```

Then **merge** `.claude/settings.snippet.json` into your own `.claude/settings.json`: it contains
only the `hooks` key, so copying it over an existing file would replace your other settings. Add
the `mcpServers` entry from `mcp.config.example.json` to your MCP client's configuration, and edit
`TRUSPEC_ALLOW_HOSTS` to the hosts your collection really talks to.

## What each piece does and does not do

- **The hook** feeds a behavior change back to the agent at the end of its turn (exit code 2 plus a
  message on stderr). It stays silent when behavior is unchanged and when TruSpec cannot tell. It
  is fast feedback, not a gate: a local hook can be skipped.
- **The MCP policy** (`TRUSPEC_ALLOW_HOSTS`, `TRUSPEC_AUDIT_LOG`, ...) limits and logs what the
  server will send. It is only as strong as the sandbox around the agent: an agent that can run
  `curl` or read `.env` is not constrained by it.
- **CODEOWNERS plus branch protection** is the binding control. Pair it with the CI step described
  in [Using TruSpec with coding agents](../../docs/agents.md) so that a contract change cannot merge
  without a code owner who is neither the author nor an agent.

Full guide: [`docs/agents.md`](../../docs/agents.md).
