import { isAllowedRepository } from '../domain/guard-rails.ts';
import type {
  IssueRef,
  RunEvent,
} from '../domain/pipeline.ts';
import { parseMergeMarker } from '../domain/merge-policy.ts';
import { decideRun } from '../domain/run-decision.ts';
import {
  parseMarker,
  readMarkers,
} from '../domain/run-marker.ts';
import {
  stageLimits,
  type PipelineConfig,
} from './config.ts';
import { implementBranch } from './implement-stage.ts';
import type {
  BoardItem,
  BoardPort,
  Clock,
  IssueSummary,
  PullRequest,
  RepoHostPort,
} from './ports.ts';

/** What the status reads: the board, the repository host and the time. */
export interface PipelineStatusDependencies {
  readonly config: PipelineConfig;
  readonly board: BoardPort;
  readonly repoHost: RepoHostPort;
  readonly clock: Clock;
}

/** One run event of an issue, as its marker recorded it. */
export interface RunRecord {
  readonly issue: IssueRef;
  readonly title: string;
  readonly stage: string;
  readonly attempt: number;
  readonly event: RunEvent;
  readonly recordedAt: Date;
}

/** Why an open item waits for a person, and what the pipeline said. */
export interface NeedsPerson {
  /**
   * `blocked`: the agent asked a question; `denied`: the change touched a denied path; `gave-up`: the
   * attempts ran out; `merge-held`: the merge stage will not merge the pull request's head.
   */
  readonly reason: 'blocked' | 'denied' | 'gave-up' | 'merge-held';

  /** For `merge-held`, the merge policy's failure codes (for example `denied-paths`); empty otherwise. */
  readonly codes: readonly string[];
}

/** A run that started and is not stale yet. */
export interface InFlightRun {
  readonly stage: string;
  readonly attempt: number;
  readonly startedAt: Date;

  /** When the stage's timeout ends the run. */
  readonly timeoutAt: Date;
}

/** An issue released to the pipeline: on the board, in an allowlisted repository, with the trigger label. */
export interface StatusItem {
  readonly issue: IssueRef;
  readonly title: string;
  readonly status: string | null;
  readonly isOpen: boolean;

  /** Whether a stage has a run started and not yet stale. */
  readonly isInFlight: boolean;

  /** Whether the issue is closed and its newest run event is inside the window: what `doneInWindow` counts. */
  readonly isDoneInWindow: boolean;

  /** The newest run event of any stage; `undefined` when the pipeline never ran on the issue. */
  readonly lastRun: Omit<RunRecord, 'issue' | 'title'> | undefined;

  /** The open pull request of the implement branch; only looked up for open issues. */
  readonly pullRequest: PullRequest | undefined;

  /** The run in flight, when there is one. */
  readonly inFlight: InFlightRun | undefined;

  /** Set when the open item waits for a person. */
  readonly needsPerson: NeedsPerson | undefined;
}

/** The outcomes of the runs that ended in the window. */
export interface RunTotals {
  readonly started: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly blocked: number;
  readonly denied: number;

  /** Runs the provider refused for a usage limit; they are not attempts, so the success rate leaves them out. */
  readonly paused: number;
  readonly gaveUp: number;
}

/** What the pipeline is doing and has done, read from the board and the run markers. */
export interface PipelineStatus {
  readonly generatedAt: Date;
  readonly boardTitle: string;

  /** The board's Status options in board order; the columns of the monitoring screen. */
  readonly statuses: readonly string[];
  readonly items: readonly StatusItem[];

  /**
   * The newest runs across the released issues, newest first: one record per run (an issue's stage and
   * attempt), holding that run's latest event.
   */
  readonly recentRuns: readonly RunRecord[];
  readonly counts: {
    readonly inFlight: number;

    /** Released issues closed whose newest run event is inside the window. */
    readonly doneInWindow: number;

    /** Released issues by Status; `null` Status counts under the empty name. */
    readonly byStatus: Readonly<Record<string, number>>;
    readonly runsInWindow: RunTotals;

    /** Open issues of allowlisted repositories without the trigger label. */
    readonly waitingForTrigger: number;
    readonly outsideAllowlist: number;
  };
  readonly lastRunAt: Date | undefined;

  /** The length of the window the counts cover. */
  readonly windowDays: number;
}

/** How much the status reads and returns. */
export interface PipelineStatusOptions {
  readonly windowDays: number;

  /** How many runs `recentRuns` holds; a run counts once, however many events it recorded. */
  readonly recentRunLimit: number;
}

const MS_PER_DAY = 86_400_000;

