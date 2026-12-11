# 0006. The verify stage runs the config's commands locally, in a sandbox, and their exit code decides

- Status: accepted; the result also goes out as a commit status since [#124](https://github.com/NicollasFrazao/boardwright/issues/124) (see "Amendment")
- Date: 2026-12-05
- Issue: [#116](https://github.com/NicollasFrazao/boardwright/issues/116)
- Relates to: [0001](./0001-github-as-the-state-store.md) (a new marker), [0003](./0003-deterministic-merge-policy.md) (a new policy condition)

## Context

A pull request reaches the merge stage after CI and the review stage, and nothing in between runs the
application. The monitoring screen (#107) passed both and a manual run with screenshots found it hard to
use (#114). A stage that starts the application and runs a check against it would catch that class of
problem before a person or the merge policy merges.

Running the application means running the pull request's code on the runner's machine, outside the agent
session and its sandbox. That code was written by an agent, so it must get no more than the agent had:
no credential, no Docker socket, no open network. None of the repositories using the pipeline has a
staging environment, and a staging deploy would put deploy credentials in the runner.

## Options

1. **Run the commands locally in Anthropic's sandbox runtime.** The same isolation the agent's shell has
   (bubblewrap and a filtering proxy on Linux), from `@anthropic-ai/sandbox-runtime`, the library under
   the Agent SDK's sandbox. Wins: no new secret, no new infrastructure, and the same denylists as the agent.
2. **Run them unsandboxed, like CI.** Loses: CI runs on a disposable machine; the local runner runs on the
   board owner's, next to the App key and the gh token.
3. **Deploy to staging and run the check against it.** Loses for now: no repository has staging, and it
   needs deploy credentials in the runner. It can come later behind the same stage contract.
4. **Let an agent decide whether the change works, with a browser.** Loses as the gate: an agent's answer
   is not repeatable (ADR 0003). It stays a possible source of evidence for a person, never the result.

## Decision

- **The stage.** `verify`, opt-in, in the In review column. It applies to a pull request whose head the
  pipeline's review approved, checks the head out in a worktree and runs one Bash script built from the
  config: `start` in the background in its own process group, a wait for `waitForPort`, `run`, then always
  `stop` and the end of the group. Every command comes from the config; a pull request never chooses one.
- **The result.** The exit code of `run`: 0 passes, anything else (a timeout included) fails. The stage
  posts it on the pull request in a comment that starts with
  `<!-- boardwright:verify v=1 result=passed|failed head=<sha> -->`, with the end of the output. Only the
  pipeline's identities' comments count. A head is verified once; a new push is a new head.
- **The sandbox.** `packages/shell` (`SandboxedShell`, the `ShellPort`) runs the script with
  `CREDENTIAL_PATHS` hidden (the list moved to the core so the agent's sandbox and this one share it),
  writes allowed only in the checkout and a scratch directory, the network limited to
  `provider.sandbox.allowedDomains` plus the local machine, and the dangerous sockets hidden when
  `allowUnixSockets` is on. The environment is a short list plus `passEnvironment`; a credential variable
  or a `BOARDWRIGHT_*` variable is never passed, even when listed.
- **The policy.** `merge.require.verify` (default `false`) makes the merge wait for a verify result on the
  head (`verify-missing`) and block on a failure (`verify-failed`).
- **The loop back.** `address-feedback` reads a failed verify comment of the head as feedback and gives
  its output to the agent.
- **The runtimes.** The npm package depends on the sandbox runtime; the Action's bundle leaves it out and
  does not install it, so `verify` runs on the local runner.

## Consequences

- A board owner can require that the application starts and passes a smoke check before anything merges,
  without a new secret or new infrastructure.
- The check is only as deterministic as the repository's command: it should install from the lockfile,
  build its own state (database, seed, clock) and not depend on outside services. Flaky checks become a
  failed head, never a retry that turns it green.
- Docker is not reachable from the sandbox, so `start` runs the application natively (`php artisan serve`,
  `npm run preview`). A repository whose application only runs in Docker cannot use the stage yet.
- The runner's machine needs bubblewrap, socat and ripgrep on Linux; `doctor` reports what is missing.
- A second public marker (`boardwright:verify v=1`) is part of the contract between runner versions.
- Debt: the agent's browser evidence is not built; the Action does not run `verify`
  ([tech-debt.md](../tech-debt.md), TD-16 and TD-18).

## Amendment (2026-12-07, #124)

The comment alone did not show among the pull request's checks, so a ruleset could not require it. After
posting the comment, the stage also sets a commit status on the verified head: context
`boardwright/verify`, state `success` or `failure`, and one line (`make e2e passed`,
`composer install (prepare) exited with 1`), as the pipeline's identity (the App needs `statuses: write`,
which `doctor` recommends when a verify stage is configured).

- The comment stays the record: it carries the output, and the merge policy and address-feedback read it,
  so older runners and a repository whose App lacks the permission keep working.
- A status that cannot be set (no permission) is reported in the run's detail and does not fail the run.
- A status is not a marker: nothing in the pipeline reads it back, so it adds nothing to the contract
  between runner versions (ADR 0001). Anyone with `statuses: write` can set a status with the same context,
  which is why the policy keeps reading the marked comment, whose author is checked.
