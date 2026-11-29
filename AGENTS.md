# TruSpec — guide for coding agents

This file tells an AI agent how to author **valid** TruSpec files and work in this repo.
Keep it accurate as the format evolves; agents rely on it.

## What this project is

A local-first tool that keeps an API honest while something else changes it. Collections are
plain-text YAML files in the user's repo and are the single source of truth. Next to each request
sits a **behavior contract** (`*.behavior.yaml`): what the response looks like, recorded by a
deterministic tool and changeable only with a human's approval. Everything works offline. See
`README.md` for the strategy; the durable principles are: open-source first, local-first, the
author of a change is never its judge, refuse bloat.

## Repository layout

```
packages/
  core/          @truspec/core — the engine (pure modules have no platform deps)
    src/format/      collection parse / serialize / validate (+ JSON Schema)  ← START HERE
    src/runner/      interpolation, auth, fetch, declarative assertions
    src/workspace/   discovery, folder inheritance, env + secret resolution
    src/spec/        OpenAPI drift + coverage
    src/behavior/    behavior contracts: record / verify / diff / approve / ratify + the *.behavior.yaml format
    src/safety/      host allowlist, read-only mode, audit log around outgoing requests
    src/importers/   postman v2.1 + bruno + insomnia + curl + HAR -> .tspec.yaml
    src/codegen/     request -> runnable snippet in 17 clients/languages
    src/lint/        static checks over a collection (secrets, dead assertions, undeclared vars)
    src/docs/        collection -> deterministic Markdown documentation
    src/mock/        local mock server generated from a spec
    src/http/        shared HTTP-server lifecycle (a shutdown that always terminates)
    schema/          PUBLISHED JSON Schema (generated; do not hand-edit)
  cli/           truspec — `record` / `verify` / `diff` / `approve` / `status` / `ratify` / `run` / `drift` / `coverage` / `contract` / `gen` / `codegen` / `lint` / `docs` / `env` / `import` / `mock`
  mcp-server/    @truspec/mcp-server — 27 tools over the official MCP SDK (no approve tool, on purpose)
examples/        petstore + blog sample collections (+ openapi.yaml) for tests + demos
```

Core modules are imported via subpaths: `@truspec/core/format`, `/runner`, `/workspace`,
`/spec`, `/behavior`, `/safety`, `/importers`, `/exporters`, `/codegen`, `/lint`, `/docs`, `/mock`, `/http`. The filesystem/server modules (`workspace`, `spec`,
`behavior`, `safety`, `importers`, `mock`, `http`) are kept out of the browser-safe main entry on purpose.

## File format (v0, schema version `0.1`)

The Zod schema in `packages/core/src/format/schema.ts` is the **source of truth**.
The JSON Schema in `packages/core/schema/*.json` is generated from it (`pnpm gen:schema`)
— reference it, don't hand-edit it.

File naming:
- Request: `<name>.tspec.yaml` (one request per file)
- Folder config (inherited by requests in the folder): `folder.tspec.yaml`
- Environment: `environments/<name>.env.yaml`

### Request (`*.tspec.yaml`)

```yaml
tspec: "0.1"                       # schema version (optional; defaults to 0.1)
name: Get pet by id                # required
method: GET                        # GET POST PUT PATCH DELETE HEAD OPTIONS (default GET)
url: "{{baseUrl}}/pets/{{petId}}"  # required; {{var}} resolved at run time
headers:
  Accept: application/json
query:
  expand: owner
body:
  type: json                       # none | json | text | form | multipart | graphql
  content: { name: "Rex" }
auth:                              # optional; can inherit from folder.tspec.yaml
  type: bearer                     # none | bearer | basic | apikey | oauth2
  token: "{{token}}"
assertions:                        # declarative + machine-checkable (power CI + coverage)
  - { type: status, equals: 200 }
  - { type: jsonpath, path: "$.id", exists: true }
  - { type: duration, ltMs: 1000 }
  - { type: schema }               # validate body vs the linked spec's response schema (run --spec / contract)
capture:                           # save response values into vars for later requests
  token: "$.access_token"          # jsonpath shorthand; or { header: "X-Id" } / { status: true }
order: 1                           # run order within a collection (lower first; default 0)
tags: [smoke]                      # labels for `truspec run --tag smoke`
options: { timeoutMs: 5000, retries: 1 }   # also followRedirects / maxRedirects / retryDelayMs
docs: "Fetch a single pet by its id."
spec:                              # links request → OpenAPI operation (drift/coverage)
  operation: "GET /pets/{id}"
  operationId: getPetById
```

