import {
  canTriage,
  isAllowedRepository,
} from '../domain/guard-rails.ts';
import {
  formatIssueRef,
  type IssueRef,
} from '../domain/pipeline.ts';
import {
  decideRun,
  isClaimWinner,
  type RunDecision,
} from '../domain/run-decision.ts';
import {
  formatMarker,
  markersOfRound,
  readMarkers,
  type RunMarker,
} from '../domain/run-marker.ts';
import {
  tidyBoard,
  type BoardEntry,
} from './board-hygiene.ts';
import {
  runsAnAgent,
  stageLimits,
  type PipelineConfig,
  type StageConfig,
} from './config.ts';
import type { StageOutcome } from './implement-stage.ts';
import type {
  AgentProvider,
  BoardItem,
  BoardPort,
  Clock,
  Issue,
  Logger,
  MergerPort,
  RunIdSource,
} from './ports.ts';
import {
  handlerFor,
  type StageHandler,
} from './stages.ts';
import type { VerifyStageDependencies } from './verify-stage.ts';

/** Everything one tick touches. */
export interface TickDependencies extends VerifyStageDependencies {
  readonly config: PipelineConfig;
  readonly merger: MergerPort;
  readonly board: BoardPort;
  readonly clock: Clock;
  readonly runIds: RunIdSource;
  readonly logger: Logger;
}

/** Why an item was left alone. */
export type SkipReason =
  | 'repository-not-allowed'
  | 'issue-closed'
  | 'not-triggered'
  | 'trigger-without-triage'
  | 'no-pull-request'
  | 'no-feedback'
  | 'merge-waiting'
  | 'merge-not-opted-in'
  | 'verify-waiting'
  | 'has-sub-issues'
  | 'sub-issues-open'
  | 'sub-issues-checked'
  | 'in-flight'
  | 'up-to-date'
  | 'gave-up'
  | 'awaiting-person'
  | 'provider-paused'
  | 'plan-failed';

/** What a tick decided for one item in one stage. */
export type PlannedAction =
  | {
    readonly kind: 'skip';
    readonly reason: SkipReason;
  }
  | {
    readonly kind: 'deferred';
    readonly attempt: number;
  }
  | {
    readonly kind: 'repair-status';
    readonly status: string;
  }
  | {
    readonly kind: 'give-up';
    readonly attempts: number;
  }
  | {
    readonly kind: 'run';
    readonly attempt: number;
  };

/** What carrying out an action produced. */
export type ExecutionResult =
  | { readonly kind: 'applied' }
  | { readonly kind: 'lost-claim' }
  | {
    readonly kind: 'completed';
    readonly outcome: StageOutcome;
  }
  | {
    readonly kind: 'error';
    readonly message: string;
  };

/** One line of a tick's report. */
export interface TickEntry {
  readonly stage: string;
  readonly itemId: string;
  readonly issue: IssueRef;
  readonly action: PlannedAction;

  /** `undefined` in a dry run and for actions that do nothing. */
  readonly result: ExecutionResult | undefined;
}

/** Everything a tick decided and did, in order. */
export interface TickReport {
  /** What board hygiene changed before the stages ran. */
  readonly board: readonly BoardEntry[];
  readonly entries: readonly TickEntry[];

  /**
   * Set when the agent's provider refused a run for a usage limit, during this tick or before it: until
   * then, no stage starts an agent session (ADR 0008).
   */
  readonly pausedUntil: Date | undefined;
}

/** How to run a tick. */
export interface TickOptions {
  /** Decide without writing anything: no comment, no Status change, no agent. */
  readonly dryRun: boolean;

  /** A pause of the provider a previous tick of the same process learned; the daemon carries it. */
  readonly pausedUntil?: Date;
}

/** When the provider pauses without saying until when, the next agent run waits this long: 15 minutes. */
export const DEFAULT_PAUSE_MS = 900_000;

interface Plan {
  readonly action: PlannedAction;
  readonly issue: Issue | undefined;

  /** The provider's pause this item's markers recorded, still in force. */
  readonly pausedUntil?: Date;

  /** The round the stage's attempts count in (a pull request's head), when the stage has rounds. */
  readonly round?: string;
}

/** What the items of one tick share: the run slots left and the provider's pause. */
interface TickState {
  readonly dryRun: boolean;
  readonly slots: { remaining: number };
  readonly pause: { until: Date | undefined };
}

interface StageInTick {
  readonly config: StageConfig;
  readonly handler: StageHandler;

  /** The tick's pause of the provider, shared by every stage. */
  readonly pause: TickState['pause'];
}

