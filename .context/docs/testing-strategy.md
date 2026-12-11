---
type: doc
name: testing-strategy
description: Test layout, fake ports instead of network mocks, fixtures of real .context bases, coverage
category: testing
generated: 2026-11-24
status: filled
scaffoldVersion: "2.0.0"
---

# Testing strategy

## Testing Strategy

The core is tested through its ports with in-memory fakes, never with network mocks: a fake board, a
fake repository host, a fake agent provider and a fake clock. That keeps every stage rule, guard rail
and policy condition testable in milliseconds and makes concurrency cases (two runners, a run that
dies) ordinary tests.

## Test Types

| Project | Files | What it covers |
| --- | --- | --- |
| `unit` | `packages/*/test/**/*.test.ts` | Domain rules, `tick()` with fake ports, config parsing, adapters against recorded payloads |
| `tooling` | `eslint-rules/**/*.test.mjs`, `scripts/**/*.test.mjs` | The local ESLint rules (RuleTester) and the agent-surface scripts |

The test doubles live in `packages/testing` and are imported as `@boardwright/testing`: `scenario()` wires
fakes of every port around one triggered issue, and `GitHubReplay` is a `fetch` for Octokit that answers
from canned routes and records every request. A request no route matches fails with its method and
path, so a missing fixture is never mistaken for a 404.

End-to-end runs against a real board and a sandbox repository are manual checks listed in the pull
request of each phase (#5–#8), not CI jobs: they need tokens and an agent.

The fakes accept whatever the code sends, so they cannot catch an input the real Claude Code CLI
rejects. The first real run (#41) found one: the report schemas declared a JSON Schema draft the CLI
does not know (#42). When the provider hands the SDK something the CLI validates, test it the way the
CLI does, as `report-schemas.test.ts` compiles the schemas with a draft-07 validator.

## Conventions

- **Files mirror the code**: the test of `packages/<package>/src/<path>/<module>.ts` is
  `packages/<package>/test/<module>.test.ts` (`src/application/tick.ts` → `test/tick.test.ts`); a test
  that covers one behaviour across modules is named after the behaviour (`github/test/merge.test.ts`).
  A local ESLint rule or a script keeps its test next to it as `<name>.test.mjs`.
- A test names the behaviour, not the method: `it('leaves the item alone on the next tick: it is no
  longer in Ready')`. The `describe` names the unit and the case (`tick: the happy path`).
- **Arrange, act, assert**: three blocks separated by a blank line, one act per test, and one reason
  to fail.
- **Fakes over mocks.** Every port has an in-memory fake in `packages/testing/src/fakes.ts`
  (`FakeBoard`, `FakeRepoHost`, `FakeWorkspaces`, `FakeAgent`, `FakeContext`, `FakeMerger`,
  `MemoryLogger`), reused by every test of that port; the GitHub adapters run against `GitHubReplay`
  (`packages/testing/src/github-replay.ts`) instead of a mocked Octokit. A fake records what was done
  (`board.moves`, `repoHost.bodies(issue)`), so a test asserts on the result, not on calls. `vi.fn`
  and `vi.mock` are not used.
- **A catalogue of builders.** Test data comes from the named builders of `@boardwright/testing`, each
  with valid defaults, so a test states only what it is about: `scenario()` wires a fake of every port
  around one triggered issue, `baseConfig(overrides)` is a valid pipeline config, `ISSUE` is the
  triggered issue, `firstStage(config)` its first stage, and `SequentialRunIds` gives predictable run
  ids. A test file adds a local builder (`request()`, `events()`) only for data no other file needs.
- Time is injected through the `Clock` port, never read from the system in the core; tests move a
  `FakeClock` with `advance(ms)`, never sleep.
- **Limits that keep the suite fast and deterministic**: a unit test has no network (Octokit gets
  `GitHubReplay` as its `fetch`, and a request no route matches fails), no disk outside a temporary
  directory it creates with `mkdtemp` and removes, and no random source it does not control (run ids
  come from `SequentialRunIds`). A timeout under test is a short `timeoutMs` handed to the code, not a
  wait in the test.

## Running Tests

```bash
npm test                # everything
npm run test:unit       # one project
npm run test:coverage   # with the 80% gate, as CI runs it
```

## Quality Gates

- 80% on statements, branches, functions and lines over `packages/*/src` (`vitest.config.ts`).
- A change to a stage rule, a guard rail or the merge policy comes with a test that fails without it.
- Merge-policy conditions are table tests: one row per condition, each failing on its own.

## Fixtures

- GitHub payloads in the shape the real API returned when the adapters were run read-only against a
  real board (`packages/github/test`), with ids and logins replaced.
- Copies of real `.context` bases (agents and skills with their `phases` front matter) to test how a
  stage's prompt is assembled, plus a repository without `.context` for the plain fallback.

## Troubleshooting

- A test that depends on time uses the fake `Clock`, never `Date.now()`; wall clocks can move
  backwards on WSL2.
