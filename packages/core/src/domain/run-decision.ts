import type { RecordedMarker } from './run-marker.ts';

/** What the next tick should do for one stage of one item, judged from its markers alone. */
export type RunDecision =
  | {
    readonly kind: 'start';
    readonly attempt: number;
  }
  | {
    readonly kind: 'in-flight';
    readonly runId: string;
  }
  | {
    readonly kind: 'repair';
    readonly runId: string;
  }
  | {
    readonly kind: 'give-up';
    readonly attempts: number;
  }
  | { readonly kind: 'given-up' }
  | { readonly kind: 'awaiting-person' }
  | {
    readonly kind: 'paused';
    readonly until: Date;
  };

/** The limits a decision respects. */
export interface RunLimits {
  readonly maxAttempts: number;

  /** After this long without an outcome, a started run is presumed dead and counts as failed. */
  readonly staleAfterMs: number;
}

/** Facts outside the markers that a decision needs. */
export interface RunFacts {
  readonly now: Date;

  /** Whether the result of the last successful run is still in place (for example, its pull request is open). */
  readonly isResultInPlace: boolean;

  /**
   * Set when a blocked or denied run leaves the card where the stage starts from, so nothing on the board
   * changes between ticks: the last time a person added the trigger label, which is their go-ahead.
   */
  readonly personSignal?: { readonly triggeredAt: Date | undefined };
}

interface RunSummary {
  readonly runId: string;
  readonly attempt: number;
  readonly startedAt: Date;
  readonly hasOutcome: boolean;
  readonly hasSucceeded: boolean;

  /** When the run ended blocked or denied, which asks for a person; `undefined` for any other outcome. */
  readonly needsPersonSince: Date | undefined;

  /** Whether the provider refused the run for a usage limit, which does not count as an attempt. */
  readonly wasPaused: boolean;

  /** For a paused run, when the provider takes runs again; `undefined` when the marker does not say. */
  readonly pausedUntil: Date | undefined;
}

/**
 * Decides whether a stage should start, wait, repair the board or give up.
 *
 * @remarks
 * The attempt count is the highest attempt ever started, so a run that died without an outcome still
 * counts once it is stale. Giving up is final: only a person changes the config or the markers. A run that
 * ended blocked or denied, in a stage that leaves the card where it starts from, waits for a person to add
 * the trigger label again instead of being retried on the next tick. A run the provider refused for a
 * usage limit (`paused`) waits until the marker's time and then starts the same attempt again (ADR 0008).
 */
export function decideRun(
  markers: readonly RecordedMarker[],
  facts: RunFacts,
  limits: RunLimits,
): RunDecision {
  if (markers.some((marker) => marker.event === 'gave-up')) {
    return { kind: 'given-up' };
  }

  const latest = latestRun(markers);

  if (latest === undefined) {
    return {
      kind: 'start',
      attempt: 1,
    };
  }

  if (isInFlight(
    latest,
    facts.now,
    limits.staleAfterMs,
  )) {
    return {
      kind: 'in-flight',
      runId: latest.runId,
    };
  }

  if (latest.wasPaused) {
    return latest.pausedUntil !== undefined && facts.now.getTime() < latest.pausedUntil.getTime()
      ? {
          kind: 'paused',
          until: latest.pausedUntil,
        }
      : {
          kind: 'start',
          attempt: latest.attempt,
        };
  }

  if (isAwaitingPerson(
    latest,
    facts.personSignal,
  )) {
    return { kind: 'awaiting-person' };
  }

  if (
    latest.hasSucceeded
    && facts.isResultInPlace
  ) {
    return {
      kind: 'repair',
      runId: latest.runId,
    };
  }

  if (latest.attempt >= limits.maxAttempts) {
    return {
      kind: 'give-up',
      attempts: latest.attempt,
    };
  }

  return {
    kind: 'start',
    attempt: latest.attempt + 1,
  };
}

/**
 * Whether `runId` won the claim for `attempt`: the earliest `started` marker of that attempt is its own.
 *
 * @remarks
 * Two runners can both write a `started` marker before either reads the other's. Re-reading the
 * markers after writing and keeping only the earliest claim makes exactly one of them go on. A paused run
 * gave its attempt back, so its claim no longer counts.
 */
export function isClaimWinner(
  markers: readonly RecordedMarker[],
  runId: string,
  attempt: number,
): boolean {
  const paused = pausedRunIds(markers);
  const firstClaim = markers.find((marker) => marker.event === 'started' && marker.attempt === attempt && !paused.has(marker.runId));

  return firstClaim?.runId === runId;
}

function isAwaitingPerson(
  run: RunSummary,
  signal: RunFacts['personSignal'],
): boolean {
  if (
    signal === undefined
    || run.needsPersonSince === undefined
  ) {
    return false;
  }

  return signal.triggeredAt === undefined || signal.triggeredAt.getTime() <= run.needsPersonSince.getTime();
}

function isInFlight(
  run: RunSummary,
  now: Date,
  staleAfterMs: number,
): boolean {
  return !run.hasOutcome && now.getTime() - run.startedAt.getTime() < staleAfterMs;
}

function pausedRunIds(markers: readonly RecordedMarker[]): Set<string> {
  return new Set(markers.filter((marker) => marker.event === 'paused').map((marker) => marker.runId));
}

/**
 * The run of the highest attempt. A paused run gives its attempt back, so a later claim of the same attempt
 * replaces it; between two live claims of one attempt, the earliest is the one that won.
 */
function latestRun(markers: readonly RecordedMarker[]): RunSummary | undefined {
  const paused = pausedRunIds(markers);
  let latest: RecordedMarker | undefined;

  for (const marker of markers) {
    if (
      marker.event === 'started'
      && (latest === undefined
      || marker.attempt > latest.attempt
      || (marker.attempt === latest.attempt
      && paused.has(latest.runId)))
    ) {
      latest = marker;
    }
  }

  if (latest === undefined) {
    return undefined;
  }

  const runId = latest.runId;
  const outcomes = markers.filter((marker) => marker.runId === runId && marker.event !== 'started');

  return {
    runId,
    attempt: latest.attempt,
    startedAt: latest.recordedAt,
    hasOutcome: outcomes.length > 0,
    hasSucceeded: outcomes.some((marker) => marker.event === 'succeeded'),
    needsPersonSince: outcomes.find((marker) => marker.event === 'blocked' || marker.event === 'denied')?.recordedAt,
    wasPaused: paused.has(runId),
    pausedUntil: outcomes.find((marker) => marker.event === 'paused')?.until,
  };
}