const DEFAULT_OPTIONS: PipelineStatusOptions = {
  windowDays: 7,
  recentRunLimit: 30,
};

const EVENT_TOTALS: Readonly<Record<RunEvent, keyof RunTotals>> = {
  'started': 'started',
  'succeeded': 'succeeded',
  'failed': 'failed',
  'blocked': 'blocked',
  'denied': 'denied',
  'paused': 'paused',
  'gave-up': 'gaveUp',
};

interface ReadItem {
  readonly item: StatusItem;
  readonly runs: readonly RunRecord[];
}

/**
 * Reads what the pipeline is doing and has done, for the monitoring screen; it never writes.
 *
 * @remarks
 * The runs come from the same trusted markers the stages read (the repository host drops the markers
 * of untrusted authors), so the screen and the pipeline never disagree about a run. Only released
 * issues are read one by one; the others are counted from the board alone.
 */
export async function pipelineStatus(
  dependencies: PipelineStatusDependencies,
  options: PipelineStatusOptions = DEFAULT_OPTIONS,
): Promise<PipelineStatus> {
  const {
    config,
    board,
    clock,
  } = dependencies;

  const now = clock.now();
  const windowStart = new Date(now.getTime() - options.windowDays * MS_PER_DAY);

  const [
    description,
    items,
  ] = await Promise.all([
    board.describe(),
    board.listItems(),
  ]);

  const allowed = items.filter((item) => isAllowedRepository(
    item.issue.repository,
    config.repositories,
  ));

  const summaries = await Promise.all(allowed.map((item) => summaryOf(
    dependencies,
    item,
  )));

  const released = allowed.flatMap((
    item,
    index,
  ) => {
    const summary = summaries[index];

    return summary?.labels.includes(config.trigger.label) === true ? [{
      item,
      summary,
    }] : [];
  });

  const read = await Promise.all(released.map(({
    item,
    summary,
  }) => readItem(
    dependencies,
    {
      item,
      summary,
      windowStart,
    },
  )));

  const runs = read.flatMap((entry) => entry.runs).sort((
    left,
    right,
  ) => right.recordedAt.getTime() - left.recordedAt.getTime());

  return {
    generatedAt: now,
    boardTitle: description.title,
    statuses: description.statusOptions ?? [],
    items: read.map((entry) => entry.item),
    recentRuns: latestEventPerRun(runs).slice(
      0,
      options.recentRunLimit,
    ),
    counts: {
      inFlight: read.filter((entry) => entry.item.isInFlight).length,
      doneInWindow: read.filter((entry) => entry.item.isDoneInWindow).length,
      byStatus: countByStatus(read.map((entry) => entry.item)),
      runsInWindow: totalsOf(runs.filter((run) => run.recordedAt >= windowStart)),
      waitingForTrigger: summaries.filter((summary) => summary.isOpen
        && !summary.labels.includes(config.trigger.label)).length,
      outsideAllowlist: items.length - allowed.length,
    },
    lastRunAt: runs[0]?.recordedAt,
    windowDays: options.windowDays,
  };
}

/** The item's title, labels and state: from the board when it read them, else from the issue. */
async function summaryOf(
  dependencies: PipelineStatusDependencies,
  item: BoardItem,
): Promise<IssueSummary> {
  if (item.summary !== undefined) {
    return item.summary;
  }

  const issue = await dependencies.repoHost.getIssue(item.issue);

  return {
    title: issue.title,
    labels: issue.labels,
    isOpen: issue.isOpen,
  };
}

interface ItemToRead {
  readonly item: BoardItem;
  readonly summary: IssueSummary;
  readonly windowStart: Date;
}

async function readItem(
  dependencies: PipelineStatusDependencies,
  {
    item,
    summary,
    windowStart,
  }: ItemToRead,
): Promise<ReadItem> {
  const {
    config,
    repoHost,
    clock,
  } = dependencies;

  const [
    comments,
    pullRequest,
  ] = await Promise.all([
    repoHost.listComments(item.issue),
    summary.isOpen ? repoHost.findOpenPullRequest(
      item.issue.repository,
      implementBranch(item.issue.number),
    ) : Promise.resolve(undefined),
  ]);

  const runs = comments.flatMap((comment): RunRecord[] => {
    const marker = parseMarker(comment.body);

    return marker === undefined ? [] : [{
      issue: item.issue,
      title: summary.title,
      stage: marker.stage,
      attempt: marker.attempt,
      event: marker.event,
      recordedAt: comment.createdAt,
    }];
  }).sort((
    left,
    right,
  ) => right.recordedAt.getTime() - left.recordedAt.getTime());

  const inFlight = inFlightRunOf(
    config,
    comments,
    clock.now(),
  );

  const lastRun = lastRunOf(runs[0]);

  return {
    item: {
      issue: item.issue,
      title: summary.title,
      status: item.status,
      isOpen: summary.isOpen,
      isInFlight: inFlight !== undefined,
      isDoneInWindow: !summary.isOpen
        && lastRun !== undefined
        && lastRun.recordedAt >= windowStart,
      lastRun,
      pullRequest,
      inFlight,
      needsPerson: summary.isOpen && inFlight === undefined ? await needsPersonOf(
        dependencies,
        {
          repository: item.issue.repository,
          lastRun,
          pullRequest,
        },
      ) : undefined,
    },
    runs,
  };
}