/**
 * One pass of the reconciliation loop: board hygiene first, when the config turns it on, then, for each
 * stage from the last to the first, the items in its `when` Status are planned and, unless it is a dry
 * run, acted on.
 *
 * @remarks
 * Every action is safe to repeat. At most `concurrency` runs start per tick, and the stages are planned from
 * the last in the config to the first, so the slots go to the work nearest to done; the rest are reported
 * as deferred and picked up by a later tick. A failure on one item is reported and does not stop the others.
 * Once the provider refuses a run for a usage limit, no other agent session starts until its reset time;
 * stages without an agent go on.
 */
export async function tick(
  dependencies: TickDependencies,
  options: TickOptions = { dryRun: false },
): Promise<TickReport> {
  const listed = await dependencies.board.listItems();

  const hygiene = await tidyBoard(
    dependencies,
    listed,
    { dryRun: options.dryRun },
  );

  // The stages see the board as hygiene left it: a parent it moved is no longer where it was.
  const items = hygiene.hasChanges ? await dependencies.board.listItems() : listed;
  const entries: TickEntry[] = [];

  const state: TickState = {
    dryRun: options.dryRun,
    slots: { remaining: dependencies.config.concurrency },
    pause: { until: options.pausedUntil },
  };

  const watched = {
    ...dependencies,
    agent: watchForPause(
      dependencies.agent,
      dependencies.clock,
      state.pause,
    ),
  };

  // From the last stage to the first: a slot goes to the work nearest to done before new work starts, so
  // reviews and merges do not wait behind every new issue (#172).
  for (const config of [...dependencies.config.stages].reverse()) {
    const stage = {
      config,
      handler: handlerFor(
        watched,
        config,
      ),
      pause: state.pause,
    };

    for (const item of items.filter((candidate) => candidate.status === config.when.status)) {
      entries.push(await handleItem(
        dependencies,
        stage,
        item,
        state,
      ));
    }
  }

  return {
    board: hygiene.entries,
    entries,
    pausedUntil: isPaused(
      state.pause,
      dependencies.clock.now(),
    ) ? state.pause.until : undefined,
  };
}

/** The provider, wrapped to record a pause in the tick's state as soon as a run reports one. */
function watchForPause(
  agent: AgentProvider,
  clock: Clock,
  pause: TickState['pause'],
): AgentProvider {
  return {
    async run(request) {
      const result = await agent.run(request);

      if (result.status === 'paused') {
        extendPause(
          pause,
          result.resumeAt ?? new Date(clock.now().getTime() + DEFAULT_PAUSE_MS),
        );
      }

      return result;
    },
  };
}

function extendPause(
  pause: TickState['pause'],
  until: Date,
): void {
  if (
    pause.until === undefined
    || until.getTime() > pause.until.getTime()
  ) {
    pause.until = until;
  }
}

function isPaused(
  pause: TickState['pause'],
  now: Date,
): boolean {
  return pause.until !== undefined && now.getTime() < pause.until.getTime();
}

async function handleItem(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
  state: TickState,
): Promise<TickEntry> {
  const planned = await planSafely(
    dependencies,
    stage,
    item,
  );

  if (planned.plan.pausedUntil !== undefined) {
    extendPause(
      state.pause,
      planned.plan.pausedUntil,
    );
  }

  const isHeld = isPaused(
    state.pause,
    dependencies.clock.now(),
  ) && needsAgent(
    planned.plan.action,
    stage.config,
  );

  const action = takeSlot(
    isHeld ? skip(
      'provider-paused',
      undefined,
    ).action : planned.plan.action,
    stage.config,
    state.slots,
  );

  const result = planned.error ?? (state.dryRun ? undefined : await executeSafely(
    dependencies,
    stage,
    item,
    {
      action,
      issue: planned.plan.issue,
      ...planned.plan.round === undefined ? {} : { round: planned.plan.round },
    },
  ));

  const entry: TickEntry = {
    stage: stage.config.id,
    itemId: item.itemId,
    issue: item.issue,
    action,
    result,
  };

  dependencies.logger.info(
    'tick.item',
    {
      stage: entry.stage,
      issue: formatIssueRef(entry.issue),
      action: entry.action,
      result: entry.result,
      dryRun: state.dryRun,
    },
  );

  return entry;
}

/** Whether the action starts an agent session, which waits while the provider is paused; other stages go on. */
function needsAgent(
  action: PlannedAction,
  stage: StageConfig,
): boolean {
  return action.kind === 'run' && runsAnAgent(stage);
}

/**
 * The action, or `deferred` when it needs a run slot and none is left.
 *
 * @remarks
 * The merge stage's policy check takes no slot: it is a few reads and at most a merge call, and it runs
 * again on every new head or review, so with one slot it would hold back the agent runs (#176).
 */
