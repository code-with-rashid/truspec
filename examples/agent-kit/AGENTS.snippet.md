## API behavior contracts (TruSpec)

This repo records what each API endpoint is promised to do in `*.behavior.yaml` files next to the
request files (`*.tspec.yaml`). They are the contract. Follow these rules.

1. After any change that can alter an API response, run `truspec verify` (or call the
   `truspec_verify` MCP tool). Exit `0` means behavior is unchanged.
2. Exit `1` means behavior changed. **Stop.** Run `truspec diff` and show the diff to the human.
   Do not try to make it pass.
3. Exit `2` means TruSpec could not tell (the API was unreachable, a variable was unset). Say so;
   do not treat it as a pass and do not treat it as a change.
4. A new endpoint gets a request file, then `truspec record`. Recording only ever creates a
   contract for a request that has none.
5. Never hand-edit a `*.behavior.yaml`, delete one, loosen an assertion, add `level: ignore`, or
   change CODEOWNERS or the CI workflow to make a check pass.
6. Never run `truspec approve`, and never pass `--allow-automated`. Approving a behavior change is a
   decision for a human code owner, made in the pull request review.
7. Reference secrets by name in environment files. Never write a credential into a request, a
   contract, or a log.
