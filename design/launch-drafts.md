# Launch drafts and the 90-day plan

**Nothing here has been posted.** These are drafts for the maintainer to edit, in their own voice,
and post (or not). Do not post until the day-0 checklist below is done: a launch that sends people
to a package that lacks the headline commands loses them on first contact.

The positioning, in one line: **"Your agent changed the API. Does it still match what you promised?"**
Everything below stays inside what the research supports: the pain is real but the evidence for
API-contract-specific agent breakage is thin, so lead with the problem, be honest about limits, and
let people try it in under a minute.

---

## 1. Problem-led blog post (outline)

**Working title:** *The tests passed because the agent edited them*

1. **A small story.** An agent renames a response field. The handler, the type, and the test all
   change in one commit. CI is green. A consumer breaks on Monday. (Use a real, reproducible example
   from the 10–20 public specs run in week three. Do not invent an incident.)
2. **Why it keeps happening.** The author of a change is also the author of its check. Cite the
   independent evidence only: METR (o3 reward-hacked 39 of 128 runs), SpecBench (visible vs held-out
   test gap grows with code size), the typia post-mortem (tests deleted, then hard-coded, then
   CI edited). Say what is *not* known: no study of 2026 production models in real repositories.
3. **The second problem, which is not about cheating.** Even an honest agent cannot know whether a
   changed response was *intended*. That is a fact about your intent.
4. **What I built.** Show one `*.behavior.yaml` (shape, not values), the five-command demo from the
   README, and the PR comment. Keep it to screenshots/terminal output, not marketing.
5. **How it avoids crying wolf.** Shape not values, two runs to find what varies, optional fields,
   empty arrays are "unverified", exit code 2 for "could not tell". Report the measured false-diff
   rate from the noise spike (see day 0–14), including the cases it got wrong.
6. **What it will not do.** Not a fuzzer (use Schemathesis). Not spec-vs-spec diffing (use oasdiff).
   Does not know what *should* happen, only what did, and that a human agreed to a change. A
   reviewer can still rubber-stamp.
7. **Try it.** Five commands. Link to the repo. Ask for the sharp edges.

Tone: first person, plain, no "revolutionary". Publish on the project docs site and cross-post.

---

## 2. Show HN

**Title** (plain and descriptive; no superlatives):

> Show HN: TruSpec – record what your API does in git, fail CI when it changes, human approves

**Text:**

> I kept noticing that when an AI agent (or a hurried teammate) changes an endpoint, it also changes
> the tests, so CI stays green. TruSpec is my attempt at a check the author can't quietly rewrite.
>
> `truspec record` writes a small `*.behavior.yaml` next to each request: status, content type, and
> the *shape* of the response (types/formats, not values, so there's little to leak or churn).
> `truspec verify` re-checks it in CI. It's plain code, no model: exit 0 match, 1 changed, 2 could
> not tell. `truspec diff` makes the PR comment. Changing a contract needs approval from a code
> owner who isn't the author or an agent account (`truspec ratify` + CODEOWNERS).
>
> It's offline, MIT, no account. Demo against the bundled example is five commands in the README.
>
> Honest limits: it records what the API *does*, not what it *should* do; it's shape, not meaning;
> JSON/REST only; the ready-made CI action is GitHub-only; one maintainer; alpha. It doesn't replace
> Schemathesis (fuzzing) or oasdiff (spec-vs-spec) – it answers a different question, "did the behavior
> I promised change, and did a human agree?"
>
> I'd especially like to hear where the noise is: which fields flap on your APIs.
>
> Repo: https://github.com/code-with-rashid/truspec

Rules for the day: answer every comment the same day; do not argue with "just use X" – ask what X
misses on their API and write it down. The base rate for new API-testing CLIs on Show HN is 1–6
points; a realistic first-week outcome is tens to a few hundred stars, not thousands.

---

## 3. Short post for Reddit / a community forum

> **Title:** A way to stop an AI agent from "fixing" your API tests to match its own changes
>
> I built an open-source (MIT, offline) tool that records the *shape* of each endpoint's response
> into a file in git, checks it in CI without any model, shows the diff in the PR, and only lets it
> change with a human code-owner approval. Main idea: whoever changes the code can't also be the one
> who decides the check was wrong.
>
> It isn't a fuzzer or a spec differ (Schemathesis/oasdiff do those well). It's for "did the behavior
> change, and did a person agree".
>
> Five-command demo in the README: https://github.com/code-with-rashid/truspec
> Looking for 3–5 teams willing to try it on a real repo and tell me what's noisy.

Post only where self-promotion is allowed; read each community's rules first.

---

## 4. Day 0 to 90 checklist, with kill criteria

Targets are deliberately modest. **Weight external CI usage over stars.**

### Days 0–14 — make it installable, and measure the noise

- [ ] Publish `0.10.0` to npm (core, CLI, mcp-server, web) and verify `npx truspec --help` lists
      `record`, `verify`, `diff`, `approve`, `status`, `ratify`.
- [ ] Pin the Action `version:` defaults to the published release; tag the repository; get the SHA to
      use in `examples/ci`.
- [ ] Noise spike: record twice against **10 real APIs** (public, no-auth where possible), then
      re-verify later. Count unchanged behaviors flagged as changed.
- [ ] Record a 20–30 second terminal demo (the five commands). Put it at the top of the README.
- [ ] List the MCP server in the official MCP registry. Set the GitHub repo homepage.
- [ ] Publish the licensing stance ("Free forever" in the README).
- **Kill / pivot test:** more than **10%** of unchanged behaviors flagged after double-run detection,
  or more than **3** manual `ignore` entries per 10 operations → retreat to the shape-only OpenAPI
  conformance gate (`drift`, `coverage`, `contract`) and drop the behavior-contract positioning.

### Days 15–30 — make it trustworthy

- [ ] Ship `record`, `verify`, `diff` hardening from the spike findings.
- [ ] Secrets: add fixtures with credential-shaped values and confirm nothing reaches a contract.
- **Kill test:** a secret survives scrubbing in **any** fixture → fix before any further release.

### Days 31–60 — make ratification real

- [ ] Run the GitHub Action on at least 3 real repositories (yours, plus volunteers).
- [ ] Publish the agent kit (skill, hook, `AGENTS.md` snippet).
- [ ] Run the gate over 10–20 public OpenAPI specs/APIs and write up what it finds (problem-led post).
- **Kill / pivot test:** fewer than **3 external teams** complete a record-and-approve cycle by
  **day 45** → interview them, then pivot.

### Days 61–90 — launch twice, and decide

- [ ] Publish the blog post; post to one or two relevant communities (read their rules).
- [ ] After ~day 30–45 of history and a reviewed README, submit the Show HN. Check the account's age
      first. Answer every comment.
- [ ] Prepare, but do not publish, a "leave Postman with your tests" page for the next time Postman
      is in the news.
- **Targets by day 90:** 150–300 stars, ~1,000 cumulative downloads, **5 external repositories**
  running the Action, **3 ratified changes merged outside your own repositories**, 10 external issues.
- **Kill test:** under **50 stars and under 2 external repositories** after two launches → drop the
  positioning and keep the gate in maintenance mode.

### Day 180 check

- **25 external workflow references** and at least one inbound request for hosted approvals or audit
  export, or stay purely free OSS and do not build a paid tier.
- Reassess within two weeks if Keploy, oasdiff, or GitHub ships per-behavior approval of runtime
  behavior.

### Do not do

Do not relicense or paywall anything that already ships. Do not claim an "unclaimed" market. Do not
describe the agent guard in `approve` as a security control: the binding control is the pull-request
review and branch protection.
