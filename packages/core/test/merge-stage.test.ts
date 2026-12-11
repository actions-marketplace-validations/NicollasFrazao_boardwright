import {
  baseConfig,
  ISSUE,
  scenario,
  type Scenario,
} from '@boardwright/testing';
import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  diagnose,
  parseMergeMarker,
  tick,
  type MergeFacts,
} from '../src/index.ts';

const PULL_REQUEST = {
  repository: 'acme/app',
  number: 9,
};

const PASSING: MergeFacts = {
  pullRequestId: 'PR_9',
  headSha: 'abc1234',
  isDraft: false,
  labels: [
    'boardwright:agent',
    'boardwright:merge',
  ],
  checks: 'passing',
  mergeability: 'mergeable',
  unresolvedThreads: 0,
  agentVerdict: 'approve',
  verifyResult: undefined,
  changedLines: 120,
  changedPaths: ['src/feature.ts'],
  isAutoMergeEnabled: false,
};

function mergeWorld(
  facts: Partial<MergeFacts> = {},
  stage: Record<string, unknown> = {},
): Scenario {
  const world = scenario(baseConfig({
    stages: [
      {
        id: 'merge',
        ...stage,
      },
    ],
  }));

  world.board.items[0] = {
    itemId: 'item-7',
    status: 'In review',
    issue: ISSUE,
  };

  world.repoHost.openPullRequests.set(
    'acme/app:agent/issue-7',
    {
      number: 9,
      url: 'https://github.com/acme/app/pull/9',
      headSha: facts.headSha ?? PASSING.headSha,
    },
  );

  world.repoHost.mergeFacts.set(
    9,
    {
      ...PASSING,
      ...facts,
    },
  );

  return world;
}

function audits(world: Scenario): string[] {
  return world.repoHost.bodies(PULL_REQUEST).filter((body) => parseMergeMarker(body) !== undefined);
}

