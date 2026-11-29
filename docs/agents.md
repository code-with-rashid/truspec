# Using TruSpec with coding agents

A coding agent can change an API faster than anyone can review the change. TruSpec's answer is not
to make the agent more careful. It is to keep the *judge* out of the agent's hands: the agent writes
the code and the request files, TruSpec checks the behavior deterministically, and only a human can
change what the API is promised to do.

This page is the working agreement to give an agent, how to wire it into Claude Code, and — at the
end — what this setup does **not** protect against.

---

## The workflow

The contract for each endpoint is a `*.behavior.yaml` file beside its `*.tspec.yaml` request. It
records the status, the content type and the *shape* of the response (types and formats, never
values). See the [behavior contract guide](./behavior-contract.md).

| Step | Who | Command |
|---|---|---|
| Write the request file for a new endpoint | agent | `truspec_create_request`, or edit the YAML |
| Record the contract once | agent | `truspec record api/` |
| Check behavior after **every** API change | agent | `truspec verify api/` |
| Read what changed | agent → human | `truspec diff api/` |
| Decide the change was intended | **human** | `truspec approve --request <file> --reason "..."` |
| Make the decision binding | **human**, in the PR | a code owner's review, checked in CI by `truspec ratify` |

`truspec verify` exits `0` when behavior matches, `1` when it changed, and `2` when it could not
tell (the API was unreachable, a variable was unset). The rules for an agent follow from that:

1. **Exit `1` means stop.** Run `truspec diff`, show it to the human, and say whether the change was
   intended. Do not try to make `verify` pass.
2. **Exit `2` is neither a pass nor a change.** Report it.
3. **Never hand-edit or delete a `*.behavior.yaml`**, add `level: ignore`, or loosen an assertion to
   get a green result. A contract the agent can edit in the same pull request is not a contract.
