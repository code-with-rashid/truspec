# Behavior file format

This page specifies `*.behavior.yaml`, version **`"1"`**. It is written so another tool can read
and write these files without TruSpec. The format is open (MIT), versioned, and published as a JSON
Schema at [`packages/core/schema/behavior.schema.json`](https://github.com/code-with-rashid/truspec/blob/main/packages/core/schema/behavior.schema.json).
The Zod schema in `packages/core/src/behavior/schema.ts` is the source of truth; the JSON Schema is
generated from it.

For what the files are *for*, read [Behavior contracts](./behavior-contract.md) first.

---

## File naming

One contract per request, in the same folder, with the same name:

```
api/get-pet.tspec.yaml         the request
api/get-pet.behavior.yaml      its behavior contract
```

A contract with no request beside it is **orphaned**, and verification reports it. A request with
no contract is **unrecorded**.

Because the name ends in `.behavior.yaml`, a single `CODEOWNERS` line (`*.behavior.yaml @owners`)
covers every contract in the repository.

---

## Top level

All objects are **strict**: an unknown key is an error, so a typo surfaces immediately.

| Key | Type | Required | Meaning |
|---|---|---|---|
| `tspecBehavior` | `"1"` | yes | Format version. The only accepted value today. |
| `request` | string | yes | The request file this contract belongs to, relative to the contract (its file name). |
| `operation` | string | no | `METHOD /path` of the linked OpenAPI operation, copied from the request's `spec.operation` (or `operationId`). Informational. |
| `runs` | integer ≥ 1 | yes | How many observations the contract was inferred from. |
| `response` | object | yes | The recorded behavior. See below. |
| `ratified` | array | no | Human decisions that changed this contract. See below. |

### `response`

| Key | Type | Meaning |
|---|---|---|
| `status` | integer | The HTTP status. Always compared exactly. |
| `contentType` | string | The media type only (`application/json`), never the charset or boundary. Omitted when it varied between runs. |
| `kind` | `json` \| `text` \| `empty` \| `binary` | How the body is treated. A change of kind is itself a change. |
| `headers` | map of string → string | Extra headers pinned by **lower-case name**, compared exactly. Opt-in (`record --header`): headers are noisy. |
| `body` | map of path → rule | Rules for a JSON body. Present only when `kind` is `json`. |
| `bodySha256` | string | SHA-256 of a text body. Recorded only with `record --strict`. |

---

## Body paths

Keys of `body` are paths into the JSON document. They use a deliberately small syntax:

| Path | Means |
|---|---|
| `$` | the document root |
| `$.name` | the member `name` of an object |
| `$["a-b"]` | a member whose name is not a plain identifier (`[A-Za-z_][A-Za-z0-9_]*`), JSON-quoted |
| `$.items[]` | **every element** of the array `items`. One rule covers all elements. |
| `$.items[].id` | the member `id` of every element |

Paths are written **parents before children**, with sibling keys in alphabetical order, so the same
API always serialises to the same bytes. Order carries no meaning when reading.

Limits, so a hostile or huge response cannot blow up a contract: depth 24, 5,000 paths per body,
and an object with more than 200 distinct keys is recorded as an opaque `object` (it is treated as
a dictionary keyed by data, not as a record).

---

## Rules

Each path maps to a rule. Rules are written in flow style, one per line, so a changed rule is a
one-line diff.

| Key | Type | Meaning |
|---|---|---|
| `type` | JSON type, or a list of two or more | `null`, `boolean`, `integer`, `number`, `string`, `object`, `array`. A list means "any of these"; `["null", string]` is a nullable string. **Quote `"null"`**: an unquoted `null` is YAML's null value, not the type name. `integer` is accepted where `number` is recorded. |
| `format` | string | A recognised string format: `uuid`, `date-time`, `date`, `email`, `uri`. |
| `level` | `type` \| `format` \| `exact` \| `ignore` | How strictly to compare. When absent: `format` if `format` is set, otherwise `type`. |
| `value` | any | The pinned value, for `level: exact`. |
| `optional` | `true` | The key was missing from at least one object when recorded. Its absence is not a change. |

### Levels

- **`type`**: the observed value must have a type the rule allows.
- **`format`**: the type must match, and every observed string must match `format`.
- **`exact`**: the type must match and every observed value must equal `value` (JSON equality).
- **`ignore`**: the path and everything beneath it is not compared, and new children under it are not
  reported.

### What is compared

Given a contract and one response, a reader reports:

1. `status` differs → **status-changed**.
2. `contentType` is set and the response's media type differs → **content-type-changed**.
3. A pinned header differs or is absent → **header-changed**.
4. The body `kind` differs → **body-kind-changed**, and the body is not examined further.
5. For `kind: text` with `bodySha256`: the digest differs → **body-hash-changed**.
6. For `kind: json`, each rule in `body` (skipping `ignore` subtrees):
   - path absent, not `optional`, array not empty → **field-removed** (once, not once per descendant);
   - path present with a type the rule does not allow → **type-changed**;
   - `level: format` and a string does not match → **format-changed**;
   - `level: exact` and a value differs → **value-changed**;
   - rule is not `optional` but the key is missing from some objects → **became-optional**.
7. A path in the response that no rule covers → **field-added** (reported once for the topmost new
   path).

Paths beneath an array that was present but empty give no evidence and are reported as
*unverified*, not as removed.

---

## `ratified`

Each time a human accepts a change with `truspec approve` (or re-baselines with
`record --force`), an entry is appended:

```yaml
ratified:
  - id: 3f9a1c2d+8b7e0a11
    by: Dana Lee
    at: "2026-02-03T10:15:00.000Z"
    reason: owner moved to /owners
    changes:
      - $.owner is no longer present
```

| Key | Meaning |
|---|---|
| `id` | The change ids ratified, joined with `+`, or `re-record`. |
| `by` | Who approved: `--by`, else `TRUSPEC_APPROVER`, else git's `user.name`, else the OS user. |
| `at` | ISO 8601 timestamp, as a string. TruSpec writes it unquoted; a YAML 1.1 parser may read it as a timestamp, which is fine. |
| `reason` | Why. Required. |
| `changes` | Human-readable descriptions of what was accepted. |

Only the most recent **20** entries are kept; git history holds the rest. The entry documents the
decision in the same diff as the change. The *binding* approval is the pull-request review, not this
field.

---

## A complete example

```yaml
# api/get-pet.behavior.yaml
tspecBehavior: "1"
request: get-pet.tspec.yaml
operation: GET /pets/{id}
runs: 2
response:
  status: 200
  contentType: application/json
  kind: json
  headers:
    x-api-version: "2"
  body:
    $: { type: object }
    $.created: { type: string, format: date-time, level: format }
    $.id: { type: string, format: uuid, level: format }
    $.kind: { type: string, level: exact, value: pet }
    $.name: { type: string }
    $.nickname: { type: ["null", string], optional: true }
    $.owner: { type: object }
    $.owner.email: { type: string, format: email, level: format }
    $.tags: { type: array }
    $.tags[]: { type: string }
    $.trace: { type: string, level: ignore }
ratified:
  - id: 3f9a1c2d
    by: Dana Lee
    at: "2026-02-03T10:15:00.000Z"
    reason: added nickname
    changes:
      - $.nickname is new
```

---

## What is never stored

By default a contract holds **no response values at all**, only types and formats. Values appear
only when you opt in: `level: exact` (or `record --strict`) and pinned headers. Even then, a value
that looks like a credential is refused, and the finished file is scanned before it is written. See
[Secrets never reach git](./behavior-contract.md#secrets-never-reach-git).

---

## Compatibility promise

- A file with `tspecBehavior: "1"` stays valid and keeps its meaning for every TruSpec 1.x release
  and for as long as releases that write version 2 exist. A reader never silently reinterprets a
  version it knows.
- Version `"1"` is **strict**, so adding a key is a new version, not a quiet extension. A breaking
  change bumps `tspecBehavior`, ships with a migration, and is announced in the
  [changelog](https://github.com/code-with-rashid/truspec/blob/main/CHANGELOG.md).
- A reader that meets a version it does not know must refuse the file, not guess.
- The path syntax, the four levels, and the change kinds above are part of the format.

TruSpec is alpha software (see the project [status](https://github.com/code-with-rashid/truspec#status--roadmap)),
so read this promise as intent that the project will be held to, not a track record.

---

## Writing a compatible tool

1. Parse with a YAML 1.2 parser. Reject unknown keys and any `tspecBehavior` you do not implement.
2. Treat `body` as an unordered map.
3. Compare as in [What is compared](#what-is-compared). Two readers given the same contract and
   response must produce the same list of changes.
4. When writing, keep keys sorted as described, quote keys with `$["…"]` when needed, and never
   write a value that looks like a credential.
