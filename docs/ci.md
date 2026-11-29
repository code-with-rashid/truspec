# CI/CD integration

TruSpec is built to be a build gate. Every command exits **non-zero on failure**, speaks
`--json`, and can emit **JUnit XML** — so wiring it into CI is mostly choosing which gates
you want.

The gates:

| Gate | Command | Fails the build when… |
|---|---|---|
| **Requests pass** | `truspec run` | any assertion fails. |
| **No drift** | `truspec drift` | the collection and spec have diverged. |
| **Enough coverage** | `truspec coverage --min N` | tested-operation coverage drops below `N`. |
| **Responses conform** | `truspec contract` | a response violates the spec's response schema. |
| **Behavior matches** | `truspec verify` | a response no longer matches its committed [behavior contract](./behavior-contract.md). |
| **Contract changes are ratified** | `truspec ratify` | a contract changed without approval from a code owner who is not the author. |

---

## GitHub Actions

A complete workflow that mocks the API, runs the collection, and gates on drift and
coverage:

```yaml
# .github/workflows/api.yml
name: API contract
on: [push, pull_request]

jobs:
  truspec:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22

      # Start an offline mock from the spec so tests don't need a deployed API.
      - name: Start mock
        run: npx truspec mock openapi.yaml --port 4000 &

      - name: Run requests
        run: npx truspec run ./api --env ci --reporter junit --output truspec-junit.xml
        env:
          token: ${{ secrets.API_TOKEN }}   # resolves the `token` secret in the env file

      - name: Check drift
        run: npx truspec drift --spec openapi.yaml ./api

      - name: Check coverage
        run: npx truspec coverage --spec openapi.yaml ./api --min 80

      # Validate that the mock's (or a real API's) responses match the spec's schemas.
      - name: Check contract
        run: npx truspec contract --spec openapi.yaml ./api --env ci
        env:
          token: ${{ secrets.API_TOKEN }}

      # Optional: surface results in the GitHub UI from the JUnit report.
      - name: Publish test report
        if: always()
        uses: dorny/test-reporter@v1
        with:
          name: TruSpec
          path: truspec-junit.xml
          reporter: java-junit
```

Notes:

- `npx truspec …` avoids a global install step.
- The `env:` block maps a GitHub secret to the variable name your
  [environment file declares](#secrets-in-ci). TruSpec masks resolved secret values in its
  output.
- Each gate is its own step, so a failure tells you *which* check broke.

---

## Ratifying behavior changes

[Behavior contracts](./behavior-contract.md) add two gates: `verify` (does the API still do what
the contract says?) and `ratify` (did a human other than the author approve every change to the
contract?). They are separate jobs because they must be allowed to run different things.

```yaml
# .github/workflows/behavior-contract.yml — the complete file is examples/ci/behavior-contract.yml
on:
  pull_request:                # verify: runs the pull request's own code
  pull_request_target:         # ratify: runs ONLY base-branch code
    types: [opened, synchronize, reopened, ready_for_review]
  pull_request_review:
    types: [submitted, dismissed]
```

### The `verify` job

```yaml
- uses: code-with-rashid/truspec@<full-commit-sha>
  with:
    command: verify
    dir: api
    env: ci
    format: markdown
    output: behavior-report.md
    version: "0.10.0"
```

`verify` exits `0` when behavior matches, `1` when it changed (or a request has no contract), and
`2` when it could not tell, for example because the API was unreachable. Other report formats are
`junit` and `sarif` (for GitHub code scanning); `--format json` is the machine-readable one. The
Markdown report carries a hidden marker so one sticky pull-request comment is updated rather than a
new one added on every push:

```yaml
- if: ${{ always() && github.event.pull_request.head.repo.full_name == github.repository }}
  uses: code-with-rashid/truspec/ratify@<full-commit-sha>
  with:
    mode: comment
    comment: "true"
    report-file: behavior-report.md
    version: "0.10.0"
```

### The `ratify` job

```yaml
ratify:
  if: github.event_name == 'pull_request_target' || github.event_name == 'pull_request_review'
  runs-on: ubuntu-latest
  permissions: { contents: read, pull-requests: read }
  steps:
    - uses: actions/checkout@v4
      with:
        ref: ${{ github.event.pull_request.base.sha }}   # the BASE, never the pull request
        fetch-depth: 0
        persist-credentials: false
    - uses: code-with-rashid/truspec/ratify@<full-commit-sha>
      with:
        version: "0.10.0"
        agent-logins: |
          claude-agent
```

The action collects the pull request's author and the **latest review per reviewer** (a later
"changes requested" or dismissal cancels an earlier approval, and approvals on an older commit are
dropped unless `fresh-approvals: "false"`), reads `CODEOWNERS` from the base checkout, resolves team
owners when the token can read org team membership, and then runs `truspec ratify`. It passes only
when every changed, added or deleted `*.behavior.yaml` has an approval from an eligible reviewer:
a code owner of that file when `CODEOWNERS` names one, otherwise anyone, but never the author, an
agent account, or a `[bot]`.