4. **Never run `truspec approve`.** Approval refuses to run when it looks like it is being driven by
   an agent or CI (`CLAUDECODE`, `CI`, `TRUSPEC_AGENT`) unless `--allow-automated` is passed, which an
   agent must never do. That is a speed bump, not the control — see [Limits](#limits).
5. **Reference secrets by name.** Environment files list secret names; values come from the process
   environment or a git-ignored `.env`. Contracts record shapes, and refuse to be written if
   anything credential-shaped would end up in them.

The same rules are packaged ready to copy in
[`examples/agent-kit`](https://github.com/code-with-rashid/truspec/tree/main/examples/agent-kit):
an `AGENTS.md` snippet, a Claude Code skill, a hook, an MCP config and a CODEOWNERS example.

---

## Claude Code

### The Stop hook

`truspec verify --hook` is built for an agent harness. It speaks only when the behavior the agent
just produced differs from the contract: it prints the diff on stderr and exits `2`, which Claude
Code feeds back to the model so it can react in the same turn. When behavior matches, and when
TruSpec cannot tell (exit `2` from `verify` itself), or a request simply has no contract yet, it
exits `0` and says nothing — a hook that
blocks on an unreachable staging server would just train people to disable it.

A `Stop` hook that blocks makes the agent keep working, and Claude Code re-runs the hook when it
tries to stop again, marking the payload `stop_hook_active`. `--hook` reads that payload from stdin
and, on the re-run, exits `0` silently. So the agent hears about a behavior change once, gets a
turn to deal with it (fix the code, or stop and ask you to ratify), and is never trapped in a loop.

Merge this into `.claude/settings.json` (it contains only the `hooks` key):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "npx -y truspec verify . --hook" }
        ]
      }
    ]
  }
}
```

Point it at the folder that holds your collection if that is not the repo root, and give it the
environment the collection needs, for example `npx -y truspec verify api --env local --hook`.

### The skill

Copy [`examples/agent-kit/.claude/skills/truspec-behavior/SKILL.md`](https://github.com/code-with-rashid/truspec/blob/main/examples/agent-kit/.claude/skills/truspec-behavior/SKILL.md)
to `.claude/skills/truspec-behavior/SKILL.md`. Its description tells Claude to load it after any
change to an endpoint, a handler, a serializer or the OpenAPI spec, when adding an endpoint, and
whenever `verify` reports a change.

### The MCP server

```bash
claude mcp add truspec -- npx -y @truspec/mcp-server
```

To set the [execution policy](./mcp.md#execution-policy), pass the variables in the server's
`env` (see [`mcp.config.example.json`](https://github.com/code-with-rashid/truspec/blob/main/examples/agent-kit/mcp.config.example.json)):

```json
{
  "mcpServers": {
    "truspec": {
      "command": "npx",
      "args": ["-y", "@truspec/mcp-server"],
      "env": {
        "TRUSPEC_ALLOW_HOSTS": "localhost:4000,staging.example.com",
        "TRUSPEC_AUDIT_LOG": ".truspec/audit.jsonl",
        "TRUSPEC_ACTOR": "claude-code"
      }
    }
  }
}
```

The behavior tools (`truspec_record`, `truspec_verify`, `truspec_diff`, `truspec_status`) are
read-only by default and there is no tool that approves a change. The same boundary applies to the
CLI when an agent runs it: `truspec run`, `record`, `verify`, `diff` and `approve` accept
`--allow-host`, `--read-only` and `--audit-log`, and read the same `TRUSPEC_*` variables.

```bash
truspec verify api/ --env staging --read-only --allow-host staging.example.com --audit-log .truspec/audit.jsonl
```

---

## Making it binding: CI

A local hook is feedback. The control is the pull request. In CI, `truspec verify` fails the build
when behavior differs from the contract, and `truspec ratify` fails it when a contract file
changed without an approval from a code owner who is neither the PR's author nor an agent:

```bash
truspec verify api/ --env staging --format markdown --output behavior.md
truspec ratify --base origin/main --author "$PR_AUTHOR" --approvals "$APPROVERS" --agent-login claude-code
```

Pair it with [`CODEOWNERS.example`](https://github.com/code-with-rashid/truspec/blob/main/examples/agent-kit/CODEOWNERS.example)
and *Require review from Code Owners* in branch protection. CODEOWNERS is read from the base
branch, so a pull request cannot make its own author the owner of the contract. See
[CI/CD](./ci.md) for the GitHub Actions workflow.

---

## Limits

Be clear about what this does and does not stop.

- **The boundary is only as strong as the sandbox around the agent.** TruSpec's host allowlist,
  read-only mode and audit log constrain the requests *TruSpec* sends. An agent that can run `curl`
  or `node` itself, or read your `.env`, is not constrained by any of it. Run agents in a sandbox
  whose network and filesystem you control; treat TruSpec's policy as defence in depth.
- **Local hooks can be bypassed.** Agents have been seen running `git commit --no-verify`, and a
  Stop hook only runs if the harness runs it. CI is the authority; the hook is fast feedback.
- **`approve` refusing to run under an agent is a speed bump.** The environment variables it looks
  at are a hint, not an identity. What actually stops an agent ratifying its own change is that the
  contract file change needs a code owner's review on the pull request.
- **A contract describes shape, not meaning.** It catches a removed field, a changed type, a new
  status code. It does not know that a price is now in cents. Pin a value with `level: exact`
  where meaning matters, and keep real assertions in the request.
- **Noise is real.** Recording runs each request twice by default so it can see what varies. A
  field that still flaps (a randomised list order, say) belongs under `level: ignore`, which is a
  human decision made in a reviewed diff.
- **Empty arrays hide their elements.** If a response has no items there is nothing to compare, and
  `verify` reports those paths as unverified instead of calling them a match.
- **It records what the API does, not what it should.** Recording a broken endpoint locks the
  breakage in. `record` warns when the response is an error status; read the first contract before
  you commit it.
