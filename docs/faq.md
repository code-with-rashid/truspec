# FAQ & troubleshooting

Common questions and the errors you're most likely to hit, with fixes.

---

## General

### What is TruSpec for?

Keeping an API honest while someone else changes it. A [behavior contract](./behavior-contract.md)
records what each request's response looks like, a deterministic check compares it on every pull
request, and a change to the contract needs approval from a human who is not its author. The
OpenAPI checks ([drift, coverage, contract](./spec-sync.md)), the offline mock, and the request
runner are the machinery around that. If you only want a place to send requests, a plain API
client is simpler.

### How is TruSpec different from Postman or Bruno?

Like **Bruno**, your collection is plain-text files in Git and everything works offline with no
account. Unlike a general API client, the point is the CI gate: contracts, drift, coverage, and
a human approval step, not a polished request editor. **Bruno** and **Postman** are better
clients: richer UIs, bigger ecosystems, team features. TruSpec's web UI and desktop app work but
are in maintenance mode. See [the comparison below](#how-is-this-different-from-the-other-tools).

### Do I need an account or network access?

No. TruSpec is local-first and offline — no account, ever. The only network traffic is the
HTTP requests *you* define (and an optional [`drift --live`](./spec-sync.md#probing-a-live-api---live)
probe). You can even run against a [generated mock](./mocking.md) with no real API at all.

### Do I have to have an OpenAPI spec?

No — you can author requests and run them without one. But the spec is what powers
[drift and coverage](./spec-sync.md), which is the main reason to choose TruSpec. If you
have a spec, [`truspec gen`](./spec-sync.md#scaffolding-from-a-spec) scaffolds a collection
from it in one command.

### What Node version do I need?

Node **≥ 22**. TruSpec relies on the platform `fetch` and modern streaming APIs.

### Is there a single-file binary?

A Bun-compiled, zero-install binary is on the roadmap. For now, install the `truspec`
package or use `npx truspec …`.

---

## Files & format

### "Invalid TruSpec request: …" / unknown key errors

Every file type is **strict** — unknown keys are rejected so typos surface immediately. A
common one is `assertion:` instead of `assertions:`, or a misspelled field inside an
assertion. Check the error message: it names the path and the problem. The
[file format reference](./file-format.md) lists every valid field.

### My assertion always fails even though the response looks right

Two frequent causes:

- **An assertion with no condition always fails.** `{ type: status }` with no `equals` /
  `in` / `lt` / `gte` can't pass — give it a condition.
- **`jsonpath` needs a JSON body.** If the response isn't JSON (or didn't parse), `jsonpath`
  assertions won't match. Use a [`body`](./file-format.md#assertions) assertion for
  non-JSON responses.

When several conditions are on one assertion, **all** must hold.

### "Unresolved variables: `{{baseUrl}}`"

A `{{name}}` in the request had no value. Make sure:

- you passed `--env <name>` and the variable is in that environment's `variables:`, or
- it's a declared [secret](./file-format.md#environment-files) available in your OS env /
  `.env`, or
- it was [captured](./file-format.md#chaining-with-capture) by an earlier request that runs
  *before* this one (lower `order`).

The run fails **before sending** the request and lists exactly which names were missing.

### How do I order requests so a login runs first?

Set `order:` (lower runs first; default `0`, ties broken by file path). Capture the token in
the login request and reference it downstream — see
[Chaining with capture](./file-format.md#chaining-with-capture).

---

## Secrets

### Where do secret values live?

Never in your files. The environment lists secret **names** under `secrets:`; values are
resolved at run time from a workspace `.env` file and real OS environment variables (OS
wins). See [Environments](./file-format.md#environment-files).

### "Warning: unresolved secrets (set as env vars): token"

You declared `token` in `secrets:` but no `token` value was found in your OS env or `.env`.
Provide it — e.g. `token=… truspec run …`, or in CI via an `env:` block
([CI guide](./ci.md#secrets-in-ci)). The run still proceeds, but any `{{token}}` will be
unresolved.

### Will my token leak into CI logs or `--json` output?

No — resolved secret values (6+ characters) are **masked with `***`** everywhere they could
surface: URLs, bodies, headers, captured values, and error messages, including the
percent-encoded form in query strings. (Very short secrets are skipped to avoid masking
ubiquitous substrings.)

---

## Running & CI

### What do the exit codes mean?

`0` success · `1` failure (assertions failed / drift detected / coverage below `--min` / a
runtime error) · `2` usage error (missing required arg or flag). See
[CLI → Exit codes](./cli.md#exit-codes).

### How do I produce a report CI can display?

Use `--reporter junit --output report.xml` and point your platform's test-report ingestion
at the file. See [CI → JUnit reports](./ci.md#junit-reports).

### A slow server hangs my run

Each request has a **30s default timeout**. Lower it with `--timeout <ms>`, or pass `0` to
disable. Responses are also capped (50 MB default) so a hostile/buggy server can't exhaust
memory.

---

## Spec sync

### `drift` reports an endpoint as "untracked" — why?

The operation is in your spec but no request [references it](./file-format.md#spec-link).
Either add a request with a matching `spec:` block, or run
[`truspec gen`](./spec-sync.md#scaffolding-from-a-spec) to scaffold one. This is working as
intended — it's how drift catches new endpoints that ship without a test.

### "Changed" drift — what triggers it?

A request matches a spec operation but no longer satisfies it: the spec marks a **query
parameter as required** and the request omits it, or the spec marks the **request body as
required** and the request has none. Update the request to match the tightened contract.

### Coverage says an operation is uncovered even though I have a request for it

Coverage only counts a request that **has assertions**. A request with an empty
`assertions:` list references the operation but asserts nothing, so it doesn't count. Add at
least one assertion. See [Coverage](./spec-sync.md#coverage).

### `drift --live` skipped some operations

The live probe **only sends `GET` and `HEAD`** (to stay safe against a real/production
target); mutating operations are reported as skipped, not probed. See
[Probing a live API](./spec-sync.md#probing-a-live-api---live).

---

## Mock & web UI

### The mock returns 404 for a path that's in my spec

The mock matches operations from the spec's `paths`. Check the path template matches
exactly (including parameter braces). If the path is right but the method isn't defined for it,
you'll get `405` with an `Allow` header naming the methods that are — a `404` really does mean
the path itself matched nothing.

### "Web UI not available — build it with `pnpm --filter @truspec/web build`."

You're running `truspec serve` from a source checkout where the web bundle hasn't been
built. Build it once and re-run. Installed-from-npm `truspec` bundles it. See
[Editors → Web UI](./editors.md#web-ui).

---

## Behavior contracts

### How is this different from the other tools?

Compared: Schemathesis, Specmatic, oasdiff, Keploy, Bruno, Postman, and SmartBear Drift. Short version: each of these is better at *something* TruSpec is not, and most are complementary.
What TruSpec adds is a small, committed, human-ratified record of observed behavior, checked
without a model. This table is our reading as of late 2026; check each project for its current
state.

| Tool | What it does well | Where it is better than TruSpec | What TruSpec does differently |
|---|---|---|---|
| **Schemathesis** | Property-based testing: generates inputs from your OpenAPI spec and finds crashes, schema violations and edge cases. MIT, very actively maintained. | Finding bugs you did not think of. TruSpec does not fuzz. | Checks that behavior you have already seen has not changed, and who approved the change. Run both. |
| **Specmatic** (open core) | Spec-first contract testing, with an MCP server and agent-friendly workflows. | Spec-driven testing, richer protocol support in the paid tier, more mature. | Needs no spec: the contract comes from observed behavior. Approvals live in git, not a hosted tool. |
| **oasdiff** | Compares two OpenAPI specs and reports breaking changes. Free CLI and Action; a paid tier adds hosted per-change approvals. | Spec-to-spec breaking-change detection. If your spec is the source of truth, use it. | Compares your *running API* to what was recorded, so it catches code that changed without the spec changing. |
| **Keploy** | Records real traffic into replayable tests, with noise handling. Large community. | Capturing real traffic, replay, and breadth. | Smaller and shape-first; the contract is meant to be reviewed by a person, and changes need a different person's approval. We found no approval workflow in Keploy. |
| **Bruno** (OpenAPI Sync, mock, MCP) | A very good local-first client; syncs a collection with a spec. | The client itself, the UI, the ecosystem. | Sync keeps a collection in step with a spec; it is not a record of observed behavior or an approval. We have not verified whether Bruno's sync can fail a CI run. Check before relying on either. |
| **Postman** | The most complete client and collaboration platform. Its AI features compare spec, collection and live responses. | Almost everything about being a client; team features. | Offline, open source, plain files, no credits, and the check is deterministic rather than model-driven. |
| **SmartBear Drift** (PactFlow) | Validates a live API against its OpenAPI file in CI. Commercial. | Hosted features, support, a broader contract-testing platform. | Free and open; works without a spec; the contract and its approval are in your repository. Its docs say it does not cover multi-step workflows, which a TruSpec collection can chain. |

### Can't my agent just write tests?

Yes, and it should. Writing requests and assertions is something agents do well, and TruSpec's
whole format is designed for that. The problem is not who writes the tests. It is **who decides
they are right.** When an agent changes an endpoint it can change the test to match, and research
on coding agents keeps finding that they weaken or delete the checks in their way. Even an honest
agent cannot know whether a changed response was *intended*.

A behavior contract is recorded by a deterministic tool, so the agent cannot reword it. A change to
it is a visible diff, and it merges only when a human other than the author approves it. The agent
still writes the requests. It just cannot grade its own work.

If you read every line your agents write, you may not need this. It earns its place when the
volume of change outgrows what a person can review line by line.

### Does `verify` use an AI model?

No. It sends your requests, compares the responses to the contract, and exits. Same inputs, same
result. No model, no network except your own API.

### `verify` exits `2`. What does that mean?

TruSpec could not tell. The API was unreachable, a `{{variable}}` was unresolved, or a contract
file is invalid. It is deliberately not exit `1`, so a flaky network never looks like "the API
changed". Fix the cause (the message names it) and re-run.

### `verify` reports a change I intended. What now?

Review the diff, then ratify it: `truspec approve --request <file> --reason "<why>"`. TruSpec
rewrites just that part of the contract and appends your reason. Commit the file; the pull-request
review is the approval. There is no approve-everything switch on purpose.

### A field changes on every run and `verify` keeps flagging it

Record with two or more runs (`record --runs 3`) so TruSpec sees the variation, and prefer the
default levels: `type` and `format` do not care about values. If a field is genuinely unstable, set
`level: ignore` on that path in the contract and say why in the pull request.

### `record` skipped a request

It already has a contract. `record` never overwrites one silently: replacing a contract is a
ratification, so it needs `--force --reason "…"`. To change part of a contract, use `approve`.

### Will `record` write my token into git?

No. By default a contract stores no response values, only types. Values you opt in to
(`--strict`, `level: exact`) are refused if they look like credentials, and the finished file is
scanned before it is written. See [Secrets never reach git](./behavior-contract.md#secrets-never-reach-git).

---

## Agents (MCP)

### Can an agent write a broken `.tspec.yaml`?

No — the [`create`/`update` MCP tools](./mcp.md#tools) validate against the schema and
reject unknown keys before writing, and all writes are confined to the workspace directory
the server was launched in.

### The agent says a mock is "already running"

`truspec_mock_start` runs one mock per server instance. Stop it with `truspec_mock_stop`
before starting another, or reuse the URL it returned. See [MCP → Tools](./mcp.md#tools).

---

## Still stuck?

- Re-check the relevant reference: [File format](./file-format.md) · [CLI](./cli.md) ·
  [Programmatic API](./api.md).
- Search or open an issue: <https://github.com/code-with-rashid/truspec/issues>.
