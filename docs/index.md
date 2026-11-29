---
# https://vitepress.dev/reference/default-theme-home-page
layout: home

hero:
  name: TruSpec
  text: Your agent changed the API. Does it still match what you promised?
  tagline: TruSpec records what your API actually does into small plain-text files in git, re-checks them deterministically in CI with no model in the loop, and lets a change merge only when a human other than the author approves it. Offline, MIT, no account.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: Behavior contracts
      link: /behavior-contract
    - theme: alt
      text: Core concepts
      link: /concepts
    - theme: alt
      text: View on GitHub
      link: https://github.com/code-with-rashid/truspec

features:
  - icon: 🔒
    title: The author is never the judge
    details: A behavior contract is a file in git. Changing it is a visible diff, and it merges only with approval from a code owner who is not the author and not an agent.
  - icon: ⚙️
    title: Deterministic, no model in the loop
    details: "truspec verify is plain code. Same inputs, same answer. Exit 0 matches, 1 changed, 2 could not tell, so a flaky network never looks like a changed API."
  - icon: 📦
    title: Local-first & offline
    details: Plain-text YAML that diffs cleanly in Git. No account, no cloud. Free forever (MIT), including the CLI, Action, reporters, MCP server and file format.
  - icon: 🎯
    title: Spec checks included
    details: Drift, coverage and response-contract validation against your OpenAPI spec, plus an offline mock, a request runner, and importers for Postman, Bruno, Insomnia, curl and HAR.
---
