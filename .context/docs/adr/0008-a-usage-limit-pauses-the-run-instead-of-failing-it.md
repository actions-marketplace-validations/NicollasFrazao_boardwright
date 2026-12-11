# 0008. A usage limit of the agent's provider pauses the run; it is not a failed attempt

- Status: accepted
- Date: 2026-12-05
- Issue: [#131](https://github.com/NicollasFrazao/boardwright/issues/131)
- Relates to: [0001](./0001-github-as-the-state-store.md), whose run marker this extends

## Context

When the Claude subscription runs out of usage, every session ends at once with `You've hit your 5-hour
limit · resets …`. The pipeline recorded each one as a `failed` attempt, and the next tick started the
next attempt straight away. On 2026-12-05 one issue spent all three refine attempts in about a minute
and got `gave-up`, which waits for a person, although nothing was wrong with the issue. Another lost an
implement attempt the same way. A usage limit says the provider is unavailable until a known time. It
says nothing about the work.

The run marker is the pipeline's state and a contract between runner versions (ADR 0001). Whatever
records the pause must not make an older runner do something worse than it does today.

## Options

1. **Keep `failed`, and retry later.** The attempt is still spent, so a long outage still gives up.
   Rejected.
2. **Write nothing and release the claim.** The `started` marker stays without an outcome, so every
   runner waits for the stale timeout and then counts it as an attempt anyway. Rejected.
3. **A new outcome event, `paused`, with the reset time in the marker.** Chosen.
4. **Version 2 of the marker.** An older runner would ignore every new marker, `started` included, and
   could run an issue that a newer runner is working on. Worse than option 3 for old runners. Rejected.

## Decision

- **Provider (`packages/agent-claude`):** a session refused for a usage limit returns `status: 'paused'`,
  with `resumeAt` when the provider gave the time. Detection, in order:
  - the session's `rate_limit_event` with `status: 'rejected'` (`resetsAt` is in seconds);
  - an assistant message with `error: 'rate_limit'`;
  - as a fallback, the text Claude Code ends the session with ("You've hit your … limit", "out of usage
    credits").

  The reset time is the `rate_limit_event`'s `resetsAt`; when the session gives none, it is the wall time
  the refusal text names, read in the text's time zone ("resets 4:20am (America/Sao_Paulo)", or with a
  date, "resets Dec 8, 8pm (…)"), the next such instant after now (#141).

  A session that sees a rejected limit and still finishes (on overage) keeps its own result.
- **Marker:** a new event `paused`, followed by `until=<ISO time>`, still `v=1`:
  `<!-- boardwright:run v=1 stage=… run=… attempt=N event=paused until=2026-12-05T16:20:00.000Z -->`.
  Without a time from the provider, in the session or its text, `until` is 15 minutes later (`DEFAULT_PAUSE_MS`).
- **Decision (`decideRun`):** a paused run gives its attempt back:
  - before `until`, the decision is `paused`, and the tick skips the item (`provider-paused`);
  - after it, the same attempt number starts again, so a pause never brings `gave-up` closer;
  - `isClaimWinner` and the latest run ignore a paused run's claim, so the new claim of that attempt wins.
- **Card:** a paused run goes back to the `when` Status, like a failure. The comment says the provider
  hit a usage limit, that it does not count as an attempt, and when the pipeline starts it again.
- **Tick:** once a run pauses, or an item's markers show a pause still in force, no other stage starts an
  agent session in that tick. Stages without an agent (verify, and merge in `auto` mode) go on. The
  report carries `pausedUntil`.
- **Daemon (`run`):** keeps its interval, so merges go on, and hands `pausedUntil` to the next tick.

## Consequences

- A usage limit no longer spends attempts or asks a person for anything; the work resumes on its own after
  the reset.
- A runner older than this ADR does not match a marker with `paused` or `until`, so it ignores it. It sees
  a `started` marker without an outcome, waits for the stale timeout, and counts it as an attempt: the same
  as a run that died, which is what it does today.
- `once` and the Action run in a new process each time, so they learn a pause only from the markers. In a
  later tick, an item planned before the paused one can still start a session, which pauses at once and
  holds the rest. Each item loses at most one quick, uncounted run per pause.
- `RunEvent` and the status's run totals gain `paused`, and the monitoring screen shows it. The success
  rate leaves paused runs out, since they are not attempts.
