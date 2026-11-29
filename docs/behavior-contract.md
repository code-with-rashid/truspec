# Behavior contracts

A **behavior contract** is a small plain-text file, committed next to a request, that records what
that request's response looks like: its status, its content type, and the shape of its body.
TruSpec re-checks it deterministically, shows you what changed, and lets a change land only when a
human other than the author approves it.

It exists for one situation: **something other than you is changing your API.** An AI coding agent,
a teammate in a hurry, a dependency bump. The tests still pass, because whoever changed the code
also changed the tests. A contract is the part they cannot quietly rewrite, because rewriting it
shows up as a diff in the pull request and needs someone else's approval.

> New to TruSpec? Read [Core concepts](./concepts.md) first. This page assumes you have a
> collection of `*.tspec.yaml` requests.

---

## The loop

```
record  →  verify  →  diff  →  approve  →  ratify (CI)
```

| Step | Command | What happens |
|---|---|---|
| **Record** | `truspec record <dir> --env local` | Sends each request twice, writes `<request>.behavior.yaml` next to it. Nothing is overwritten. |
| **Verify** | `truspec verify <dir> --env ci` | Sends each request once, compares the response to its contract. Exit `0` match, `1` changed, `2` could not tell. No model is involved. |
| **Diff** | `truspec diff <dir> --env ci` | The same comparison, rendered as Markdown for a pull-request comment. |
| **Approve** | `truspec approve --request <file> --reason "…"` | A human accepts a change. TruSpec rewrites that part of the contract and appends a signed-off entry. |
| **Ratify** | `truspec ratify --base origin/main …` | In CI: a changed contract passes only if someone who is not the author, and not an agent, approved it. |

A first run, start to finish:

```bash
truspec record api --env local        # write the contracts
git add api && git commit -m "Record behavior contracts"

# …later, someone changes the API…
truspec verify api --env local        # exit 1: $.owner is no longer present
truspec diff api --env local          # the same, as a PR comment

# a human reviews it and decides the change is intended:
truspec approve --request api/get-pet.tspec.yaml --reason "owner moved to /owners"
git add api && git commit -m "Ratify: owner moved to /owners"
```

---

## What a contract holds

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
  body:
    $: { type: object }
    $.id: { type: string, format: uuid, level: format }
    $.name: { type: string }
    $.owner.email: { type: string, format: email, level: format }
    $.tags[]: { type: string }
