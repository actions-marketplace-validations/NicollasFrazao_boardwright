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
  tick,
  tickTaskList,
  type Conclusion,
  type SubIssue,
} from '../src/index.ts';

const TRIGGER = 'boardwright:agent';

const UMBRELLA_BODY = '## Scope\n\n- [ ] #8 the API\n- [ ] #9 the screen\n\nDone when both ship.';

function subIssue(
  number: number,
  overrides: Partial<SubIssue> = {},
): SubIssue {
  return {
    ref: {
      repository: ISSUE.repository,
      number,
    },
    title: `Part ${number}`,
    body: `Part of #${ISSUE.number}.`,
    labels: [TRIGGER],
    isOpen: false,
    closedAs: 'completed',
    ...overrides,
  };
}

const API_MET = {
  criterion: '#8 the API',
  verdict: 'met',
  evidence: 'src/api.ts and its test',
} as const;

const MET: Conclusion = {
  criteria: [
    API_MET,
    {
      criterion: '#9 the screen',
      verdict: 'met',
      evidence: 'src/screen.tsx',
    },
  ],
  followUps: [],
};

function concludeWorld(subIssues: readonly SubIssue[] = [
  subIssue(8),
  subIssue(9),
]): Scenario {
  const world = scenario(baseConfig({ stages: [{ id: 'conclude' }] }));

  world.board.statusOptions = [
    'Todo',
    'Ready',
    'In Progress',
    'In review',
    'Done',
  ];

  world.board.items[0] = {
    itemId: 'item-7',
    status: 'In Progress',
    issue: ISSUE,
  };

  world.repoHost.issues.set(
    keyOf(ISSUE),
    {
      ref: ISSUE,
      title: 'Deliver the feature',
      body: UMBRELLA_BODY,
      labels: [],
      isOpen: true,
      assignees: ['maintainer'],
    },
  );

  world.repoHost.labelActors.delete(keyOf(ISSUE));

  for (const each of subIssues) {
    world.repoHost.labelActors.set(
      keyOf(each.ref),
      {
        login: 'maintainer',
        permission: 'maintain',
        labelledAt: new Date('2026-01-01T00:00:00Z'),
      },
    );
  }

  world.repoHost.subIssues.set(
    keyOf(ISSUE),
    [...subIssues],
  );

  world.agent.result = {
    status: 'completed',
    summary: 'Checked.',
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: undefined,
    conclusion: MET,
  };

  return world;
}

async function umbrella(world: Scenario): Promise<{
  readonly body: string;
  readonly isOpen: boolean;
}> {
  return await world.repoHost.getIssue(ISSUE);
}

