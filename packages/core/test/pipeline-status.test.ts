import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  formatMarker,
  formatMergeMarker,
  pipelineStatus,
  type PipelineStatusDependencies,
  type RunMarker,
} from '../src/index.ts';
import {
  baseConfig,
  ISSUE,
  keyOf,
  scenario,
  type Scenario,
} from '@boardwright/testing';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const CLOSED = {
  repository: 'acme/app',
  number: 8,
};

const WAITING = {
  repository: 'acme/app',
  number: 9,
};

const OUTSIDE = {
  repository: 'acme/other',
  number: 1,
};

function dependenciesOf(world: Scenario): PipelineStatusDependencies {
  return {
    config: world.dependencies.config,
    board: world.board,
    repoHost: world.repoHost,
    clock: world.clock,
  };
}

function mark(
  world: Scenario,
  ref: typeof ISSUE,
  marker: Omit<RunMarker, 'runId'>,
  ageMs: number,
): void {
  world.repoHost.store(
    ref,
    formatMarker({
      ...marker,
      runId: `run-${marker.attempt}`,
    }),
    new Date(world.clock.now().getTime() - ageMs),
  );
}

/** The scenario's issue in Ready, plus a closed released issue, an open one without the label and one outside the allowlist. */
function board(): Scenario {
  const world = scenario();

  world.board.items.push(
    {
      itemId: 'item-8',
      status: 'Done',
      issue: CLOSED,
      summary: {
        title: 'Fix the bug',
        labels: ['boardwright:agent'],
        isOpen: false,
      },
    },
    {
      itemId: 'item-9',
      status: 'Todo',
      issue: WAITING,
      summary: {
        title: 'Not released yet',
        labels: [],
        isOpen: true,
      },
    },
    {
      itemId: 'item-1',
      status: 'Todo',
      issue: OUTSIDE,
    },
  );

  return world;
}

describe('pipelineStatus', () => {
  it('lists the released issues with their last run and open pull request', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 1,
        event: 'started',
      },
      2 * HOUR,
    );

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 1,
        event: 'succeeded',
      },
      HOUR,
    );

    world.repoHost.openPullRequests.set(
      'acme/app:agent/issue-7',
      {
        number: 12,
        url: 'https://github.com/acme/app/pull/12',
        headSha: 'abc',
      },
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 1,
        event: 'succeeded',
      },
      3 * HOUR,
    );

    const status = await pipelineStatus(dependenciesOf(world));

    expect(status.boardTitle).toBe('Roadmap');
    expect(status.statuses).toContain('Ready');

    expect(status.items).toEqual([
      {
        issue: ISSUE,
        title: 'Add the feature',
        status: 'Ready',
        isOpen: true,
        isInFlight: false,
        isDoneInWindow: false,
        lastRun: {
          stage: 'implement',
          attempt: 1,
          event: 'succeeded',
          recordedAt: new Date(world.clock.now().getTime() - HOUR),
        },
        pullRequest: {
          number: 12,
          url: 'https://github.com/acme/app/pull/12',
          headSha: 'abc',
        },
      },
      {
        issue: CLOSED,
        title: 'Fix the bug',
        status: 'Done',
        isOpen: false,
        isInFlight: false,
        isDoneInWindow: true,
        lastRun: {
          stage: 'implement',
          attempt: 1,
          event: 'succeeded',
          recordedAt: new Date(world.clock.now().getTime() - 3 * HOUR),
        },
        pullRequest: undefined,
      },
    ]);

    expect(status.recentRuns.map((run) => `${run.issue.number}:${run.event}`)).toEqual([
      '7:succeeded',
      '8:succeeded',
    ]);

    expect(status.lastRunAt).toEqual(new Date(world.clock.now().getTime() - HOUR));
  });

  it('counts in flight, done, runs in the window and the items it leaves alone', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 2,
        event: 'started',
      },
      HOUR,
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 1,
        event: 'failed',
      },
      2 * DAY,
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 1,
        event: 'succeeded',
      },
      DAY,
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 1,
        event: 'gave-up',
      },
      10 * DAY,
    );

    const status = await pipelineStatus(dependenciesOf(world));

    expect(status.items.map((item) => item.isInFlight)).toEqual([
      true,
      false,
    ]);

    expect(status.counts).toEqual({
      inFlight: 1,
      doneInWindow: 1,
      byStatus: {
        Ready: 1,
        Done: 1,
      },
      runsInWindow: {
        started: 1,
        succeeded: 1,
        failed: 1,
        blocked: 0,
        denied: 0,
        paused: 0,
        gaveUp: 0,
      },
      waitingForTrigger: 1,
      outsideAllowlist: 1,
    });

    expect(status.windowDays).toBe(7);
  });

  it('marks a closed issue done in the window only when its newest run event is inside it', async () => {
    const world = board();

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 1,
        event: 'succeeded',
      },
      10 * DAY,
    );

    const status = await pipelineStatus(dependenciesOf(world));

    expect(status.items.map((item) => item.isDoneInWindow)).toEqual([
      false,
      false,
    ]);

    expect(status.counts.doneInWindow).toBe(0);
  });

  it('lists each run once, with its latest event, and counts the limit in runs', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 2,
        event: 'started',
      },
      4 * HOUR,
    );

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 2,
        event: 'failed',
      },
      3 * HOUR,
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 2,
        event: 'started',
      },
      2 * HOUR,
    );

    mark(
      world,
      CLOSED,
      {
        stage: 'implement',
        attempt: 2,
        event: 'succeeded',
      },
      HOUR,
    );

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 1,
        event: 'failed',
      },
      5 * HOUR,
    );

    const status = await pipelineStatus(
      dependenciesOf(world),
      {
        windowDays: 7,
        recentRunLimit: 2,
      },
    );

    expect(status.recentRuns.map((run) => `${run.issue.number}:${run.attempt}:${run.event}`)).toEqual([
      '8:2:succeeded',
      '7:2:failed',
    ]);

    expect(status.counts.runsInWindow.started).toBe(2);
  });

  it('treats a run started longer ago than the stale limit as no longer in flight', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 1,
        event: 'started',
      },
      DAY,
    );

    const status = await pipelineStatus(dependenciesOf(world));

    expect(status.counts.inFlight).toBe(0);
  });

  it('reads the issue when the board did not, and never reads a repository outside the allowlist', async () => {
    const world = board();
    const status = await pipelineStatus(dependenciesOf(world));

    // acme/other#1 has no stored issue: reading it would reject.
    expect(status.items.map((item) => item.title)).toEqual([
      'Add the feature',
      'Fix the bug',
    ]);

    expect(status.lastRunAt).toBeUndefined();
    expect(status.recentRuns).toEqual([]);
  });

  it('honours the window and the limit of recent runs it is given', async () => {
    const world = board();

    for (const attempt of [
      1,
      2,
      3,
    ]) {
      mark(
        world,
        ISSUE,
        {
          stage: 'implement',
          attempt,
          event: 'failed',
        },
        attempt * DAY,
      );
    }

    const status = await pipelineStatus(
      dependenciesOf(world),
      {
        windowDays: 2,
        recentRunLimit: 2,
      },
    );

    expect(status.recentRuns.map((run) => run.attempt)).toEqual([
      1,
      2,
    ]);

    expect(status.counts.runsInWindow.failed).toBe(2);
  });

  it('counts a null Status under the empty name and reads a board without Status options', async () => {
    const world = scenario(baseConfig());

    world.board.statusOptions = undefined;

    world.board.items[0] = {
      itemId: 'item-7',
      status: null,
      issue: ISSUE,
    };

    const status = await pipelineStatus(dependenciesOf(world));

    expect(status.statuses).toEqual([]);
    expect(status.counts.byStatus).toEqual({ '': 1 });
    expect(world.repoHost.issues.has(keyOf(ISSUE))).toBe(true);
  });
});