describe('the merge stage', () => {
  it('merges a pull request that passes, at the evaluated head, and leaves an audit comment', async () => {
    const world = mergeWorld();
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'succeeded',
        detail: 'Merged https://github.com/acme/app/pull/9.',
      },
    });

    expect(world.merger.requests).toEqual([
      {
        repository: 'acme/app',
        number: 9,
        pullRequestId: 'PR_9',
        headSha: 'abc1234',
        method: 'squash',
      },
    ]);

    expect(audits(world)).toHaveLength(1);

    expect(parseMergeMarker(audits(world)[0] ?? '')).toEqual({
      headSha: 'abc1234',
      decision: 'merged',
      key: 'pass',
    });

    expect(audits(world)[0]).toContain('labelled `boardwright:merge`');
    expect(world.board.moves).toEqual([]);
    expect(world.agent.requests).toEqual([]);
  });

  it('turns on auto-merge when the ruleset still holds the pull request, and does not ask again', async () => {
    const world = mergeWorld();

    world.merger.result = 'auto-merge';

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'Turned on auto-merge for https://github.com/acme/app/pull/9; GitHub merges it once the ruleset allows.' } });

    world.repoHost.mergeFacts.set(
      9,
      {
        ...PASSING,
        isAutoMergeEnabled: true,
      },
    );

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'up-to-date',
    });

    expect(world.merger.requests).toHaveLength(1);
  });

  it('keeps a pull request touching .github in review and says why, once per head', async () => {
    const world = mergeWorld({ changedPaths: ['.github/workflows/ci.yml'] });
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'Did not merge https://github.com/acme/app/pull/9: denied-paths.' } });
    expect(world.merger.requests).toEqual([]);
    expect(audits(world)[0]).toContain('It changes paths only a person merges: .github/workflows/ci.yml.');
    expect(world.board.moves).toEqual([]);

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'up-to-date',
    });

    expect(audits(world)).toHaveLength(1);
  });

  it('takes no run slot with the policy, so a review still runs in the same tick', async () => {
    const world = mergeWorld();

    const report = await tick(
      {
        ...world.dependencies,
        config: baseConfig({
          stages: [
            { id: 'review' },
            { id: 'merge' },
          ],
        }),
      },
      { dryRun: true },
    );

    // One slot (the default): the merge check runs first and leaves it to the review.
    expect(report.entries.map((entry) => [
      entry.stage,
      entry.action.kind,
    ])).toEqual([
      [
        'merge',
        'run',
      ],
      [
        'review',
        'run',
      ],
    ]);
  });

  it('judges a new head again after a push', async () => {
    const world = mergeWorld({ changedLines: 900 });

    await tick(world.dependencies);

    world.repoHost.mergeFacts.set(
      9,
      {
        ...PASSING,
        headSha: 'def5678',
      },
    );

    world.clock.advance(1000);

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.action).toEqual({
      kind: 'run',
      attempt: 2,
    });

    expect(world.merger.requests.map((request) => request.headSha)).toEqual(['def5678']);
  });

  it.each([
    [
      'waits quietly while checks run',
      { checks: 'pending' },
      'merge-waiting',
    ],
    [
      'leaves alone a pull request without the opt-in label',
      { labels: ['boardwright:agent'] },
      'merge-not-opted-in',
    ],
  ] as const)('%s', async (
    _case,
    facts,
    reason,
  ) => {
    const world = mergeWorld(facts);
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.action).toEqual({
      kind: 'skip',
      reason,
    });

    expect(world.repoHost.bodies(PULL_REQUEST)).toEqual([]);
    expect(world.repoHost.bodies(ISSUE)).toEqual([]);
    expect(world.logger.entries.some((entry) => entry.event === 'merge.policy')).toBe(true);
  });

  it('skips an item without an open pull request', async () => {
    const world = mergeWorld();

    world.repoHost.openPullRequests.clear();

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'no-pull-request',
    });
  });

  it('re-reads the pull request right before acting and does nothing when it changed meanwhile', async () => {
    const world = mergeWorld();
    const getMergeFacts = world.repoHost.getMergeFacts.bind(world.repoHost);
    let reads = 0;

    world.repoHost.getMergeFacts = (
      repository,
      number,
    ) => {
      reads += 1;

      return reads > 2
        ? Promise.resolve({
            ...PASSING,
            unresolvedThreads: 0,
            checks: 'pending',
          })
        : getMergeFacts(
            repository,
            number,
          );
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'Nothing to do for https://github.com/acme/app/pull/9 yet (waiting).' } });
    expect(world.merger.requests).toEqual([]);
  });

  it('fails when the pull request closed between planning and acting', async () => {
    const world = mergeWorld();
    const findOpen = world.repoHost.findOpenPullRequest.bind(world.repoHost);
    let calls = 0;

    world.repoHost.findOpenPullRequest = (
      repository,
      head,
    ) => {
      calls += 1;

      return calls > 2 ? Promise.resolve(undefined) : findOpen(
        repository,
        head,
      );
    };

    expect((await tick(world.dependencies)).entries[0]?.result).toMatchObject({ outcome: { event: 'failed' } });
  });

  it('needs only its own Status on the board and no playbook', async () => {
    const world = mergeWorld();

    world.board.statusOptions = ['In review'];

    const report = await diagnose({
      config: world.dependencies.config,
      board: world.board,
      repoHost: world.repoHost,
      context: world.context,
    });

    expect(report.hasFailures).toBe(false);
    expect(world.context.selectors).toEqual([]);
  });

  it('warns about merge labels the repository lacks', async () => {
    const world = mergeWorld();

    world.repoHost.labels.set(
      'acme/app',
      new Set([
        'boardwright:agent',
        'boardwright:merge',
      ]),
    );

    const report = await diagnose({
      config: world.dependencies.config,
      board: world.board,
      repoHost: world.repoHost,
      context: world.context,
    });

    expect(report.checks.filter((check) => check.status === 'warn').map((check) => check.detail)).toEqual(['The merge label "boardwright:hold" does not exist; create it to let a person hold a pull request back.']);
  });
});

