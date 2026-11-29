---
name: truspec-behavior
description: Keep API behavior under a human-ratified contract with TruSpec. Use after any change to an API endpoint, handler, serializer or OpenAPI spec, when adding a new endpoint, or when truspec verify reports a behavior change.
---

# TruSpec behavior contracts

The contract for each endpoint lives in a `*.behavior.yaml` file next to its `*.tspec.yaml` request.
You write the code and the request files. TruSpec judges the behavior. A human ratifies changes.
You are never the judge of your own change.

## When you change an API

1. Make the change.
2. Run `truspec verify` (or the `truspec_verify` MCP tool).
   - Exit `0`: behavior is unchanged. Continue.
   - Exit `1`: behavior changed. **Stop.** Run `truspec diff` and show the human the diff, and say
     whether the change was intended. Do not try to make `verify` pass.
   - Exit `2`: TruSpec could not tell (API down, unset variable). Report it. It is not a pass and
     it is not a change.

## When you add an endpoint

1. Write the request file (`*.tspec.yaml`) and validate it.
2. Run `truspec record` on its folder. It creates a contract only for requests that have none.
3. Tell the human a new contract was recorded; it needs their review in the pull request.

## Never

- Never hand-edit or delete a `*.behavior.yaml`, add `level: ignore`, or weaken an assertion to get
  a green result.
- Never run `truspec approve` and never pass `--allow-automated`. Approval is a human decision made
  in the pull request by a code owner.
- Never edit CODEOWNERS or the CI workflow that runs TruSpec.
- Never put a credential in a request, contract or log. Reference secrets by name.

## Useful commands

- `truspec status` - what is under contract, and what is not.
- `truspec diff` - the per-behavior diff, as Markdown.
- `truspec verify --format json` - the same result for a program to read.
