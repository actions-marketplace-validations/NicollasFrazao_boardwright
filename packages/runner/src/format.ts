import type {
  BoardAction,
  BoardEntry,
  DoctorReport,
  ExecutionResult,
  PlannedAction,
  TickEntry,
  TickReport,
} from '@boardwright/core';

const STATUS_LABEL = {
  ok: 'ok  ',
  warn: 'warn',
  fail: 'FAIL',
} as const;

/** The `doctor` report as lines for a terminal, with a one-line summary. */
export function formatDoctor(report: DoctorReport): string {
  const counts = {
    ok: 0,
    warn: 0,
    fail: 0,
  };

  const lines = report.checks.map((check) => {
    counts[check.status] += 1;

    return `${STATUS_LABEL[check.status]}  ${check.subject}: ${check.detail}`;
  });

  lines.push(
    '',
    `${counts.ok} ok, ${counts.warn} warnings, ${counts.fail} failures.`,
  );

  return lines.join('\n');
}

/** A tick's report as lines for a terminal: the plan, and what came of each action unless it was a dry run. */
export function formatTick(
  report: TickReport,
  isDryRun: boolean,
): string {
  const footer = isDryRun ? 'Dry run: nothing was written.' : 'Done.';
  const shown = report.entries.filter((entry) => summaryOf(entry) === undefined);

  const summaries = [
    ...describeSummaries(report.entries),
    ...report.pausedUntil === undefined ? [] : [`The agent's provider is paused for a usage limit until ${report.pausedUntil.toISOString()}: no agent session starts before then.`],
  ];

  if (
    shown.length === 0
    && report.board.length === 0
  ) {
    return [
      'Nothing to do: no item is in a Status a stage starts from.',
      ...summaries,
      '',
      footer,
    ].join('\n');
  }

  const lines = [
    ...report.board.map(describeBoardEntry),
    ...shown.map((entry) => {
      const plan = `${entry.stage}  ${entry.issue.repository}#${entry.issue.number}  ${describeAction(entry.action)}`;

      return entry.result === undefined ? plan : `${plan} → ${describeResult(entry.result)}`;
    }),
    ...summaries,
  ];

  lines.push(
    '',
    footer,
  );

  return lines.join('\n');
}

/**
 * The skips that are summed up in one line instead of listed: on a shared board most items belong to
 * repositories the config does not list, and most of the others wait for a person to add the label.
 */
const SUMMARIES = {
  'repository-not-allowed': (
    count: number,
    noun: string,
  ) => `Left alone: ${count} ${noun} of repositories outside the allowlist.`,
  'not-triggered': (
    count: number,
    noun: string,
  ) => `Waiting for the trigger label: ${count} ${noun}.`,
} as const;

type SummarizedReason = keyof typeof SUMMARIES;

/** The summary an entry belongs to, or `undefined` when it gets a line of its own. */
function summaryOf(entry: TickEntry): SummarizedReason | undefined {
  return entry.action.kind === 'skip' && entry.action.reason in SUMMARIES ? entry.action.reason as SummarizedReason : undefined;
}

/** One line per summary that has items, each item counted once whatever the stages, in a fixed order. */
function describeSummaries(entries: readonly TickEntry[]): string[] {
  return (Object.keys(SUMMARIES) as SummarizedReason[]).flatMap((reason) => {
    const items = new Set(entries.filter((entry) => summaryOf(entry) === reason).map((entry) => `${entry.issue.repository}#${entry.issue.number}`));

    if (items.size === 0) {
      return [];
    }

    return [SUMMARIES[reason](
      items.size,
      items.size === 1 ? 'item' : 'items',
    )];
  });
}

function describeAction(action: PlannedAction): string {
  switch (action.kind) {
    case 'skip':
      return `skip (${action.reason})`;
    case 'deferred':
      return `deferred: attempt ${action.attempt} waits for a free slot`;
    case 'repair-status':
      return `move the card to "${action.status}"`;
    case 'give-up':
      return `give up after ${action.attempts} attempts`;
    case 'run':
      return `run attempt ${action.attempt}`;
  }
}

function describeResult(result: ExecutionResult): string {
  switch (result.kind) {
    case 'applied':
      return 'done';
    case 'lost-claim':
      return 'another runner claimed it first';
    case 'completed':
      return `${result.outcome.event}: ${result.outcome.detail.split('\n')[0] ?? ''}`;
    case 'error':
      return `error: ${result.message}`;
  }
}

function describeBoardEntry(entry: BoardEntry): string {
  const plan = `board  ${entry.action.issue.repository}#${entry.action.issue.number}  ${describeBoardAction(entry.action)}`;

  if (entry.result === undefined) {
    return plan;
  }

  const outcome = entry.result.kind === 'applied' ? 'done' : `error: ${entry.result.message}`;

  return `${plan} → ${outcome}`;
}

function describeBoardAction(action: BoardAction): string {
  switch (action.kind) {
    case 'add-issue':
      return 'add to the board';
    case 'set-field':
      return `set ${action.field} to "${action.value}"`;
    case 'start-parent':
      return `move to "${action.status}": sub-issue ${action.child.repository}#${action.child.number} started`;
  }
}
