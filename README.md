# TruSpec

> **Your agent changed the API. Does it still match what you promised?**
>
> TruSpec records what your API actually does into small plain-text files in git, re-checks them
> deterministically in CI with no model in the loop, shows the behavior diff in the pull request,
> and lets a change merge only when a human other than the author approves it.
> Offline. MIT. No account.

[![CI](https://github.com/code-with-rashid/truspec/actions/workflows/ci.yml/badge.svg)](https://github.com/code-with-rashid/truspec/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)

📚 **[Read the documentation →](https://code-with-rashid.github.io/truspec/)**

---

## The problem

When an AI agent, a teammate, or a dependency bump changes your API, the tests usually still pass,
because the same change updated the tests. Research on coding agents keeps finding that they weaken,
delete, or rewrite the checks in their way. And even an honest agent cannot know whether a changed
response was *meant* to change. That is your intent, and it lives with people.

TruSpec keeps the judge out of the author's hands:

- **Record.** `truspec record` writes a small `*.behavior.yaml` next to each request: status,
  content type, and the *shape* of the response (types and formats, not values).
- **Verify.** `truspec verify` re-checks it in CI. It is plain code, not a model: same inputs, same
  answer. Exit `0` matches, `1` changed, `2` could not tell.
- **Diff.** `truspec diff` renders what changed as a pull-request comment.
- **Ratify.** A changed contract merges only when a code owner who is **not the author and not an
  agent** approves it. `truspec approve` records who, and why.

## Try it in five commands

These work as written, offline, against the bundled example (Node ≥ 22):

```bash
git clone https://github.com/code-with-rashid/truspec && cd truspec
npm i -g truspec

truspec mock examples/blog/openapi.yaml > /dev/null 2>&1 &   # an API to look at, on :4000
truspec verify examples/blog --env local                       # 3 of 3 match its contracts: exit 0

cp -r examples/blog demo && sed -i 's/\$.id: { type: integer }/\$.id: { type: string }/' demo/posts/get-post.behavior.yaml
truspec verify demo --env local                                # exit 1: $.id changed type [change id]
truspec approve demo --env local --request get-post.tspec.yaml --reason "ids are integers now"
```

The last command refuses inside an agent or CI environment (`CLAUDECODE`, `CI`, `TRUSPEC_AGENT`):
approving is a human's decision. Clean up with `rm -r demo` and `kill %1`.

For your own API: `truspec record <dir> --env local`, commit the `*.behavior.yaml` files, and add
`truspec verify <dir>` to CI. The [behavior contracts guide](./docs/behavior-contract.md) covers
the rest, including [ratifying in CI](./docs/ci.md#ratifying-behavior-changes).

> **Install note.** `npm i -g truspec` installs the latest *published* release; the behavior
> commands ship from `0.10.0`. Until you see them in `truspec --help`, run from source:
> `pnpm install && pnpm build`, then `node packages/cli/dist/index.js …`.

## Why not the tools you already have?

Most of these are better than TruSpec at something. They are complementary more than competing.
This is our reading as of late 2026; check each project for its current state.

| | Best at | What TruSpec does differently |
|---|---|---|
| **Schemathesis** | Generating inputs from your OpenAPI spec to find crashes and schema violations. Very active, MIT. | Not a fuzzer. It checks that behavior you have already seen has not changed, and who approved the change. Run both. |
| **Specmatic** (open core) | Spec-first contract testing, with an MCP server. | Needs no spec: the contract comes from observed behavior. Approval lives in git, not a hosted tool. |
| **oasdiff** | Spec-to-spec breaking-change detection. If your spec is the source of truth, use it. Its paid tier adds hosted approvals. | Compares your *running API* with what was recorded, so it catches code that changed without the spec changing. |
| **Keploy** | Recording real traffic into replayable tests, with noise handling. | Smaller and shape-first; the contract is meant to be read by a person, and changes need a different person's approval. |
| **Bruno** | A very good local-first client, with OpenAPI sync. | Not a client. Sync keeps a collection in step with a spec; it is not a recorded behavior or an approval. |
| **Postman** | The most complete client and collaboration platform. | Offline, open source, plain files, deterministic. |
| **SmartBear Drift** | Hosted, commercial live-API validation against OpenAPI. | Free, works without a spec, and the contract and its approval are in your repo. |

If you only need to *send requests*, use a client. If you need to *find bugs with generated
inputs*, use Schemathesis. TruSpec is for the question those leave open: **"did the behavior I
promised change, and did a human agree?"** See the [FAQ](./docs/faq.md#how-is-this-different-from-the-other-tools).

## Install

```bash
npm i -g truspec        # global `truspec` command — or run any command with `npx truspec …`
truspec --help
```

> **Hacking on TruSpec itself?** `git clone https://github.com/code-with-rashid/truspec && cd truspec`, then `pnpm install && pnpm build` — now `node packages/cli/dist/index.js` is the `truspec` binary.

## The commands

**Behavior contracts**

- `truspec record <dir> --env <name>` — observe each request twice and write its `*.behavior.yaml`
- `truspec verify <dir> --env <name>` — compare behavior with the contracts; exit `0` / `1` / `2`
- `truspec verify <dir> --format <text|json|markdown|junit|sarif>` — machine and review formats
- `truspec diff <dir> --env <name>` — the per-behavior diff as a pull-request comment
- `truspec approve <dir> --request <file> --reason "<why>"` — a human ratifies a change
- `truspec status <dir>` — what is under contract (sends no request)
- `truspec ratify --base <ref> --author <login> --approvals <a,b>` — CI: was every contract change approved by someone other than the author?

**Keep it honest against the spec**

- `truspec drift --spec <openapi.yaml> <dir> [--live <baseUrl>]` — fail CI on drift vs the spec (and a live API)
- `truspec coverage --spec <openapi.yaml> <dir> --min 80` — gate on tested-operation coverage
- `truspec contract --spec <openapi.yaml> <dir> --env <name>` — run + validate responses against the spec's schemas
- `truspec mock <openapi.yaml> --port 4000` — offline mock server from your spec

**Run and author requests**

- `truspec init [<dir>]` — scaffold a runnable collection (request + environment + `.gitignore`)
- `truspec gen <openapi.yaml> --out <dir>` — scaffold a request stub per spec operation
- `truspec import <postman|bruno|insomnia|curl|har> <path> --out <dir>` — migrate what you already have
- `truspec run <dir> --env <name>` — run requests + assertions; non-zero exit on failure
- `truspec run <dir> --data <file>` — data-driven runs: one iteration per row of a CSV or JSON dataset
- `truspec run <dir> --reporter <human|json|junit|html>` — human by default, machine formats for CI

**Work with it day to day**

- `truspec lint <dir> --strict` — 13 static checks (inline secrets, dead assertions, undeclared vars, …)
- `truspec docs <dir> --out API.md` — render the collection as committable Markdown
- `truspec env [--diff <a> <b>]` — list, inspect, and diff environments (never prints secret values)
- `truspec codegen <request> --lang <target>` — a runnable snippet in any of 17 clients/languages
- `truspec export postman <dir>` — hand the collection to someone who works in Postman
- `truspec serve <dir>` — open the local web UI

Every reporting command speaks `--json`, and every command exits non-zero on failure, so they drop
straight into CI. Commands that send requests also take `--allow-host`, `--read-only` and
`--audit-log` to bound what an agent can reach.

A request can `capture` a value for later requests in the same run (ordered by `order`) — log in,
capture the token, use it downstream. No scripting required:

```yaml
# 01-login.tspec.yaml →  order: 1,  capture: { token: "$.access_token" }
# 02-me.tspec.yaml    →  order: 2,  auth: { type: bearer, token: "{{token}}" }
```

A request file is plain YAML:

```yaml
# api/get-pet.tspec.yaml
name: Get pet by id
method: GET
url: "{{baseUrl}}/pets/{{petId}}"
assertions:
  - { type: status, equals: 200 }
  - { type: jsonpath, path: "$.id", exists: true }
spec:
  operation: "GET /pets/{id}"   # links back to your OpenAPI spec
```

## In CI

```yaml
# on pull_request:            runs the PR's code, gates behavior
- uses: code-with-rashid/truspec@<full-commit-sha>
  with: { command: verify, dir: api, env: ci, version: "0.10.0" }

# on pull_request_target:     runs only base-branch code, gates who approved
- uses: code-with-rashid/truspec/ratify@<full-commit-sha>
  with: { version: "0.10.0", agent-logins: "claude-agent" }
```

Pin by commit SHA and an exact version. Turn on **Require review from Code Owners** and make both
checks required: that is what makes the rule binding. The full workflow, the security model, and
its limits are in [CI/CD integration](./docs/ci.md#ratifying-behavior-changes) and
[`examples/ci/`](./examples/ci).

## Use it from an AI agent

TruSpec ships a first-party [MCP](https://modelcontextprotocol.io) server, and
[`CLAUDE.md`](./CLAUDE.md) is the working agreement to give any agent: **an agent never edits a
behavior file, never weakens an assertion to get a green run, and never runs `truspec approve`.**
The MCP server has no approve tool at all.

```bash
# published (recommended):
claude mcp add truspec -- npx -y @truspec/mcp-server

# or from a source checkout, after `pnpm build`:
claude mcp add truspec -- node ./packages/mcp-server/dist/index.js
```

**27 tools**, grouped by what an agent is trying to do:

| | Tools |
|---|---|
| **Behavior** | `record` · `verify` · `diff` · `status` |
| **Author** | `list_collections` · `read_request` · `create_request` · `update_request` · `delete_request` · `validate_request` · `format_reference` |
| **Run** | `run_request` · `run_collection` · `environments` |
| **Sync with the spec** | `drift` · `coverage` · `contract` · `scaffold_from_spec` |
| **Mock** | `mock_start` · `mock_stop` |
| **Inspect** | `lint` · `docs` |
| **Generate** | `codegen` · `codegen_targets` |
| **Import** | `import_curl` · `import_har` · `import_insomnia` |

(Each is prefixed `truspec_`.) Writes validate against the schema before touching disk. See
[AI agents](./docs/agents.md) for the Claude Code skill and hook, and for what this setup does
**not** protect against.

## Free forever

These are MIT, with no account, and will stay free:

- the **CLI**, including `record`, `verify`, `diff`, `approve`, `status` and `ratify`
- the **GitHub Action** and the ratify action
- every **reporter** (text, JSON, Markdown, JUnit, SARIF, HTML)
- the **MCP server** and the **execution safeguards** (host allowlist, read-only mode, audit log)
- the **behavior file format** and its [published spec](./docs/behavior-format.md) and JSON Schema

We will not relicense, and we will not paywall something that already ships. If there is ever a paid
offering, it will be hosted conveniences (an approval inbox, audit export) that sit *on top of* the
open files, never a gate in front of them. Nothing is for sale today.

## How it fits together

```
@truspec/core — the engine (pure TS; no platform deps in the browser-safe entry)
  ├─ format      parse / serialize / validate  (+ the published JSON Schemas)
  ├─ behavior    record · verify · diff · approve · ratify, and the *.behavior.yaml format
  ├─ safety      host allowlist, read-only mode, audit log around outgoing requests
  ├─ runner      interpolation, auth, fetch, declarative assertions, scripts
  ├─ workspace   discovery, folder inheritance, env + secret resolution
  ├─ spec        OpenAPI drift, coverage, response-contract validation
  ├─ importers   Postman · Bruno · Insomnia · curl · HAR  →  .tspec.yaml
  ├─ exporters   collection  →  Postman v2.1
  ├─ codegen     request  →  a runnable snippet in 17 clients/languages
  ├─ lint        13 static checks over a collection
  ├─ docs        collection  →  deterministic Markdown
  ├─ mock        local mock server generated from a spec
  ├─ jsonpath    the JSONPath subset used by assertions and capture
  └─ http        shared server lifecycle (a shutdown that always terminates)

truspec              — the CLI (20 commands)
@truspec/mcp-server  — the agent surface (27 MCP tools)
@truspec/web         — the web UI + local server (truspec serve)
@truspec/desktop     — the Tauri shell around that UI
truspec-vscode       — the editor extension (CodeLens + results view)
```

Each core module is a subpath import — `@truspec/core/behavior`, `/runner`, `/spec`, and so on.
The filesystem and server modules are deliberately kept out of the browser-safe main entry.

## Documentation

Full documentation lives in [`docs/`](./docs/README.md):

| | |
|---|---|
| [Getting started](./docs/getting-started.md) · [Core concepts](./docs/concepts.md) | install, the example loop, and the mental model |
| [Behavior contracts](./docs/behavior-contract.md) · [Behavior file format](./docs/behavior-format.md) | the core idea, and the open file-format spec |
| [File format](./docs/file-format.md) · [CLI](./docs/cli.md) · [Programmatic API](./docs/api.md) | the complete references |
| [Spec sync](./docs/spec-sync.md) · [Mock server](./docs/mocking.md) · [Importing](./docs/importing.md) | drift & coverage, offline mocks, Postman/Bruno migration |
| [Scripting](./docs/scripting.md) · [CI/CD](./docs/ci.md) · [AI agents](./docs/agents.md) · [MCP](./docs/mcp.md) | the advanced surfaces |
| [FAQ & troubleshooting](./docs/faq.md) | common questions and error fixes |

## File format

One request per file (`*.tspec.yaml`), its behavior contract beside it (`*.behavior.yaml`), folder
config (`folder.tspec.yaml`) for shared base URL/auth/headers, and environments
(`environments/*.env.yaml`) where **secrets are referenced by name, never inlined**. The Zod schemas
in `packages/core/src` are the source of truth; JSON Schemas are generated to
`packages/core/schema/` for editors and agents. See the [file format reference](./docs/file-format.md)
and the [behavior file format](./docs/behavior-format.md), or [`CLAUDE.md`](./CLAUDE.md) for the
agent-oriented summary.

## The web UI and desktop app

`truspec serve <dir>` opens a local web UI over the same engine, and **TruSpec Desktop** (Tauri)
wraps it in an installable window for Windows, macOS and Linux. Both are in **maintenance mode**:
they work, they read and write the same plain-text files, and they get fixes, but new work goes into
the contract workflow above. If you want a polished request editor, Bruno and Postman are better.
Installers are on the [releases page](https://github.com/code-with-rashid/truspec/releases/latest)
and are **unsigned**, so your OS will warn on first launch (Windows: *More info → Run anyway*;
macOS: `xattr -cr /Applications/TruSpec.app` once).

## Development

```bash
pnpm test            # vitest
pnpm test:coverage   # v8 coverage
pnpm typecheck
pnpm build
pnpm gen:schema      # regenerate the JSON Schemas from the Zod source
node scripts/record-examples.mjs   # re-record the example behavior contracts
```

CI runs the suite on Linux, macOS, and Windows, and additionally checks that the published JSON
Schemas are in sync with the Zod source, that the example collections pass `truspec lint --strict`,
that the committed example docs are byte-identical to a fresh `truspec docs` render, and that the
committed example contracts still match their mocks (`truspec verify`).

## Status & roadmap

TruSpec is **alpha**. The request format is at schema version `0.1` and the behavior file format at
`"1"`; any breaking change bumps the version and ships a migration. One maintainer, so expect rough
edges and a slow response to some issues.

**Shipped**

- **Behavior contracts** — record, verify, diff, approve, status; per-field strictness; secret-safe by construction; JUnit, SARIF and Markdown reports
- **CI ratification** — `truspec ratify` and a GitHub Action; code-owner approval that excludes the author and agent accounts
- **Agent safeguards** — host allowlist, read-only mode, JSONL audit log; MCP tools for record, verify, diff and status (no approve)
- **Spec sync** — drift (added / removed / changed, plus a `--live` probe), coverage, and response-contract validation
- **Runner and mock** — REST + GraphQL, auth, request chaining, scripts, retries, TLS options; an offline mock from a spec
- **Interop** — import from Postman / Bruno / Insomnia / curl / HAR; export to Postman v2.1

**Next**

- Publish `0.10.0` to npm and the VS Code Marketplace
- Prove the workflow on real teams' repositories, and fix what noise they find
- A Bun-compiled single binary for zero-install distribution

**Not planned:** hosted dashboards, visual flow builders, exotic protocols, mandatory cloud sync, and more client-parity features.

## License

[MIT](./LICENSE)
