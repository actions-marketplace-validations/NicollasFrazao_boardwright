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
  diagnose,
  parseMarker,
  PLAN_MARKER,
  tick,
} from '../src/index.ts';

function refineWorld(overrides: Record<string, unknown> = {}): Scenario {
  const world = scenario(baseConfig({
    stages: [{ id: 'refine' }],
    ...overrides,
  }));

  world.board.statusOptions = [
    'Todo',
    'Refine',
    'Ready',
    'In Progress',
    'In review',
    'Done',
  ];

  world.board.items[0] = {
    itemId: 'item-7',
    status: 'Refine',
    issue: ISSUE,
  };

  world.agent.result = {
    status: 'completed',
    summary: 'Planned.',
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: '## Scope\n\nAdd the feature.\n\n## Acceptance criteria\n\n- [ ] It works.',
  };

  return world;
}

function planComments(world: Scenario): string[] {
  return world.repoHost.bodies(ISSUE).filter((body) => body.startsWith(PLAN_MARKER));
}

describe('the refine stage', () => {
  it('posts the plan on the issue as a read-only task and moves the card to Ready', async () => {
    const world = refineWorld();
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'succeeded',
        detail: 'Posted the plan on the issue.',
      },
    });

    expect(world.agent.requests[0]).toMatchObject({
      stage: 'refine',
      task: 'plan',
    });

    expect(world.agent.requests[0]?.prompt).toContain('Read only: do not change, commit or push anything.');

    expect(world.context.selectors).toEqual([
      {
        phase: 'P',
        agent: 'architect-specialist',
      },
    ]);

    expect(planComments(world)).toEqual([`${PLAN_MARKER}\n**boardwright plan** for #7\n\n## Scope\n\nAdd the feature.\n\n## Acceptance criteria\n\n- [ ] It works.`]);
    expect(world.board.statusOf('item-7')).toBe('Ready');
    expect(world.workspaces.pushed).toEqual([]);
    expect(world.workspaces.disposed).toHaveLength(1);
  });

  it('moves the card on again when the plan is in place, and plans again once a person deletes it', async () => {
    const world = refineWorld();

    await tick(world.dependencies);

    await world.board.setStatus(
      'item-7',
      'Refine',
    );

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'repair-status',
      status: 'Ready',
    });

    await world.board.setStatus(
      'item-7',
      'Refine',
    );

    const comments = world.repoHost.comments.get('acme/app#7') ?? [];

    world.repoHost.comments.set(
      'acme/app#7',
      comments.filter((comment) => !comment.body.startsWith(PLAN_MARKER)),
    );

    world.clock.advance(1000);

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'run',
      attempt: 2,
    });
  });

  it.each([
    [
      'blocked',
      {
        status: 'blocked',
        summary: 'Which API?',
        plan: undefined,
      },
      'Todo',
    ],
    [
      'failed',
      {
        status: 'completed',
        summary: 'Done.',
        plan: '   ',
      },
      'Refine',
    ],
  ] as const)('posts no plan when the run ends %s, and sends the card to %s', async (
    event,
    result,
    status,
  ) => {
    const world = refineWorld();

    world.agent.result = {
      ...world.agent.result,
      ...result,
    };

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({ outcome: { event } });
    expect(planComments(world)).toEqual([]);
    expect(world.board.statusOf('item-7')).toBe(status);
    expect(events(world).at(-1)).toBe(event);
  });

  it('waits for a person after a blocked run when the card stays where the stage starts, and goes on once the label is added again', async () => {
    const world = refineWorld({
      stages: [
        {
          id: 'refine',
          when: { status: 'Todo' },
          blocked: { status: 'Todo' },
        },
      ],
    });

    world.board.items[0] = {
      itemId: 'item-7',
      status: 'Todo',
      issue: ISSUE,
    };

    world.agent.result = {
      ...world.agent.result,
      status: 'blocked',
      summary: 'It starts only after L3 is merged.',
      plan: undefined,
    };

    expect((await tick(world.dependencies)).entries[0]?.result).toMatchObject({ outcome: { event: 'blocked' } });
    expect(world.board.statusOf('item-7')).toBe('Todo');

    world.clock.advance(60_000);

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'awaiting-person',
    });

    world.clock.advance(60_000);

    world.repoHost.labelActors.set(
      'acme/app#7',
      {
        login: 'maintainer',
        permission: 'maintain',
        labelledAt: world.clock.now(),
      },
    );

    world.clock.advance(1000);

    expect((await tick(world.dependencies)).entries[0]?.action).toEqual({
      kind: 'run',
      attempt: 2,
    });
  });

  it('says how a person lets a blocked refine try again when it blocks in the Status it starts from', async () => {
    const world = refineWorld({
      stages: [
        {
          id: 'refine',
          when: { status: 'Todo' },
          blocked: { status: 'Todo' },
        },
      ],
    });

    const report = await diagnose({
      config: world.dependencies.config,
      board: world.board,
      repoHost: world.repoHost,
      context: world.context,
    });

    expect(report.checks.filter((check) => check.subject === 'stage refine')).toEqual([
      {
        subject: 'stage refine',
        status: 'warn',
        detail: 'blocked.status is "Todo", the Status the stage starts from: a blocked or denied run waits there until a person adds the trigger label again.',
      },
    ]);
  });

  it('needs its three Status on the board', async () => {
    const world = refineWorld();

    world.board.statusOptions = [
      'Todo',
      'Ready',
    ];

    const report = await diagnose({
      config: world.dependencies.config,
      board: world.board,
      repoHost: world.repoHost,
      context: world.context,
    });

    expect(report.checks.filter((check) => check.status === 'fail').map((check) => check.detail)).toEqual(['The Status "Refine" is not an option of the board; add it, or change the stage.']);
  });
});