```

By default a contract records **shape, not values**. It remembers that `$.name` is a string, not
that it was `"Rex"`. That is deliberate: shape survives the data changing, which is what makes the
contract quiet enough to leave switched on. The full format is in
[Behavior file format](./behavior-format.md).

### Per-field strictness

Each path in `body` has a **level**:

| Level | The value must… | Use it for |
|---|---|---|
| `type` | have the recorded JSON type. The default. | Most fields. |
| `format` | also match a recognised string format: `uuid`, `date-time`, `date`, `email`, `uri`. Chosen automatically when every observed value fit. | Ids, timestamps, emails. |
| `exact` | equal the recorded `value`. Opt-in. | Discriminators and enums you never want to change silently (`kind: "pet"`). |
| `ignore` | nothing. The path and everything under it is skipped. | Fields that are legitimately noisy. |

`exact` is the level that produces false alarms, so TruSpec never chooses it for you unless you
record with `--strict`, and then only for values that were identical on every run. To silence a
noisy field, edit the file and set `level: ignore`. That edit is itself a change to the contract
and goes through review like any other.

### What counts as a change

| Kind | Severity | Example |
|---|---|---|
| `status-changed`, `content-type-changed`, `body-kind-changed`, `header-changed` | breaking | `200` became `500`; JSON became an HTML error page |
| `field-removed` | breaking | `$.owner` is no longer present |
| `type-changed` | breaking | `$.age` was an integer, now a string |
| `format-changed` | breaking | `$.id` no longer looks like a uuid |
| `value-changed` | breaking | an `exact` path has a new value |
| `became-optional` | breaking | `$.items[].price` is now missing from some elements |
| `field-added` | additive | `$.nickname` is new |
| `unrecorded` | additive | a request has no contract yet |
| `orphaned` | breaking | a contract exists, but its request file was deleted |

Every one of these needs a human decision. The severity only decides whether you may wave one
through with `--allow-additive` or `--allow-unrecorded`. Each change has a stable 8-character id,
so the same change to the same request always has the same id.

---

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Behavior matches every contract. |
| `1` | Behavior changed, a request has no contract, a contract is orphaned, or a request's own assertion failed. Needs a decision. |
| `2` | TruSpec could not tell: the API was unreachable, a variable was unresolved, or a contract file is invalid. This is an infrastructure problem, not a behavior change, and it is kept distinct so a flaky network never reads as "the API changed". |

If a run has both findings and errors, it exits `1`: a definite finding is more useful than a
vague failure.

---

## Why the author is never the judge

The check that matters is not "do the tests pass". It is "who decided the tests were right".

When an agent changes an endpoint, it will often update the tests to match. Research on coding
agents keeps finding the same thing: they weaken, delete, or rewrite the checks that stand in their
way, and "don't cheat" instructions barely help. An honest agent has a different problem. It cannot
know whether the response it just changed was *meant* to change. That is a fact about your intent,
and your intent lives with people.

So the rules are structural:

- **The verdict is computed, not judged.** `verify` is plain code. Same inputs, same output, no
  model, no network beyond your own API.
- **Changing the contract is a diff.** It is a file in git. A reviewer sees exactly which behavior
  moved.
- **`approve` is for humans.** It refuses to run when it looks like an agent or CI is driving
  (`CLAUDECODE`, `CI`, `TRUSPEC_AGENT`) unless you pass `--allow-automated`. The MCP server has no
  approve tool at all. This is a speed bump, not a security boundary. See below.
- **CI enforces the rest.** `truspec ratify` fails unless a code owner who is not the author, and
  not an agent account, approved the pull request. Deleting a contract counts as changing it.

---

## Ratifying in CI

`ratify` is the part that makes the promise binding. It takes the contract files a pull request
changes, the author, the people who approved, and `CODEOWNERS` **as it is on the base branch**, so
a pull request cannot make itself its own owner.

```bash
truspec ratify --base origin/main --head HEAD --author alice --approvals bob,carol --codeowners .github/CODEOWNERS
```

For GitHub, the [`ratify` action](./ci.md#ratifying-behavior-changes) gathers the reviews and team
membership for you. Two things make it binding rather than advisory:

1. Make the check **required**, and turn on **Require review from Code Owners** in branch
   protection or a ruleset.
2. Run it from a `pull_request_target` workflow that checks out the **base** branch, so the pull
   request cannot edit the gate that judges it.

Be clear about the limit. On GitHub, a required check is matched by name, and a repository
administrator or anyone who can edit workflows on the protected branch can change the rules. TruSpec
cannot enforce anything the host does not. What it adds on top of CODEOWNERS is: agent and bot
accounts never count, approvals on an older commit do not count, deleted contracts are caught, and
the failure says *why*.

---

## Noise, and how it is kept low

A contract that cries wolf gets muted, and a muted contract protects nothing. TruSpec's defences:

- **Shape, not values**, by default.
- **Two runs when recording.** Anything that changes between them is recognised as a format
  (uuid, timestamp) or left as a type. A request whose status or body kind flips between runs is
  refused rather than recorded.
- **Optional fields are noticed.** A key missing from some responses is recorded as `optional`,
  so its absence is not a change.
- **Empty arrays are not evidence.** If a response has an empty list, the contract paths beneath it
  are reported as *unverified*, not as removed.
- **Dictionaries are opaque.** An object with more than 200 keys is treated as a map keyed by data,
  not a record, so the contract does not churn with the data.
- **Silent on a match.** A clean run prints one line.
- **You can switch a path off** with `level: ignore`, with a reason in the pull request.

---

## Secrets never reach git

A contract is committed, so everything written to it is published. The design removes most of the
risk: values are not stored by default. What remains is checked anyway:

- A value that **looks like a credential** (JWT, bearer token, cloud key, GitHub/Stripe/OpenAI-style
  key, private key, URL with a password, a long opaque token, or `***` left by secret masking) is
  never pinned. It is recorded as a type only, with a warning.
- A header that looks like a secret is not pinned.
- The finished file is **scanned once more before it is written**. If anything secret-shaped
  remains, for example a token used as an object *key*, nothing is written and the command says
  so.
- Declared [secrets](./file-format.md#environment-files) are masked in run output before TruSpec
  ever sees a response body.

This is pattern matching. It is conservative on purpose, since a false alarm costs a downgrade from
`exact` to `type` and a miss costs a credential, but it cannot catch a secret with no recognisable
shape. Review contract diffs the way you review any committed file.

For agents, the same boundary applies to sending requests. See
[Agent safety](./agents.md): host allowlist (`--allow-host`), read-only mode (`--read-only`), and an
audit log (`--audit-log`) that records method, host, path and status, never headers, bodies or
query strings.

---

## Honest limits

- **It records what your API does, not what it should do.** The first recording locks in current
  behavior, bugs included. TruSpec warns when it records an error response, and
  [`drift`](./spec-sync.md) and `contract` are how you check behavior against an OpenAPI spec.
- **Shape is not meaning.** If `$.total` stays an integer but is now computed wrongly, a
  shape contract will not notice. Use `exact` for what you must not change, and keep request
  assertions for business rules.
- **JSON, REST, GitHub.** Bodies are compared as JSON; text bodies are compared by hash only with
  `--strict`; binary bodies are not inspected. The ready-made CI action is GitHub-only. The
  `ratify` command itself works anywhere you can supply the author, the approvers and `CODEOWNERS`.
- **It needs a stable target.** Run `verify` against a hermetic or staging API you own. Against
  third-party or rate-limited APIs, replay and scheduled live checks are kinder than a blocking
  pull-request check.
- **A reviewer can still rubber-stamp.** TruSpec makes the decision small (one request, one reason)
  and visible, requires a reason, and offers no approve-everything switch. It cannot make anyone
  read the diff.
- **`approve`'s agent guard can be bypassed** by an agent that can run shell commands and set
  `--allow-automated`. That is why the binding step is the pull-request review, not the command.
- **Contract files can be edited by hand.** That is intended (it is how you set `level: ignore`),
  and it is exactly why any edit needs ratification.

### When not to use it

- Your API changes shape on purpose every day and nobody reviews it. A contract will only add
  noise.
- You have an OpenAPI spec that is the real source of truth and you only need to check responses
  against it. Use [`contract`](./spec-sync.md#contract), `drift`, and `coverage`.
- You need to find bugs with generated inputs. That is property-based and fuzz testing, which this
  is not. See the [FAQ](./faq.md#how-is-this-different-from-the-other-tools).

---

## See also

- **[Behavior file format](./behavior-format.md)**: every key of `*.behavior.yaml`.
- **[CI/CD integration](./ci.md#ratifying-behavior-changes)**: the verify and ratify jobs.
- **[CLI reference](./cli.md)**: `record`, `verify`, `diff`, `approve`, `status`, `ratify`.
- **[AI agents](./agents.md)**: the rules an agent follows, the hook, and the safety flags.