### Assertion types

- `status` — `equals` | `in: [..]` | `lt` | `gte`
- `header` — `name` + (`exists` | `equals` | `notEquals` | `contains` | `matches` regex)
- `jsonpath` — `path` + any of `exists` `equals` `notEquals` `oneOf` `contains` `matches`
  `gt` `gte` `lt` `lte` `valueType` `length` `minLength` `maxLength` `empty` (AND-ed)
- `body` — `contains` | `notContains` | `equals` | `matches` regex | `empty`
- `duration` — `ltMs`
- `schema` — validate the response body against the linked operation's OpenAPI **response**
  schema. Optional `status` / `contentType` / `required`. Needs a spec supplied to the run
  (`truspec run --spec` or `truspec contract`); a spec-less run skips it (passes). With
  `run --spec`, every spec-linked request is validated automatically.

### GraphQL body

```yaml
body:
  type: graphql
  query: "query($id: ID!) { user(id: $id) { name } }"
  variables: { id: "{{userId}}" }
```

Sent as a POST with a JSON `{ query, variables }` body.

### Capture & chaining

`capture` saves response values into variables for *later* requests in the same run.
Requests run in `order` (then path), so a login can capture a token the next request uses:

```yaml
# 01-login.tspec.yaml  →  order: 1,  capture: { token: "$.access_token" }
# 02-call.tspec.yaml   →  order: 2,  auth: { type: bearer, token: "{{token}}" }
```

A capture source is a jsonpath string, or `{ jsonpath }` / `{ header }` / `{ status: true }`.

### Pre-request script (advanced)

Runs **before** the request is resolved, to compute values it then interpolates (dynamic
timestamps/nonces, request signing, derived headers). Prefer declarative fields; reach for a
script only when substitution can't express it.

```yaml
script:
  pre: |
    tr.set("nonce", tr.uuid())
    tr.set("ts", new Date().toISOString())
    tr.set("sig", tr.hmac("sha256", tr.vars.apiSecret, tr.vars.ts + tr.vars.nonce))
headers:
  X-Nonce: "{{nonce}}"
  X-Signature: "{{sig}}"
```

Node vm context with a `tr` API (no response yet): `tr.vars` (read), `tr.set(name, value)`
(set a variable used by this request), `tr.uuid()`, `tr.base64(s)`,
`tr.hmac(algo, key, data, enc?)` (`enc` = `"hex"` default | `"base64"`), `tr.env(name)`.
`console.log`/`.warn`/`.error` work in both phases; the lines are collected into the result as
`scriptLogs` (never written to stdout — the MCP server speaks JSON-RPC there) and printed under the
request in the run report.
A script error fails the request without sending it. It sets *variables* (not the request
object directly), so build any computed body/header value as a variable and reference it.

### Post-response script (advanced)

```yaml
script:
  post: |
    tr.set("token", tr.response.json.access_token)
    tr.expect(tr.response.status === 200, "logged in")
```

Runs in a Node vm context exposing `tr.response` ({ status, headers, bodyText, json }),
`tr.set(name, value)`, `tr.expect(cond, msg)`, and `tr.vars`. **Neither script is a security
sandbox** — a script can reach the host realm and has the same access as the `truspec` process
itself (every environment variable, every readable file); `truspec lint` flags requests that carry
one (`script-runs-unsandboxed`) — scripts are authored in your collection; only run collections you trust.

### Environment (`environments/<name>.env.yaml`)

```yaml
tspec: "0.1"
name: local
variables:
  baseUrl: "http://localhost:4000"
  petId: "1"
secrets:                # NAMES only — values come from OS env or a project .env, never stored here
  - token
```

A `.env` file at the workspace root is also loaded for secret resolution (real OS env vars win).

## Behavior contracts