function events(world: Scenario): string[] {
  return world.repoHost.bodies(ISSUE).flatMap((body) => {
    const marker = parseMarker(body);

    return marker === undefined ? [] : [marker.event];
  });
}

describe('the refine stage: a plan that splits the issue', () => {
  const SPLIT = [
    {
      title: 'Part 1: the foundation',
      body: 'Scope of the foundation.',
    },
    {
      title: 'Part 2: the feature',
      body: 'Scope of the feature.',
    },
  ];

  function splitWorld(): Scenario {
    const world = refineWorld();

    world.agent.result = {
      ...world.agent.result,
      split: SPLIT,
    };

    return world;
  }

  it('opens the sub-issues in order, links them, and lists them at the end of the plan', async () => {
    const world = splitWorld();
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      outcome: {
        event: 'succeeded',
        detail: 'Posted the plan and split the issue into #500, #501.',
      },
    });

    expect(world.repoHost.createdIssues.map((draft) => draft.title)).toEqual([
      'Part 1: the foundation',
      'Part 2: the feature',
    ]);

    const [
      first,
      second,
    ] = world.repoHost.createdIssues;

    expect(first?.body).toBe('Part of #7. Sub-issue 1 of 2 from the plan on #7; the sub-issues land in order.\n\nScope of the foundation.');
    expect(second?.body).toContain('**Blocked by #500**: release it to the pipeline once that one is merged.');
    expect(first?.assignees).toEqual(world.repoHost.issues.get(keyOf(ISSUE))?.assignees);

    expect((await world.repoHost.listSubIssues(ISSUE)).map((subIssue) => subIssue.ref.number)).toEqual([
      500,
      501,
    ]);

    expect(world.repoHost.issues.get('acme/app#500')?.labels).toEqual([]);

    const plan = planComments(world)[0] ?? '';

    expect(plan).toContain('## Sub-issues');
    expect(plan).toContain('1. #500 Part 1: the foundation\n2. #501 Part 2: the feature');
    expect(world.agent.requests[0]?.prompt).toContain('list the sub-issues in the report\'s `split`');
  });

  it('opens only the parts a run that failed half way left out, and none twice', async () => {
    const world = splitWorld();

    world.repoHost.issues.set(
      'acme/app#600',
      {
        ref: {
          repository: 'acme/app',
          number: 600,
        },
        title: 'Part 1: the foundation',
        body: '',
        labels: [],
        isOpen: true,
        assignees: [],
      },
    );

    await world.repoHost.addSubIssue(
      ISSUE,
      {
        repository: 'acme/app',
        number: 600,
      },
    );

    await tick(world.dependencies);

    expect(world.repoHost.createdIssues.map((draft) => draft.title)).toEqual(['Part 2: the feature']);
    expect(world.repoHost.createdIssues[0]?.body).toContain('**Blocked by #600**');
  });

  it('treats a split of one part as no split', async () => {
    const world = refineWorld();

    world.agent.result = {
      ...world.agent.result,
      split: [SPLIT[0] ?? {
        title: '',
        body: '',
      }],
    };

    await tick(world.dependencies);

    expect(world.repoHost.createdIssues).toEqual([]);
    expect(planComments(world)[0]).not.toContain('## Sub-issues');
  });
});
