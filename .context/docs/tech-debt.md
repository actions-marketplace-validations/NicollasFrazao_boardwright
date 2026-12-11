---
type: doc
name: tech-debt
description: Known gaps, with the reason they are still open
category: workflow
generated: 2026-11-24
status: filled
scaffoldVersion: "2.0.0"
---

# Technical debt

Known gaps, each with the reason it is still open and the issue that closes it.

| # | Gap | Why it is open | Closed by |
| --- | --- | --- | --- |
| TD-19 | `@anthropic-ai/sandbox-runtime` 0.0.83 depends on zod 3, which has a high advisory fixed only in zod 4 (GHSA-mrhx-c7xc-m3w5, memory use when validating oversized constrained collections). The root `overrides` gives it zod 4 in this repository (the real sandbox was checked with it), but npm ignores a dependency's `overrides`, so the published package still installs zod 3 under the runtime | The runtime only validates the config boardwright hands it, never outside input; there is no release of the runtime on zod 4 yet | — (a sandbox-runtime release on zod 4; then drop the override) |
| TD-18 | The verify stage runs only on the local runner: the Action's bundle leaves the sandbox runtime out and does not install it | The runtime ships native helpers next to its files, and whether GitHub's runners allow its namespaces is unverified (TD-14) | — |
| TD-16 | No agent gathers browser evidence (screenshots of the acceptance criteria) next to the verify stage's result | Out of #116's scope: it would only inform a person, never decide (ADR 0006) | — |
| TD-15 | A missing or unreadable `--env-file` exits with Node's code 9 (`node: <path>: not found`), not the CLI's usage code 2 | Node 24 and 26 check every `--env-file` path in `process.argv` at startup, even after the script name, before the CLI runs; the CLI's own exit 2 covers the cases that reach it, such as `--env-file` with no path | — (a Node release that stops reading `--env-file` after the script name; no Node issue is linked yet) |
| TD-14 | The Action has not run a stage end to end with a real agent, so the sandbox (on by default) is unverified on GitHub's runners: they may need `bubblewrap` and `socat`, and Ubuntu 24.04 restricts unprivileged user namespaces | It needs an agent credential stored as a repository secret, and the owner has not chosen one for CI (ADR 0004) | #8 |
| TD-13 | A Dependabot pull request that bumps a runtime dependency fails the `action` check until `dist/` is rebuilt on its branch | Rebuilding and pushing from a workflow needs a token that can write to Dependabot's branches; for now a person runs `npm run build:action` on the branch | — |
| TD-12 | `getMergeFacts` reads the first 100 changed files; a larger pull request may hide a denied path | Such a pull request is far over the default `maxChangedLines` (400) and is blocked for size first | — |
| TD-10 | `getFeedback` reads the first 100 review threads and 100 checks of a pull request | More than that is beyond what one round fixes; a person takes over | — |
| TD-3 | The ruleset's required checks list the CI job names, so renaming a job breaks merging | GitHub matches required checks by name | — (rename with the ruleset) |