The same check without the action:

```bash
truspec ratify --base origin/main --head HEAD --author alice --approvals bob   --agent-login claude-agent --codeowners .github/CODEOWNERS
```

### The security model, and its limits

- **Run `ratify` from `pull_request_target`, checking out the base commit.** A `pull_request`
  workflow is read from the pull request itself, so the change being judged could edit the judge.
  A `pull_request_target` workflow comes from the base branch. **Never run request files, scripts
  or anything else from the pull request in that job.** Request `script:` blocks execute with the
  full privileges of the process. The sticky comment is therefore posted from the unprivileged
  `verify` job, using a report file, not generated in the privileged one.
- **Pin by full commit SHA, and pin `version` to an exact release.** The action refuses `latest`
  and version ranges. A gate that follows a moving tag is a gate someone else can change.
- **`CODEOWNERS` comes from the base branch.** That is what stops a pull request from naming its
  author as the owner of its own contracts. Put `CODEOWNERS`, the workflow file, and this
  configuration under the same owners (see `examples/ci/CODEOWNERS`).
- **Branch protection is what makes it binding.** Make the `verify` and `ratify` checks
  *required*, and turn on **Require review from Code Owners**. TruSpec explains and double-checks;
  GitHub enforces. A required check is matched by name, so use an organization ruleset with
  "Require workflows to pass" if you need the workflow itself to be unforgeable by someone with
  write access.
- **Fork pull requests** get a read-only token, so they cannot receive the sticky comment. `verify`
  still gates them.
- **Token permissions.** `contents: read` and `pull-requests: read` for `ratify`;
  `pull-requests: write` only on the job that comments. Resolving `@org/team` owners needs a token
  that can read org team membership. If it cannot, a team-owned contract **fails closed** with a
  message naming the team.
- **An approval is only as good as the reviewer.** TruSpec can require a human, a different human,
  and a code owner. It cannot make them read the diff.

---

## Secrets in CI

Your environment file declares secrets **by name** — never the value:

```yaml
# api/environments/ci.env.yaml
name: ci
variables:
  baseUrl: "http://localhost:4000"
secrets:
  - token
```

In CI, provide the value as an **environment variable** of the same name:

```yaml
- run: npx truspec run ./api --env ci
  env:
    token: ${{ secrets.API_TOKEN }}
```

TruSpec resolves `token` from the OS environment (a workspace `.env` is also honored, with
real OS env winning). Resolved secret values of 6+ characters are **masked with `***`** in
all reported output — human, JSON, and JUnit — so they don't leak into build logs. If a
declared secret isn't provided, the run prints a warning naming it.

---

## JUnit reports

`--reporter junit` emits a standard JUnit document — one `<testcase>` per request — that
most CI platforms render natively:

```bash
truspec run ./api --env ci --reporter junit --output truspec-junit.xml
```

Pair it with `--output` so a reporter step can pick the file up. Failed requests include
their assertion failures (and any error) as the `<failure>` message.

---

## Machine-readable output

Every reporting command supports `--json`, so you can post-process results — e.g. comment
coverage on a PR, push metrics to a dashboard, or fail on a custom condition:

```bash
truspec coverage --spec openapi.yaml ./api --json | jq '.percent'
truspec drift    --spec openapi.yaml ./api --json | jq '.added'
```

Because the exit code already encodes pass/fail, you usually don't need to parse anything —
but the JSON is there when you want detail.

---

## Other CI systems

The pattern is identical anywhere — these are just shell commands with exit codes:

```bash
# GitLab CI, CircleCI, Jenkins, etc.
npx truspec mock openapi.yaml --port 4000 &
npx truspec run ./api --env ci --reporter junit --output report.xml
npx truspec drift    --spec openapi.yaml ./api
npx truspec coverage --spec openapi.yaml ./api --min 80
npx truspec contract --spec openapi.yaml ./api --env ci
npx truspec verify ./api --env ci            # behavior contracts (exit 1 = changed, 2 = could not tell)
```

Point your platform's test-report ingestion at `report.xml`, and expose secrets as
environment variables named to match your environment file's `secrets:` list.

---

## See also

- **[CLI reference](./cli.md)** — every flag and exit code.
- **[Behavior contracts](./behavior-contract.md)**: record, verify, diff, approve, ratify.
- **[Spec sync](./spec-sync.md)** — what drift and coverage actually check.
- **[File format → Environments](./file-format.md#environment-files)** — declaring secrets.
