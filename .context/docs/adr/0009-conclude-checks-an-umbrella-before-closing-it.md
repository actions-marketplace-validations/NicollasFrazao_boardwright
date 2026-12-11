# 0009. A `conclude` stage checks an umbrella's scope against the default branch before closing it

- Status: accepted
- Date: 2026-12-06
- Issue: [#145](https://github.com/NicollasFrazao/boardwright/issues/145)
- Relates to: [ADR 0001](0001-github-as-the-state-store.md) (a new marker), [ADR 0008](0008-a-usage-limit-pauses-the-run-instead-of-failing-it.md) (pauses apply)

## Context

An umbrella issue is delivered by its sub-issues, one pull request each. Refine opens them (#146),
`board.followSubIssues` moves the umbrella to In Progress when one starts, and implement never takes the
umbrella itself. Nothing finishes it: when the last sub-issue closes, the umbrella stays open. Nobody
checks that its scope was delivered either, and sub-issues can all close while part of the umbrella fell
between them. E9 (eletrontech#12) showed this on 2026-12-06: six sub-issues were closed, and a check by
hand still found a v1 screen with no counterpart.

## Options

1. **Close the umbrella when its last sub-issue closes, without a check.** Cheap, but it closes exactly
   the cases this decision is about.
2. **A deterministic check of the task list only.** It sees unticked items, not unmet criteria or scope
   left out of every sub-issue.
3. **An agent stage that reads the umbrella and the default branch and reports per criterion, and a
   deterministic rule that closes only on positive evidence.** Chosen.

## Decision

- **Stage `conclude`** (config `stages: [{ id: conclude }]`):
  - `when` defaults to In Progress, where `followSubIssues` puts an umbrella;
  - `done` defaults to Done, and `blocked` to In review: every stage that starts from In review needs a
    pull request, which an umbrella never has, so nothing acts on the card while a person reads the
    report. Todo would collide with a refine stage that starts from Todo, and says "not started" of an
    umbrella that is mostly delivered;
  - context phase `V`, agent `code-reviewer`.
- **When it runs (deterministic):**
  - the issue has at least one sub-issue, and every sub-issue is closed;
  - a sub-issue carries the trigger label, added by someone with triage access. The umbrella itself
    needs no label: adding sub-issues already takes that access.
  - Otherwise the stage skips the item: `not-triggered` when no sub-issue carries the label (as when
    there is none), `sub-issues-open`, or `sub-issues-checked` (below).
- **The agent task `conclude`:** read-only, on a worktree of the default branch.
  - It is given the umbrella's body and, per sub-issue, its title, body and how it closed (completed or
    not planned).
  - It reports one entry per criterion, task-list item and "done when" line: `met`, `unmet` or `unclear`,
    each with its evidence (a file, a test, a sub-issue).
  - It also reports a suggested follow-up, with a title and a body, for each entry that is not `met`.
- **Outcome:**
  - **Every entry is `met`:** the pipeline posts the report and ticks the umbrella's task-list items that
    name a closed sub-issue. It closes the umbrella as completed, and the run event is `succeeded`, so
    the card goes to `done`.
  - **Anything else:** the pipeline posts the report with the gaps and the suggested follow-ups, and the
    run event is `blocked`, so the card goes to `blocked` for a person. The stage opens nothing itself.
    `unclear` never closes the umbrella.
- **Marker:** the report comment starts with
  `<!-- boardwright:conclude v=1 verdict=met|gaps set=<numbers> -->`, where `set` is the sorted
  sub-issue numbers joined by `+`. While the newest report found gaps and its `set` equals the current
  set of sub-issues, the stage skips the item with `sub-issues-checked`, so the same set is never checked
  twice. A new sub-issue, such as a follow-up, changes the set, and the stage runs again once it closes:
  with `board.followSubIssues`, a parent in the conclude stage's `blocked` Status counts as not started,
  so the follow-up starting brings the umbrella back to In Progress (#153).
  A report that met every criterion closed the issue; it is posted before the close, so a close that
  fails is retried by a new run. The run markers of ADR 0001 count
  the stage's attempts as for any agent stage, and a usage limit pauses it (ADR 0008).

## Consequences

- An umbrella closes only on evidence, and the report of every check stays on the issue.
- A gap costs a person's decision, not an agent run: the follow-ups are suggested, never opened.
- The check reads the default branch, not the pull requests' diffs: evidence that was merged and later
  removed is not found, which is the right answer.
- Runners older than this one ignore the `conclude` marker, as ADR 0001 asks of unknown markers.
