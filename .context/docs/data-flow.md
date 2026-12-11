---
type: doc
name: data-flow
description: An issue from Ready to Done: events, ticks, the run marker, the agent session and the pull request
category: architecture
generated: 2026-11-24
status: filled
scaffoldVersion: "2.0.0"
---

# Data flow

## Data Flow & Integrations

The flow below is the target of phases 3–6. Each arrow is one action of `tick()`.

```
issue labelled `boardwright:agent` (by someone with triage)
  └─ board: Ready
       └─ tick: claim → marker comment (stage=implement, attempt=1) → Status In Progress
            └─ worktree agent/issue-N → AgentProvider session (playbook + skills of phase E)
                 └─ local gate → diff checked against the path denylist → push → pull request "Closes #N", assigned to the issue's assignees
                      └─ board: In review (built-in "pull request linked" workflow)
                           ├─ tick: review → a review that only comments, verdict marked for the head commit
                           ├─ tick: address-feedback → fix commits (≤ maxAttempts)
                           └─ tick: merge (opt-in) → policy passes → native auto-merge
                                └─ board: Done (built-in "item closed" workflow)
```

## Integrations

| System | Through | Used for |
| --- | --- | --- |
| GitHub Projects v2 | GraphQL (`packages/github`) | Status field and options, items, Track |
| GitHub issues and pull requests | REST/GraphQL (`packages/github`) | Markers, comments, review threads, checks, auto-merge |
| Git | CLI (`WorkspacePort`) | One worktree per run, branch `agent/issue-N` |
| Claude Agent SDK | `packages/agent-claude` | The agent session of a stage |
| dotcontext MCP | `ContextProvider` and the agent session | Playbooks, skills per phase, harness traces and sensors |

## Events and triggers

- **Runner:** polls the board on an interval with backoff; events are not needed.
- **Action:** `issues`, `pull_request`, `pull_request_review`, `check_suite` and `schedule` each run one
  `tick()` scoped to the item the event names, or the whole board on `schedule`.

## The verify stage

When the pipeline's review approves the head of an issue's pull request, the verify stage checks that
head out, runs the config's script in the sandboxed shell and posts the result for that head on the pull
request (`<!-- boardwright:verify v=1 result=… head=… -->`). A failure is feedback: address-feedback gives
its output to the agent, whose push is a new head that is reviewed and verified again. With
`merge.require.verify`, the merge stage waits for the result and blocks on a failure.

## Failure handling

- A run that dies leaves its `started` marker; once its timeout plus a 5-minute grace has passed, the
  next tick counts it as an attempt and starts the next one, up to `maxAttempts`, then writes `gave-up`
  and moves the card to the `blocked` Status.
- A failed run goes back to the `when` Status and is retried by the next tick; a blocked or denied run
  goes to the `blocked` Status and waits for a person. When `blocked` is the stage's own `when` Status,
  the card stays and the stage skips it (`awaiting-person`) until a person adds the trigger label again.
- A refine plan that splits the issue (`split` in the agent's report, two parts or more) makes the
  pipeline open the sub-issues before it posts the plan: in order, assigned like the issue, linked with
  GitHub's sub-issues, each saying which one blocks it, none labelled. A part whose title an existing
  sub-issue already has is not opened again, so a retry finishes a split that failed half way. Implement
  skips an issue with sub-issues (`has-sub-issues`).
- Once every sub-issue is closed, the optional `conclude` stage checks the umbrella issue's criteria
  against the default branch ([ADR 0009](adr/0009-conclude-checks-an-umbrella-before-closing-it.md)). It
  is released by the trigger label on a sub-issue, skips while one is open (`sub-issues-open`), and closes
  the umbrella only when every criterion is met; gaps go to a person in a report, with suggested
  follow-ups the pipeline never opens. A new sub-issue changes the checked set, so the stage runs again
  once it closes; the same set is not checked twice (`sub-issues-checked`). Gaps park the card in
  `blocked` (default In review), and `board.followSubIssues` brings it back to In Progress when a
  sub-issue starts.
- A session the provider refuses for a usage limit ends `paused`, with the reset time in the marker
  (`until=`), and does not count as an attempt ([ADR 0008](adr/0008-a-usage-limit-pauses-the-run-instead-of-failing-it.md)).
  The card goes back to the `when` Status, the rest of the tick starts no agent session, and after the
  reset the same attempt starts again; stages without an agent go on. The daemon hands the pause to the
  next tick.
- Two runners that claim the same attempt both write `started`; each re-reads the markers and only the
  earliest claim goes on.
- A push rejected by the ruleset or the path denylist is a failed attempt, never retried with force.
- A session whose structured report cannot be read is a failed attempt. Its comment says whether the
  report was missing or which fields did not match (paths only, never values), and how the session ended
  (terminal reason, stop reason, turns); the end of the agent's final text goes only to the runner's
  standard error.