/** The first stage with a run in flight, with its start and the end of its timeout. */
function inFlightRunOf(
  config: PipelineConfig,
  comments: Parameters<typeof readMarkers>[0],
  now: Date,
): InFlightRun | undefined {
  for (const stage of config.stages) {
    const markers = readMarkers(
      comments,
      stage.id,
    );

    const limits = stageLimits(
      config,
      stage,
    );

    const decision = decideRun(
      markers,
      {
        now,
        isResultInPlace: false,
      },
      limits,
    );

    if (decision.kind === 'in-flight') {
      const started = markers.find((marker) => marker.runId === decision.runId && marker.event === 'started');

      if (started !== undefined) {
        return {
          stage: stage.id,
          attempt: started.attempt,
          startedAt: started.recordedAt,
          timeoutAt: new Date(started.recordedAt.getTime() + limits.timeoutMs),
        };
      }
    }
  }

  return undefined;
}

const PERSON_EVENTS = new Set<RunEvent>([
  'blocked',
  'denied',
  'gave-up',
]);

/**
 * Why the open item waits for a person: its newest run ended asking for one, or the merge stage's newest
 * audit of the pull request's current head blocked it. The audit is only read when a merge stage runs.
 */
async function needsPersonOf(
  dependencies: PipelineStatusDependencies,
  {
    repository,
    lastRun,
    pullRequest,
  }: {
    readonly repository: string;
    readonly lastRun: StatusItem['lastRun'];
    readonly pullRequest: PullRequest | undefined;
  },
): Promise<NeedsPerson | undefined> {
  if (
    lastRun !== undefined
    && PERSON_EVENTS.has(lastRun.event)
  ) {
    return {
      reason: lastRun.event as NeedsPerson['reason'],
      codes: [],
    };
  }

  if (
    pullRequest === undefined
    || !dependencies.config.stages.some((stage) => stage.id === 'merge')
  ) {
    return undefined;
  }

  const audits = (await dependencies.repoHost.listComments({
    repository,
    number: pullRequest.number,
  })).flatMap((comment) => {
    const marker = parseMergeMarker(comment.body);

    return marker === undefined ? [] : [{
      marker,
      at: comment.createdAt.getTime(),
    }];
  }).sort((
    left,
    right,
  ) => left.at - right.at);

  const latest = audits.at(-1)?.marker;

  return latest?.decision === 'blocked' && latest.headSha === pullRequest.headSha ? {
    reason: 'merge-held',
    codes: latest.key.split('+').filter((code) => code !== ''),
  } : undefined;
}

function lastRunOf(run: RunRecord | undefined): StatusItem['lastRun'] {
  return run === undefined ? undefined : {
    stage: run.stage,
    attempt: run.attempt,
    event: run.event,
    recordedAt: run.recordedAt,
  };
}

/** Keeps the newest event of each run (an issue's stage and attempt); `runs` is sorted newest first. */
function latestEventPerRun(runs: readonly RunRecord[]): RunRecord[] {
  const seen = new Set<string>();

  return runs.filter((run) => {
    const key = `${run.issue.repository}#${run.issue.number}:${run.stage}:${run.attempt}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;
  });
}

function countByStatus(items: readonly StatusItem[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of items) {
    const status = item.status ?? '';

    counts[status] = (counts[status] ?? 0) + 1;
  }

  return counts;
}

function totalsOf(runs: readonly RunRecord[]): RunTotals {
  const totals = {
    started: 0,
    succeeded: 0,
    failed: 0,
    blocked: 0,
    denied: 0,
    paused: 0,
    gaveUp: 0,
  };

  for (const run of runs) {
    totals[EVENT_TOTALS[run.event]] += 1;
  }

  return totals;
}