function takeSlot(
  action: PlannedAction,
  stage: StageConfig,
  slots: { remaining: number },
): PlannedAction {
  if (
    action.kind !== 'run'
    || (stage.id === 'merge'
    && !runsAnAgent(stage))
  ) {
    return action;
  }

  if (slots.remaining === 0) {
    return {
      kind: 'deferred',
      attempt: action.attempt,
    };
  }

  slots.remaining -= 1;

  return action;
}

async function planSafely(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
): Promise<{
  readonly plan: Plan;
  readonly error: ExecutionResult | undefined;
}> {
  try {
    return {
      plan: await planItem(
        dependencies,
        stage,
        item,
      ),
      error: undefined,
    };
  } catch (error) {
    return {
      plan: skip(
        'plan-failed',
        undefined,
      ),
      error: reportError(
        dependencies,
        stage.config,
        item,
        error,
      ),
    };
  }
}

async function planItem(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
): Promise<Plan> {
  const {
    config,
    repoHost,
  } = dependencies;

  if (!isAllowedRepository(
    item.issue.repository,
    config.repositories,
  )) {
    return skip(
      'repository-not-allowed',
      undefined,
    );
  }

  const issue = await repoHost.getIssue(item.issue);

  const problem = await checkTrigger(
    dependencies,
    issue,
    stage.handler,
  ) ?? await stage.handler.precondition(issue);

  if (problem !== undefined) {
    return skip(
      problem,
      issue,
    );
  }

  const round = await stage.handler.roundOf?.(issue);

  const markers = markersOfRound(
    readMarkers(
      await repoHost.listComments(item.issue),
      stage.config.id,
    ),
    round,
  );

  const decision = decideRun(
    markers,
    {
      now: dependencies.clock.now(),
      isResultInPlace: await stage.handler.isResultInPlace(issue),
      ...stage.handler.holdsBlockedInPlace ? { personSignal: { triggeredAt: (await repoHost.findLabelActor(
        issue.ref,
        config.trigger.label,
      ))?.labelledAt } } : {},
    },
    stageLimits(
      config,
      stage.config,
    ),
  );

  return {
    action: actionFor(
      decision,
      stage.handler,
    ),
    issue,
    ...decision.kind === 'paused' ? { pausedUntil: decision.until } : {},
    ...round === undefined ? {} : { round },
  };
}

/**
 * Whether a person released the stage on the issue: the trigger label on it, or on one of the issues the
 * stage takes it from, added by someone with triage access when the config asks for it.
 */
async function checkTrigger(
  dependencies: TickDependencies,
  issue: Issue,
  handler: StageHandler,
): Promise<SkipReason | undefined> {
  const trigger = dependencies.config.trigger;

  if (!issue.isOpen) {
    return 'issue-closed';
  }

  const released = handler.triggerIssues === undefined ? [issue] : await handler.triggerIssues(issue);

  const candidates = released.filter((candidate) => candidate.labels.includes(trigger.label));

  if (candidates.length === 0) {
    return 'not-triggered';
  }

  if (!trigger.requireTriage) {
    return undefined;
  }

  for (const candidate of candidates) {
    const actor = await dependencies.repoHost.findLabelActor(
      candidate.ref,
      trigger.label,
    );

    if (
      actor !== undefined
      && canTriage(actor.permission)
    ) {
      return undefined;
    }
  }

  return 'trigger-without-triage';
}

function actionFor(
  decision: RunDecision,
  handler: StageHandler,
): PlannedAction {
  switch (decision.kind) {
    case 'start':
      return {
        kind: 'run',
        attempt: decision.attempt,
      };
    case 'in-flight':
      return skip(
        'in-flight',
        undefined,
      ).action;
    case 'repair':
      return handler.repairStatus === undefined
        ? skip(
          'up-to-date',
          undefined,
        ).action
        : {
            kind: 'repair-status',
            status: handler.repairStatus,
          };
    case 'give-up':
      return {
        kind: 'give-up',
        attempts: decision.attempts,
      };
    case 'given-up':
      return skip(
        'gave-up',
        undefined,
      ).action;
    case 'awaiting-person':
      return skip(
        'awaiting-person',
        undefined,
      ).action;
    case 'paused':
      return skip(
        'provider-paused',
        undefined,
      ).action;
  }
}

function skip(
  reason: SkipReason,
  issue: Issue | undefined,
): Plan {
  return {
    action: {
      kind: 'skip',
      reason,
    },
    issue,
  };
}

async function executeSafely(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
  plan: Plan,
): Promise<ExecutionResult | undefined> {
  try {
    return await execute(
      dependencies,
      stage,
      item,
      plan,
    );
  } catch (error) {
    return reportError(
      dependencies,
      stage.config,
      item,
      error,
    );
  }
}