describe('the conclude stage', () => {
  it('closes the umbrella when every criterion is met, ticking the task list of its completed sub-issues', async () => {
    const world = concludeWorld();
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'succeeded',
        detail: 'Every criterion is met; closed #7.',
      },
    });

    expect(world.agent.requests[0]).toMatchObject({
      stage: 'conclude',
      task: 'conclude',
    });

    expect(world.agent.requests[0]?.prompt).toContain('# #9 Part 9 (closed as completed)');

    expect(world.context.selectors).toEqual([
      {
        phase: 'V',
        agent: 'code-reviewer',
      },
    ]);

    const [comment] = world.repoHost.bodies(ISSUE).filter((body) => body.includes('boardwright:conclude'));

    expect(comment).toMatch(/^<!-- boardwright:conclude v=1 verdict=met set=8\+9 -->\n\*\*boardwright conclude\*\* for #7/u);
    expect(comment).toContain('| #8 the API | met | src/api.ts and its test |');

    expect(await umbrella(world)).toMatchObject({
      body: '## Scope\n\n- [x] #8 the API\n- [x] #9 the screen\n\nDone when both ship.',
      isOpen: false,
    });

    expect(world.board.statusOf('item-7')).toBe('Done');
    expect(world.workspaces.pushed).toEqual([]);
    expect(world.workspaces.disposed).toHaveLength(1);
  });

  it('posts the gaps and follow-ups, keeps the umbrella open and sends the card to a person', async () => {
    const world = concludeWorld();

    world.agent.result = {
      ...world.agent.result,
      conclusion: {
        criteria: [
          API_MET,
          {
            criterion: '#9 the screen',
            verdict: 'unclear',
            evidence: 'No screen | route found',
          },
        ],
        followUps: [
          {
            title: 'Add the screen',
            body: 'The screen from v1.',
          },
        ],
      },
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'blocked',
        detail: '1 of 2 criteria are not met; the report lists them.',
      },
    });

    const [comment] = world.repoHost.bodies(ISSUE).filter((body) => body.includes('boardwright:conclude'));

    expect(comment).toMatch(/^<!-- boardwright:conclude v=1 verdict=gaps set=8\+9 -->/u);
    expect(comment).toContain(String.raw`| #9 the screen | **unclear** | No screen \| route found |`);
    expect(comment).toContain('### Add the screen\n\nThe screen from v1.');

    expect(await umbrella(world)).toMatchObject({
      body: UMBRELLA_BODY,
      isOpen: true,
    });

    expect(world.repoHost.createdIssues).toEqual([]);
    expect(world.board.statusOf('item-7')).toBe('In review');
  });

  it('does not check the same set of sub-issues twice, and checks again once a new one closes', async () => {
    const world = concludeWorld();

    world.agent.result = {
      ...world.agent.result,
      conclusion: {
        criteria: [
          {
            criterion: '#9 the screen',
            verdict: 'unmet',
            evidence: 'Nothing.',
          },
        ],
        followUps: [],
      },
    };

    await tick(world.dependencies);

    world.board.items[0] = {
      itemId: 'item-7',
      status: 'In Progress',
      issue: ISSUE,
    };

    const again = await tick(world.dependencies);

    expect(again.entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'sub-issues-checked',
    });

    world.repoHost.subIssues.set(
      keyOf(ISSUE),
      [
        subIssue(8),
        subIssue(9),
        subIssue(
          12,
          { labels: [] },
        ),
      ],
    );

    world.agent.result = {
      ...world.agent.result,
      conclusion: MET,
    };

    const third = await tick(world.dependencies);

    expect(third.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: { event: 'succeeded' },
    });

    expect(world.repoHost.bodies(ISSUE).at(-2)).toMatch(/verdict=met set=8\+9\+12 /u);
  });

  it.each([
    [
      'not-triggered',
      [],
    ],
    [
      'sub-issues-open',
      [
        subIssue(8),
        subIssue(
          9,
          {
            isOpen: true,
            closedAs: undefined,
          },
        ),
      ],
    ],
    [
      'not-triggered',
      [
        subIssue(
          8,
          { labels: [] },
        ),
      ],
    ],
  ] as const)('skips with %s', async (
    reason,
    subIssues,
  ) => {
    const world = concludeWorld(subIssues);
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.action).toEqual({
      kind: 'skip',
      reason,
    });

    expect(world.agent.requests).toEqual([]);
  });

  it('needs the trigger label on a sub-issue from someone with triage access', async () => {
    const world = concludeWorld();

    for (const number of [
      8,
      9,
    ]) {
      world.repoHost.labelActors.set(
        keyOf({
          repository: ISSUE.repository,
          number,
        }),
        {
          login: 'drive-by',
          permission: 'read',
          labelledAt: new Date('2026-01-01T00:00:00Z'),
        },
      );
    }

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'trigger-without-triage',
    });
  });

  it('fails a run whose agent checked no criterion', async () => {
    const world = concludeWorld();

    world.agent.result = {
      ...world.agent.result,
      conclusion: {
        criteria: [],
        followUps: [],
      },
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'failed',
        detail: 'The agent finished without checking any criterion.',
      },
    });

    expect((await umbrella(world)).isOpen).toBe(true);
  });
});

describe('tickTaskList', () => {
  it('ticks only unticked items naming a sub-issue closed as completed', () => {
    const body = [
      '- [ ] #8 done',
      '  * [ ] nested #9 dropped',
      '- [x] #8 already',
      '- [ ] #80 another issue',
      'Plain #8 line',
    ].join('\n');

    expect(tickTaskList(
      body,
      [
        subIssue(8),
        subIssue(
          9,
          { closedAs: 'not-planned' },
        ),
      ],
    )).toBe([
      '- [x] #8 done',
      '  * [ ] nested #9 dropped',
      '- [x] #8 already',
      '- [ ] #80 another issue',
      'Plain #8 line',
    ].join('\n'));
  });
});
