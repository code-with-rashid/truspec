# AI agents (MCP)

TruSpec is **agent-native by design**: every capability is reachable through plain files,
the `--json` CLI, *and* a first-party [Model Context Protocol](https://modelcontextprotocol.io)
server. The MCP server lets agents like Claude Code, Cursor, and any other MCP client
author, run, and sync collections directly — with the same engine and the same validation
guarantees as the CLI.

Package: [`@truspec/mcp-server`](https://www.npmjs.com/package/@truspec/mcp-server).

---

## Install

### Claude Code

```bash
# published (recommended):
claude mcp add truspec -- npx -y @truspec/mcp-server

# or from a source checkout, after `pnpm build`:
claude mcp add truspec -- node ./packages/mcp-server/dist/index.js
```

### Any MCP client

Add the server to your client's config:

```json
{
  "mcpServers": {
    "truspec": { "command": "npx", "args": ["-y", "@truspec/mcp-server"] }
  }
}
```

The server communicates over stdio and operates relative to the working directory it's
launched in — that directory is the [workspace](./concepts.md#the-workspace) it discovers
collections, environments, and folder config from.

---

## Tools

The server exposes **27 tools** over the official MCP SDK. Tools that create or update
files **validate against the schema before writing**, so an agent can't land a malformed
`.tspec.yaml` in your repo. Four of them — `truspec_record`, `truspec_verify`, `truspec_diff` and
`truspec_status` — put an API's behavior under a [human-ratified contract](#behavior-contract-tools);
there is deliberately no tool that can approve a change.

| Tool | Inputs | What it does |
|---|---|---|
| `truspec_list_collections` | `dir?` (default `.`) | List requests under a directory: name, method, URL, linked operation, assertion count. |
| `truspec_run_request` | `path`, `env?` | Run one `.tspec.yaml`; returns status, timing, body, and assertion results. |
| `truspec_run_collection` | `dir`, `env?` | Run every request in a directory; returns aggregate pass/fail plus per-request results. |
| `truspec_read_request` | `path` | Read one request: the parsed object *and* its raw YAML. Read before patching. |
| `truspec_create_request` | `path`, `request` | Create a request file from a request object (validated first). |
| `truspec_update_request` | `path`, `patch` | Merge a patch one level deep (a patched object field replaces the whole field); `null` removes a key. Validated first. |
| `truspec_delete_request` | `path` | Delete a request file. Refuses any path that is not a `.tspec.yaml`. |
| `truspec_validate_request` | `request` | Check a request object against the schema without writing it. |
| `truspec_format_reference` | `kind?` | The JSON Schema for `request` / `folder` / `environment`, generated from the schema that validates. |
| `truspec_drift` | `dir`, `spec`, `live?` | Diff a collection against an OpenAPI spec; optionally probe a live API. |
| `truspec_coverage` | `dir`, `spec`, `min?` | Report which spec operations are exercised by a request with assertions. |
| `truspec_contract` | `dir`, `spec`, `env?` | Run the collection and validate each response against the spec's response schema. |
| `truspec_scaffold_from_spec` | `spec`, `out`, `baseUrlVar?` | Generate a request stub per operation (closes drift gaps). |
| `truspec_mock_start` | `spec`, `port?`, `delay?`, `validate?` | Start a local mock server from a spec. |
| `truspec_mock_stop` | — | Stop the running mock server, if any. |
| `truspec_environments` | `dir?`, `diff?` | List or diff environments. Secret values are never returned. |
| `truspec_docs` | `dir?`, `lang?`, `title?` | Render a collection as deterministic Markdown documentation. |
| `truspec_lint` | `dir?`, `disable?` | Static checks over a collection; findings carry stable rule ids and the `line` they are on. |
| `truspec_import_insomnia` | `path`, `out?` | Convert an Insomnia export into request files. |
| `truspec_import_har` | `path`, `out?`, `filter?`, `baseUrlVar?` | Convert a HAR export into request files. |
| `truspec_import_curl` | `command`, `out?`, `name?` | Convert pasted curl command(s) into request files. |
| `truspec_codegen` | `path`, `lang?`, `env?` | Render a request as a runnable snippet in another client/language. |
| `truspec_codegen_targets` | — | List the languages/clients `truspec_codegen` supports. |
| `truspec_record` | `dir?`, `env?`, `runs?`, `strict?`, `headers?` | Record the observed behavior of requests that have **no contract yet** as `*.behavior.yaml` files. Never overwrites an existing contract. |
| `truspec_verify` | `dir?`, `env?`, `allowAdditive?`, `allowUnrecorded?` | Send the requests and compare each response with its contract. `exitCode` `0` match, `1` behavior changed, `2` could not tell. |
| `truspec_diff` | `dir?`, `env?`, `allowAdditive?`, `allowUnrecorded?`, `format?` | The per-behavior diff a human reviews, as Markdown (or `text`, `json`, `junit`, `sarif`). Changes are the answer, not an error. |
| `truspec_status` | `dir?` | What is under contract, what is not, orphaned contracts and the last ratification of each. Reads files only; sends nothing. |

Notes:

- **Every path is confined to the workspace** — reads, runs and spec paths as well as
  writes. A path that resolves outside the directory the server was launched in is refused
  with `Path escapes the workspace: <path>` (symlinks are followed and checked). If your
  collection and its spec live in different packages of a monorepo, launch the server at the
  repo root rather than inside one package.
- **A directory that does not exist is an error, not an empty report.** `lint`, `docs`,
  `coverage`, `drift`, `contract`, `list_collections` and `environments` refuse a path that
  names nothing rather than answering `ok: true` about it.
- **The mock is stateful per server instance.** `truspec_mock_start` runs one mock at a
  time; calling it again while one is running reports the existing URL. Omit `port` to get
  an ephemeral free port. `truspec_mock_stop` tears it down.
- All tools return JSON, identical in shape to the corresponding `--json` CLI output
  (`truspec_diff` returns Markdown by default). Free text bound for the model passes through a
  token redactor first — a backstop, not the main defence.

---

## Behavior contract tools

A *behavior contract* is a small `*.behavior.yaml` file next to a request that records what the
endpoint actually returns — status, content type, and the **shape** of the JSON body (types and
formats, not values). It is committed to git. `truspec_verify` compares live responses with it
deterministically, with no model in the loop. See the
[file format](./behavior-format.md) and the [workflow guide](./behavior-contract.md).

The tools are four, and there is no fifth:

| An agent can | Tool |
|---|---|
| Create a contract for a request that has none | `truspec_record` |
| Check behavior against the contract | `truspec_verify` |
| Read what changed, as a reviewer would | `truspec_diff` |
| See what is and is not under contract | `truspec_status` |

An agent **cannot** approve a change, re-record an existing contract, or edit one through this
server, and there is no argument that would let it. The test suite asserts that no tool with
`approve`, `ratify`, `force` or `baseline` in its name is ever registered. The reason is the
design: the author of a change must never be its judge. Approving a behavior change is a
human act — `truspec approve` at a terminal, then a code owner's review on the pull request,
enforced in CI by [`truspec ratify`](./ci.md). If `truspec_verify` reports exit code `1`, the
agent's job is to stop and show `truspec_diff` to a person.

---

## Execution policy

Everything the server sends goes through one guarded `fetch`. The policy comes from the
**environment the server was launched in** — the operator's decision, not the model's — so an
agent cannot widen it from a tool call.

| Variable | Effect |
|---|---|
| `TRUSPEC_ALLOW_HOSTS` | Comma-separated hosts requests may reach: `api.example.com`, `*.example.com`, `host:port`. Anything else — including a redirect to another host — is refused before it is sent. |
| `TRUSPEC_READ_ONLY` | `1` refuses every method except `GET`, `HEAD` and `OPTIONS`, for **all** tools. |
| `TRUSPEC_AUDIT_LOG` | Append one JSON line per request (allowed or refused) to this file: time, actor, method, host, path, decision, status, duration. Never the query string, headers, bodies or credentials. If the file cannot be written, requests are refused rather than sent unrecorded. |
| `TRUSPEC_ACTOR` | Name recorded in the audit log. Defaults to `mcp`. |
| `TRUSPEC_MCP_ALLOW_WRITE` | `1` lets `truspec_record`, `truspec_verify` and `truspec_diff` send `POST`/`PUT`/`PATCH`/`DELETE`. **Off by default:** those three tools are read-only unless you turn this on. `TRUSPEC_READ_ONLY` still wins. |

The existing tools (`truspec_run_request`, `truspec_run_collection`, `truspec_contract`,
`truspec_drift` with `live`) behave exactly as before unless one of the first three variables is
set. When the policy refuses a request, the result carries a `policy.denied` list naming the
method, host, path and reason, so it is never mistaken for an outage.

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

This is a boundary on what the **server** sends. It is only as strong as the sandbox around the
agent: an agent that can run `curl` itself, or read your `.env`, is not constrained by it. See
[Using TruSpec with coding agents](./agents.md#limits) for the honest list.

---

## What an agent can do

Because every tool maps to a real engine capability, an agent can run an entire workflow
end-to-end:

> *"Here's our `openapi.yaml`. Scaffold a collection, start a mock, run it, and tell me what's
> not covered."*

1. `truspec_scaffold_from_spec` → stubs for every operation.
2. `truspec_mock_start` → an offline API to run against.
3. `truspec_run_collection` → execute and report.
4. `truspec_coverage` / `truspec_drift` / `truspec_contract` → find the gaps: untested,
   drifted, and responses that violate the spec's schema.
5. `truspec_create_request` / `truspec_update_request` → fill them in (validated on write).
6. `truspec_mock_stop` → clean up.

The agent never touches a GUI and never needs network access beyond your own API — the same
properties that make TruSpec good for humans make it good for agents.

---

## Authoring tips for agents

If you're driving TruSpec from an agent (or writing the prompt/instructions for one):

- **Read before you patch.** `truspec_update_request` merges one level deep, so a patch to
  `headers` replaces the whole map. `truspec_read_request` returns the current object; `null` in a
  patch removes a key.
- **Learn the format from the server.** `truspec_format_reference` returns the JSON Schema
  generated from the same Zod schema that validates writes, so it cannot drift from what will
  actually be accepted. `truspec_validate_request` checks a draft without writing it, and its
  errors name the key a typo was probably meant to be.
- **Validate before writing.** Prefer `truspec_create_request` / `truspec_update_request`
  over raw file writes — they run the schema and reject unknown keys, so typos surface
  immediately.
- **Reference secrets by name**, never inline them — see
  [Environments](./file-format.md#environment-files).
- **Keep one request per file** and stable key order for clean diffs.
- The repository's [`CLAUDE.md`](https://github.com/code-with-rashid/truspec/blob/main/CLAUDE.md) is a ready-made instruction file for coding
  agents working in a TruSpec repo.

---

## See also

- **[Using TruSpec with coding agents](./agents.md)** — the workflow, the Claude Code hook and
  skill, and the limits of the boundary.
- **[Core concepts](./concepts.md)** — the workspace and validation model the tools share.
- **[File format](./file-format.md)** — the shape of the `request` object tools accept.
- **[Spec sync](./spec-sync.md)** & **[Mock server](./mocking.md)** — the engine features
  behind the tools.