function reportError(
  dependencies: TickDependencies,
  stage: StageConfig,
  item: BoardItem,
  error: unknown,
): ExecutionResult {
  const message = error instanceof Error ? error.message : String(error);

  dependencies.logger.warn(
    'tick.item-error',
    {
      stage: stage.id,
      issue: formatIssueRef(item.issue),
      message,
    },
  );

  return {
    kind: 'error',
    message,
  };
}

async function execute(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
  plan: Plan,
): Promise<ExecutionResult | undefined> {
  const action = plan.action;

  switch (action.kind) {
    case 'skip':
    case 'deferred':
      return undefined;
    case 'repair-status':
      await dependencies.board.setStatus(
        item.itemId,
        action.status,
      );

      return { kind: 'applied' };
    case 'give-up':
      await giveUp(
        dependencies,
        stage,
        item,
        {
          attempts: action.attempts,
          round: plan.round,
        },
      );

      return { kind: 'applied' };
    case 'run':
      return runStage(
        dependencies,
        stage,
        item,
        {
          attempt: action.attempt,
          issue: plan.issue,
          round: plan.round,
        },
      );
  }
}

async function giveUp(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
  last: {
    readonly attempts: number;
    readonly round: string | undefined;
  },
): Promise<void> {
  const stageId = stage.config.id;
  const attempts = last.attempts;
  const retry = last.round === undefined ? 'delete this comment' : 'push a new commit to the pull request';

  await dependencies.repoHost.addComment(
    item.issue,
    markerComment(
      {
        stage: stageId,
        runId: dependencies.runIds.next(),
        attempt: attempts,
        event: 'gave-up',
        ...last.round === undefined ? {} : { head: last.round },
      },
      `Gave up on the ${stageId} stage after ${attempts} attempts; a person needs to look at this issue. To let the pipeline try again, ${retry}.`,
    ),
  );

  await moveTo(
    dependencies,
    item,
    stage.handler.giveUpStatus,
  );
}

async function runStage(
  dependencies: TickDependencies,
  stage: StageInTick,
  item: BoardItem,
  run: {
    readonly attempt: number;
    readonly issue: Issue | undefined;
    readonly round: string | undefined;
  },
): Promise<ExecutionResult> {
  const stageId = stage.config.id;
  const issue = run.issue ?? await dependencies.repoHost.getIssue(item.issue);

  const marker: RunMarker = {
    stage: stageId,
    runId: dependencies.runIds.next(),
    attempt: run.attempt,
    event: 'started',
    ...run.round === undefined ? {} : { head: run.round },
  };

  await dependencies.repoHost.addComment(
    item.issue,
    markerComment(
      marker,
      `Started attempt ${run.attempt} of the ${stageId} stage.`,
    ),
  );

  const markers = markersOfRound(
    readMarkers(
      await dependencies.repoHost.listComments(item.issue),
      stageId,
    ),
    run.round,
  );

  if (!isClaimWinner(
    markers,
    marker.runId,
    run.attempt,
  )) {
    return { kind: 'lost-claim' };
  }

  await moveTo(
    dependencies,
    item,
    stage.handler.claimStatus,
  );

  const outcome = await runSafely(
    stage.handler,
    issue,
  );

  // The watched provider has recorded the pause by now; a stage that reports one without it waits the default.
  const until = outcome.event === 'paused' ? stage.pause.until ?? new Date(dependencies.clock.now().getTime() + DEFAULT_PAUSE_MS) : undefined;

  await dependencies.repoHost.addComment(
    item.issue,
    markerComment(
      {
        ...marker,
        event: outcome.event,
        ...until === undefined ? {} : { until },
      },
      until === undefined
        ? `Attempt ${run.attempt} of the ${stageId} stage ended: ${outcome.event}.\n\n${outcome.detail}`
        : `Attempt ${run.attempt} of the ${stageId} stage paused: the agent's provider hit a usage limit. This does not count as an attempt; the pipeline starts it again after ${until.toISOString()}.\n\n${outcome.detail}`,
    ),
  );

  await moveTo(
    dependencies,
    item,
    stage.handler.statusAfter(outcome.event),
  );

  return {
    kind: 'completed',
    outcome,
  };
}

async function runSafely(
  handler: StageHandler,
  issue: Issue,
): Promise<StageOutcome> {
  try {
    return await handler.run(issue);
  } catch (error) {
    return {
      event: 'failed',
      detail: `The run stopped with an error: ${error instanceof Error ? error.message : String(error)}`,
      pullRequest: undefined,
    };
  }
}

async function moveTo(
  dependencies: TickDependencies,
  item: BoardItem,
  status: string | undefined,
): Promise<void> {
  if (status !== undefined) {
    await dependencies.board.setStatus(
      item.itemId,
      status,
    );
  }
}

function markerComment(
  marker: RunMarker,
  text: string,
): string {
  return `${formatMarker(marker)}\n**boardwright** · ${text}`;
}