A behavior contract is `<request>.behavior.yaml`, **next to** `<request>.tspec.yaml`. It records the
response's status, content type, and the *shape* of the body (types and formats, not values). The
full spec is `docs/behavior-format.md`; the JSON Schema is `packages/core/schema/behavior.schema.json`.

```
truspec record <dir> --env <name>     write contracts for requests that have none (never overwrites)
truspec verify <dir> --env <name>     compare behavior with the contracts   exit 0 match · 1 changed · 2 could not tell
truspec diff <dir> --env <name>       the same comparison as a PR comment (Markdown)
truspec status <dir>                  what is under contract; sends no request
truspec approve <dir> --request <file> --reason "<why>"     HUMAN ONLY
truspec ratify --base <ref> --author <login> --approvals <a,b>     CI: was every contract change approved by a non-author?
```

### Rules for agents (hard)

1. **Never edit, delete, regenerate, or `--force` a `*.behavior.yaml`** to make `verify` pass. Do not
   add `level: ignore`, loosen a path, or re-record. A contract the author can change in the same
   pull request is not a contract.
2. **Never weaken, delete, or skip an assertion** to get a green run.
3. **Never run `truspec approve`**, and never pass `--allow-automated`. Approving is a human's
   decision. There is deliberately no MCP tool for it.
4. After any change to the API, run `truspec verify` (or `truspec_verify`). **Exit `1` means stop:**
   run `truspec diff`, show it to the human, say whether the change was intended, and let them decide.
   **Exit `2` is neither a pass nor a change**: report it (the API was unreachable, a variable was
   unset, or a contract file is invalid).
5. New endpoint: write the request file, then `truspec record`. That adds a contract; it never
   rewrites one. Tell the human a contract was added.
6. Keep secrets out of everything: reference them by name. Contracts refuse to be written if they
   hold something credential-shaped. If you are told to keep requests inside a boundary, honor
   `--allow-host`, `--read-only` and `--audit-log` (or `TRUSPEC_ALLOW_HOSTS`, `TRUSPEC_READ_ONLY`,
   `TRUSPEC_AUDIT_LOG`).

### Contract rules for authors of this repo

- A contract holds **no response values** by default; only `--strict` or `level: exact` pin any, and
  anything secret-shaped is refused (`packages/core/src/behavior/scrub.ts`). The finished file is
  scanned before it is written. Keep it that way.
- The comparison (`compareBehavior`) must stay **deterministic and local**: no model, no clock, no
  network. Same inputs, same list of changes in the same order, with stable change ids.
- Exit codes are a contract: `0` match, `1` changed (including unrecorded, orphaned, failed
  assertions), `2` infrastructure. Never turn an infrastructure error into `1`.
- `tspecBehavior` is versioned and strict. Any change to the format bumps it and ships a migration.
- The example contracts under `examples/` are generated by `node scripts/record-examples.mjs` and
  checked by `packages/core/test/behavior-examples.test.ts` and CI. Re-record after a format change.

## Conventions (hard rules)

- **Validate before writing.** Use `parse.request.serialize(value)` from `@truspec/core`
  (it validates against the schema and throws on invalid input). Never write a file that
  doesn't parse.
- **Unknown keys are rejected** (`.strict()`) so typos surface immediately.
- **Never inline secrets** into request or environment files. Reference them by name.
- **Keep diffs clean.** One request per file; stable key order; no line-wrapping.
- **Version the schema.** Any breaking change bumps `SCHEMA_VERSION` and ships a migration.

## Working in this repo

- Node ≥ 22, pnpm. `pnpm test` (vitest), `pnpm build` (tsup), `pnpm gen:schema`.
- Write tests alongside each module. Prefer declarative assertions over JS (no JS sandbox in v0).
- Don't add anything from the deferred list (dashboards, flow builders, mandatory cloud,
  exotic protocols) without an explicit human decision.
- The web UI, desktop app and VS Code extension are in maintenance mode: fix bugs, do not add
  features. New work goes into the behavior-contract workflow.
- Docs are tested: every `truspec <command> --flag` in `docs/*.md`, `README.md` and this file must be
  a real invocation (`packages/cli/test/documented-flags.test.ts`).
