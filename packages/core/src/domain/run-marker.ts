import type {
  IssueComment,
  RunEvent,
} from './pipeline.ts';

/**
 * One line of a run's history, written as a hidden comment on the issue.
 *
 * @remarks
 * The marker is the pipeline's state (ADR 0001) and a public contract: runners of different versions
 * read the same board, so the format only changes with a new version number.
 */
export interface RunMarker {
  readonly stage: string;
  readonly runId: string;
  readonly attempt: number;
  readonly event: RunEvent;

  /** For a `paused` run: when the provider takes runs again. */
  readonly until?: Date;

  /**
   * The head commit of the pull request the run worked on, for a stage whose attempts count per head (the
   * review stage): a new head starts over from attempt 1 (#161).
   */
  readonly head?: string;
}

/** A marker read back from a comment, with the time GitHub recorded it. */
export interface RecordedMarker extends RunMarker {
  readonly commentId: string;
  readonly recordedAt: Date;
}

const MARKER_VERSION = 1;

/**
 * The marker's fields, in order. `until` is optional and only follows `paused`; `head` is optional and
 * comes last. A runner older than either does not match the marker and ignores it, the same as an
 * unknown event (ADR 0008, #161).
 */
const MARKER_PATTERN = /<!-- boardwright:run v=(?<version>\d+) stage=(?<stage>[a-z-]+) run=(?<runId>[\w-]+) attempt=(?<attempt>\d+) event=(?<event>[a-z-]+)(?: until=(?<until>[\dTZ:.-]+))?(?: head=(?<head>[\da-f]{7,40}))? -->/u;

const RUN_EVENTS: ReadonlySet<string> = new Set<RunEvent>([
  'started',
  'succeeded',
  'failed',
  'blocked',
  'denied',
  'paused',
  'gave-up',
]);

function isRunEvent(value: string): value is RunEvent {
  return RUN_EVENTS.has(value);
}

/** Writes a marker as the hidden HTML comment that starts a marker comment. */
export function formatMarker(marker: RunMarker): string {
  const until = marker.until === undefined ? '' : ` until=${marker.until.toISOString()}`;
  const head = marker.head === undefined ? '' : ` head=${marker.head}`;

  return `<!-- boardwright:run v=${MARKER_VERSION} stage=${marker.stage} run=${marker.runId} attempt=${marker.attempt} event=${marker.event}${until}${head} -->`;
}

/** Reads the marker in a comment body; `undefined` when there is none or its version is unknown. */
export function parseMarker(body: string): RunMarker | undefined {
  const groups = MARKER_PATTERN.exec(body)?.groups;

  if (
    groups?.version !== String(MARKER_VERSION)
    || groups.stage === undefined
    || groups.runId === undefined
    || groups.attempt === undefined
    || groups.event === undefined
    || !isRunEvent(groups.event)
  ) {
    return undefined;
  }

  const until = groups.until === undefined ? undefined : new Date(groups.until);

  return {
    stage: groups.stage,
    runId: groups.runId,
    attempt: Number(groups.attempt),
    event: groups.event,
    ...until !== undefined && !Number.isNaN(until.getTime()) ? { until } : {},
    ...groups.head === undefined ? {} : { head: groups.head },
  };
}

/**
 * The markers of one round of a stage: those of the given head, or all of them when the stage has no
 * rounds. A marker with no head, or another head, belongs to an earlier round and does not count.
 */
export function markersOfRound(
  markers: readonly RecordedMarker[],
  head: string | undefined,
): RecordedMarker[] {
  return head === undefined ? [...markers] : markers.filter((marker) => marker.head === head);
}

/** The markers of one stage among an issue's comments, oldest first. */
export function readMarkers(
  comments: readonly IssueComment[],
  stage: string,
): RecordedMarker[] {
  const markers: RecordedMarker[] = [];

  for (const comment of comments) {
    const marker = parseMarker(comment.body);

    if (marker?.stage === stage) {
      markers.push({
        ...marker,
        commentId: comment.id,
        recordedAt: comment.createdAt,
      });
    }
  }

  return markers.sort(compareRecorded);
}

function compareRecorded(
  left: RecordedMarker,
  right: RecordedMarker,
): number {
  const byTime = left.recordedAt.getTime() - right.recordedAt.getTime();

  return byTime === 0 ? left.commentId.localeCompare(right.commentId) : byTime;
}
