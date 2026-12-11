import {
  baseConfig,
  ISSUE,
  keyOf,
  scenario,
  type Scenario,
} from '@boardwright/testing';
import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  DEFAULT_PAUSE_MS,
  parseMarker,
  tick,
} from '../src/index.ts';

const RESET = new Date('2026-11-24T17:00:00Z');

const SECOND = {
  repository: 'acme/app',
  number: 8,
};

/** Two issues in Ready, room for two runs per tick, and a provider out of usage until 17:00 (`null`: it does not say). */
async function pausedWorld(resumeAt: Date | null = RESET): Promise<Scenario> {
  const world = scenario(baseConfig({ concurrency: 2 }));

  world.board.items.push({
    itemId: 'item-8',
    status: 'Ready',
    issue: SECOND,
  });

  world.repoHost.issues.set(
    keyOf(SECOND),
    {
      ...await world.repoHost.getIssue(ISSUE),
      ref: SECOND,
    },
  );

  world.repoHost.labelActors.set(
    keyOf(SECOND),
    {
      login: 'maintainer',
      permission: 'write',
      labelledAt: new Date('2026-01-01T00:00:00Z'),
    },
  );

  world.agent.result = {
    status: 'paused',
    summary: 'The provider refused the session for a usage limit: You\'ve hit your 5-hour limit.',
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: undefined,
    ...resumeAt === null ? {} : { resumeAt },
  };

  return world;
}

function markersOf(
  world: Scenario,
  ref: typeof ISSUE,
): string[] {
  return world.repoHost.bodies(ref).flatMap((body) => {
    const marker = parseMarker(body);

    if (marker === undefined) {
      return [];
    }

    const until = marker.until === undefined ? '' : '@' + marker.until.toISOString();

    return [`${marker.event}#${marker.attempt}${until}`];
  });
}

describe('a usage limit of the provider', () => {
  it('pauses the run without counting it, puts the card back and holds the other agent runs of the tick', async () => {
    const world = await pausedWorld();
    const report = await tick(world.dependencies);

    expect(report.entries.map((entry) => entry.action)).toEqual([
      {
        kind: 'run',
        attempt: 1,
      },
      {
        kind: 'skip',
        reason: 'provider-paused',
      },
    ]);

    expect(report.pausedUntil).toEqual(RESET);
    expect(world.agent.requests).toHaveLength(1);

    expect(markersOf(
      world,
      ISSUE,
    )).toEqual([
      'started#1',
      'paused#1@2026-11-24T17:00:00.000Z',
    ]);

    expect(world.repoHost.bodies(ISSUE).at(-1)).toContain('This does not count as an attempt; the pipeline starts it again after 2026-11-24T17:00:00.000Z.');
    expect(world.board.statusOf('item-7')).toBe('Ready');
    expect(world.repoHost.bodies(SECOND)).toEqual([]);
  });

  it('learns the pause from the markers in a later tick, and starts the same attempt after the reset', async () => {
    const world = await pausedWorld();

    await tick(world.dependencies);
    world.clock.advance(60_000);

    const waiting = await tick(world.dependencies);

    expect(waiting.entries.map((entry) => entry.action)).toEqual([
      {
        kind: 'skip',
        reason: 'provider-paused',
      },
      {
        kind: 'skip',
        reason: 'provider-paused',
      },
    ]);

    expect(waiting.pausedUntil).toEqual(RESET);
    expect(world.agent.requests).toHaveLength(1);

    world.clock.advance(RESET.getTime() - world.clock.now().getTime());

    world.agent.result = {
      ...world.agent.result,
      status: 'completed',
      summary: 'Done.',
      pullRequest: {
        title: 'feat(app): add the feature',
        body: 'Adds the feature.',
      },
    };

    const resumed = await tick(world.dependencies);

    expect(resumed.pausedUntil).toBeUndefined();

    expect(resumed.entries.map((entry) => entry.action)).toEqual([
      {
        kind: 'run',
        attempt: 1,
      },
      {
        kind: 'run',
        attempt: 1,
      },
    ]);

    expect(markersOf(
      world,
      ISSUE,
    )).toEqual([
      'started#1',
      'paused#1@2026-11-24T17:00:00.000Z',
      'started#1',
      'succeeded#1',
    ]);
  });

  it('waits the default pause when the provider does not say when it resets', async () => {
    const world = await pausedWorld(null);
    const until = new Date(world.clock.now().getTime() + DEFAULT_PAUSE_MS);
    const report = await tick(world.dependencies);

    expect(report.pausedUntil).toEqual(until);

    expect(markersOf(
      world,
      ISSUE,
    )).toEqual([
      'started#1',
      `paused#1@${until.toISOString()}`,
    ]);
  });

  it('holds agent runs while a pause handed over by the daemon lasts, and not after it', async () => {
    const world = await pausedWorld();

    const held = await tick(
      world.dependencies,
      {
        dryRun: false,
        pausedUntil: new Date(world.clock.now().getTime() + 60_000),
      },
    );

    expect(held.entries.map((entry) => entry.action.kind)).toEqual([
      'skip',
      'skip',
    ]);

    expect(world.agent.requests).toEqual([]);

    const over = await tick(
      world.dependencies,
      {
        dryRun: true,
        pausedUntil: new Date(world.clock.now().getTime() - 60_000),
      },
    );

    expect(over.entries.map((entry) => entry.action.kind)).toEqual([
      'run',
      'run',
    ]);

    expect(over.pausedUntil).toBeUndefined();
  });
});