describe('pipelineStatus: what is running and what needs a person', () => {
  it('gives the run in flight with the end of its timeout, and no need for a person', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 2,
        event: 'started',
      },
      HOUR / 4,
    );

    const { items } = await pipelineStatus(dependenciesOf(world));
    const item = items.find((entry) => entry.issue.number === ISSUE.number);
    const startedAt = new Date(world.clock.now().getTime() - HOUR / 4);

    expect(item?.inFlight).toEqual({
      stage: 'implement',
      attempt: 2,
      startedAt,
      timeoutAt: new Date(startedAt.getTime() + world.dependencies.config.guardRails.timeoutMinutes * 60_000),
    });

    expect(item?.needsPerson).toBeUndefined();
  });

  it('says a person is needed when the newest run ended blocked', async () => {
    const world = board();

    mark(
      world,
      ISSUE,
      {
        stage: 'implement',
        attempt: 1,
        event: 'blocked',
      },
      HOUR,
    );

    const { items } = await pipelineStatus(dependenciesOf(world));
    const item = items.find((entry) => entry.issue.number === ISSUE.number);

    expect(item?.needsPerson).toEqual({
      reason: 'blocked',
      codes: [],
    });
  });

  it('says the merge is held only when the newest audit blocked the current head', async () => {
    const world = scenario(baseConfig({
      stages: [
        { id: 'implement' },
        { id: 'merge' },
      ],
    }));

    const pull = {
      repository: 'acme/app',
      number: 12,
    };

    world.repoHost.openPullRequests.set(
      'acme/app:agent/issue-7',
      {
        number: 12,
        url: 'https://github.com/acme/app/pull/12',
        headSha: 'abc1234',
      },
    );

    world.repoHost.store(
      pull,
      formatMergeMarker({
        headSha: 'abc1234',
        decision: 'blocked',
        key: 'denied-paths+too-large',
      }),
      new Date(world.clock.now().getTime() - HOUR),
    );

    const held = (await pipelineStatus(dependenciesOf(world))).items[0];

    expect(held?.needsPerson).toEqual({
      reason: 'merge-held',
      codes: [
        'denied-paths',
        'too-large',
      ],
    });

    world.repoHost.openPullRequests.set(
      'acme/app:agent/issue-7',
      {
        number: 12,
        url: 'https://github.com/acme/app/pull/12',
        headSha: 'def5678',
      },
    );

    expect((await pipelineStatus(dependenciesOf(world))).items[0]?.needsPerson).toBeUndefined();
  });
});
