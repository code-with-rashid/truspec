# TruSpec Documentation

> **Your agent changed the API. Does it still match what you promised?**
> TruSpec records what your API actually does into small plain-text files in git, re-checks
> them deterministically in CI with no model in the loop, and lets a change merge only when a
> human other than the author approves it. Offline, MIT, no account.

This is the complete reference for TruSpec. If you're new, start with
**[Getting started](./getting-started.md)** and the **[Core concepts](./concepts.md)**;
if you're looking for a specific field, flag, or function, jump straight to the relevant
reference below.

---

## Start here

| Guide | What it covers |
|---|---|
| **[Getting started](./getting-started.md)** | Install, run the example loop in 60 seconds, and write your first request. |
| **[Core concepts](./concepts.md)** | The mental model: collections, behavior contracts, the workspace, and how a run flows. |
| **[Behavior contracts](./behavior-contract.md)** | The core idea: record what your API does, verify it in CI, and require a human to ratify changes. |

## Reference

| Reference | What it covers |
|---|---|
| **[File format](./file-format.md)** | Every field of `*.tspec.yaml`, `folder.tspec.yaml`, and environment files — assertions, bodies, auth, capture, and variables. |
| **[Behavior file format](./behavior-format.md)** | The open, versioned spec for `*.behavior.yaml`, with a published JSON Schema. |
| **[CLI](./cli.md)** | All 20 commands and every flag: `init`, `run`, `drift`, `coverage`, `contract`, `record`, `verify`, `diff`, `approve`, `status`, `ratify`, `gen`, `codegen`, `lint`, `docs`, `env`, `import`, `export`, `mock`, `serve` — with exit codes and output formats. |
| **[Programmatic API](./api.md)** | Using `@truspec/core` from TypeScript: `format`, `runner`, `workspace`, `spec`, `importers`, `exporters`, `codegen`, `lint`, `docs`, `mock`, and more. |

## Guides

| Guide | What it covers |
|---|---|
| **[Spec sync: drift & coverage](./spec-sync.md)** | Keep your collection and OpenAPI spec honest, gate CI on drift and coverage, scaffold from a spec, probe a live API. |
| **[Mock server](./mocking.md)** | Run an offline mock of any OpenAPI spec, with latency and request validation. |
| **[Importing](./importing.md)** | Migrate existing collections from Postman, Bruno, Insomnia, curl, or HAR — and export back out to Postman. |
| **[Chaining, auth & variables](./file-format.md#chaining-with-capture)** | Log in, capture a token, and reuse it downstream — no scripting required. |
| **[Scripting](./scripting.md)** | The advanced escape hatch: pre-request and post-response scripts and the `tr` API. |
| **[CI/CD integration](./ci.md)** | Wire `truspec` into GitHub Actions and any other CI, with JUnit reports, masked secrets, and the verify and ratify jobs. |
| **[AI agents](./agents.md)** | The rules an agent follows, the Claude Code skill and hook, and the safety flags. |
| **[AI agents (MCP)](./mcp.md)** | The first-party MCP server: 27 tools for Claude Code, Cursor, and other agents. |
| **[Editors: Web UI & VS Code](./editors.md)** | The local web UI (`truspec serve`) and the VS Code extension. |
| **[FAQ & troubleshooting](./faq.md)** | Common questions, error messages, and how to fix them. |

---

## What is TruSpec, in one minute

When an AI agent, a teammate, or a dependency changes your API, the tests usually still pass,
because the same change updated the tests. TruSpec keeps a small record of what each request's
response looks like, checks it on every pull request without a model, and lets the record change
only when a human other than the author approves it.

- **Your collection is plain text** that diffs cleanly in Git.
- **A behavior contract** (`*.behavior.yaml`) sits next to each request.
- **CI fails** the moment behavior changes, and a change is ratified by a code owner.
- Your **OpenAPI spec** is checked too: drift, coverage, and response contracts.
- Everything works **offline**.

A collection is just a folder of YAML files:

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

```bash
truspec record ./api --env local              # write the behavior contracts, commit them
truspec verify ./api --env ci                 # CI: exit 1 when behavior changed
truspec drift  --spec openapi.yaml ./api      # fail CI when code drifts from the spec
```

## The packages

TruSpec is a small monorepo. Most users only ever install `truspec` (the CLI).

| Package | npm | Role |
|---|---|---|
| **`truspec`** | [`truspec`](https://www.npmjs.com/package/truspec) | The CLI: `record` / `verify` / `diff` / `approve` / `ratify` / `run` / `drift` / `coverage` / `contract` / `mock` and more. |
| **`@truspec/core`** | [`@truspec/core`](https://www.npmjs.com/package/@truspec/core) | The engine — pure TypeScript modules with no platform lock-in. Import it to build your own tooling. |
| **`@truspec/mcp-server`** | [`@truspec/mcp-server`](https://www.npmjs.com/package/@truspec/mcp-server) | The agent surface — 27 MCP tools over the official SDK. |
| **`@truspec/web`** | — | The local web UI served by `truspec serve`. |
| **TruSpec for VS Code** | — | CodeLens to run requests and check drift/coverage from your editor. |

## Conventions in this documentation

- Shell snippets assume the `truspec` CLI is on your `PATH`. Every command also works via
  `npx truspec …` without a global install.
- `<…>` marks a placeholder you replace; everything else is copy-paste-safe.
- "Workspace" means the root of your collection — the directory TruSpec discovers
  environments and folder config from. See [Core concepts](./concepts.md#the-workspace).

## Project links

- **Repository:** <https://github.com/code-with-rashid/truspec>
- **Issues:** <https://github.com/code-with-rashid/truspec/issues>
- **License:** [MIT](../LICENSE)
- **Contributing:** [CONTRIBUTING.md](../CONTRIBUTING.md)