describe('the merge gatekeeper (mode: agent)', () => {
  function gatekeeperWorld(
    verdict: 'approve' | 'changes',
    facts: Partial<MergeFacts> = {},
  ): Scenario {
    const world = mergeWorld(
      facts,
      { mode: 'agent' },
    );

    world.agent.result = {
      status: 'completed',
      summary: verdict === 'approve' ? 'Nothing risky.' : 'It drops a column the API still reads.',
      pullRequest: undefined,
      review: {
        verdict,
        comments: [],
      },
      addressedThreadIds: [],
      plan: undefined,
    };

    return world;
  }

  it('merges after the gatekeeper approves, asking it read-only with the security playbook', async () => {
    const world = gatekeeperWorld('approve');
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'Merged https://github.com/acme/app/pull/9.' } });

    expect(world.agent.requests[0]).toMatchObject({
      stage: 'merge',
      task: 'review',
    });

    expect(world.agent.requests[0]?.prompt).toContain('You are the last check before boardwright merges pull request #9');

    expect(world.context.selectors).toEqual([
      {
        phase: 'V',
        agent: 'security-auditor',
      },
    ]);

    expect(world.merger.requests).toHaveLength(1);
    expect(world.workspaces.disposed).toHaveLength(1);
  });

  it('does not merge after a veto, says why once, and does not ask again for the same head', async () => {
    const world = gatekeeperWorld('changes');
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'The gatekeeper vetoed merging https://github.com/acme/app/pull/9.' } });
    expect(world.merger.requests).toEqual([]);
    expect(audits(world)).toHaveLength(1);
    expect(audits(world)[0]).toContain('It drops a column the API still reads.');

    expect(parseMergeMarker(audits(world)[0] ?? '')).toMatchObject({
      decision: 'blocked',
      key: 'gatekeeper-veto',
    });

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'up-to-date',
    });

    expect(world.agent.requests).toHaveLength(1);
  });

  it('is never asked when the policy blocks: an approval cannot override a failed condition', async () => {
    const world = gatekeeperWorld(
      'approve',
      { changedPaths: ['.github/workflows/ci.yml'] },
    );

    await tick(world.dependencies);

    expect(world.agent.requests).toEqual([]);
    expect(world.merger.requests).toEqual([]);
  });

  it.each([
    [
      'blocked',
      {
        status: 'blocked',
        summary: 'Cannot read the diff.',
        review: undefined,
      },
      'blocked',
    ],
    [
      'without a verdict',
      {
        status: 'completed',
        summary: 'Done.',
        review: undefined,
      },
      'failed',
    ],
  ] as const)('merges nothing when the gatekeeper ends %s', async (
    _case,
    result,
    event,
  ) => {
    const world = gatekeeperWorld('approve');

    world.agent.result = {
      ...world.agent.result,
      ...result,
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { event } });
    expect(world.merger.requests).toEqual([]);
    expect(audits(world)).toEqual([]);
  });

  it('merges nothing when the pull request changed while the gatekeeper ran', async () => {
    const world = gatekeeperWorld('approve');
    const run = world.agent.run.bind(world.agent);

    world.agent.run = async (request) => {
      const result = await run(request);

      world.repoHost.mergeFacts.set(
        9,
        {
          ...PASSING,
          headSha: 'def5678',
        },
      );

      return result;
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { detail: 'https://github.com/acme/app/pull/9 changed while the gatekeeper ran; nothing was merged.' } });
    expect(world.merger.requests).toEqual([]);
  });

  it('has doctor check the gatekeeper playbook', async () => {
    const world = gatekeeperWorld('approve');

    await diagnose({
      config: world.dependencies.config,
      board: world.board,
      repoHost: world.repoHost,
      context: world.context,
    });

    expect(world.context.selectors).toEqual([
      {
        phase: 'V',
        agent: 'security-auditor',
      },
    ]);
  });
});
