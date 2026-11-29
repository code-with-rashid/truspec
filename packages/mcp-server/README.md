# @truspec/mcp-server

The first-party MCP server for [TruSpec](https://github.com/code-with-rashid/truspec), exposing the engine to AI agents (Claude Code, Cursor, etc.).

```bash
claude mcp add truspec -- npx -y @truspec/mcp-server
```

Or in your MCP client config:

```json
{ "mcpServers": { "truspec": { "command": "npx", "args": ["-y", "@truspec/mcp-server"] } } }
```

27 tools. The core ones: `list_collections`, `run_request`, `run_collection`, `create_request`, `update_request`, `drift`, `coverage`, `contract`, `scaffold_from_spec`, `mock_start`, `mock_stop`, plus read/validate/delete, lint, docs, environments, importers and codegen. Create/update validate against the schema before writing.

**Behavior contracts:** `truspec_record`, `truspec_verify`, `truspec_diff` and `truspec_status` keep an API's behavior under a contract in git. There is deliberately **no tool that approves a change** — the author of a change is never its judge; a human approves with `truspec approve` and a code owner's review.

## Execution policy

Set in the environment the server is launched in (an operator's decision, not the model's):

| Variable | Effect |
|---|---|
| `TRUSPEC_ALLOW_HOSTS` | Only these hosts (`api.example.com`, `*.example.com`, `host:port`) may be reached. |
| `TRUSPEC_READ_ONLY` | `1`: only `GET`, `HEAD`, `OPTIONS`, for every tool. |
| `TRUSPEC_AUDIT_LOG` | JSONL file: one line per request (host, path, status — never the query, headers, bodies or secrets). |
| `TRUSPEC_ACTOR` | Name recorded in the audit log (default `mcp`). |
| `TRUSPEC_MCP_ALLOW_WRITE` | `1` lets `record`/`verify`/`diff` send mutating methods. They are read-only by default. |

## Documentation

- **[AI agents (MCP) guide](https://code-with-rashid.github.io/truspec/mcp)** — install, every tool's inputs, and client configuration.
- **[Full documentation](https://code-with-rashid.github.io/truspec/)** — concepts, file format, spec sync, and more.

See the [main README](https://github.com/code-with-rashid/truspec#readme).

MIT
