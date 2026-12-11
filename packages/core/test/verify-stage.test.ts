import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  buildVerifyScript,
  formatMarker,
  formatVerifyMarker,
  parseMarker,
  parseVerifyMarker,
  stageLimits,
  tick,
  type MergeFacts,
  type VerifyStageConfig,
} from '../src/index.ts';

const PULL_REQUEST = {
  repository: 'acme/app',
  number: 9,
};

const HEAD = 'abc1234';

const FACTS: MergeFacts = {
  pullRequestId: 'PR_9',
  headSha: HEAD,
  isDraft: false,
  labels: [],
  checks: 'passing',
  mergeability: 'mergeable',
  unresolvedThreads: 0,
  agentVerdict: 'approve',
  verifyResult: undefined,
  changedLines: 10,
  changedPaths: ['src/feature.ts'],
  isAutoMergeEnabled: false,
};

function verifyStage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'verify',
    start: 'php artisan serve --port=8000',
    waitForPort: 8000,
    run: 'make e2e',
    stop: 'php artisan down',
    passEnvironment: ['DB_SOCKET'],
    ...overrides,
  };
}

function verifyWorld(
  stage: Record<string, unknown> = verifyStage(),
  facts: Partial<MergeFacts> = {},
): Scenario {
  const world = scenario(baseConfig({ stages: [stage] }));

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
      headSha: HEAD,
    },
  );

  world.repoHost.mergeFacts.set(
    9,
    {
      ...FACTS,
      ...facts,
    },
  );

  world.workspaces.startSha = HEAD;

  return world;
}

function stageOf(world: Scenario): VerifyStageConfig {
  const [stage] = world.dependencies.config.stages;

  if (stage?.id !== 'verify') {
    throw new Error('The world has no verify stage first');
  }

  return stage;
}

describe('the verify stage', () => {
  it('runs the config\'s commands on the approved head and records a pass for that head on the pull request', async () => {
    const world = verifyWorld();
    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'succeeded',
        detail: 'Verified https://github.com/acme/app/pull/9 at abc1234: passed.',
      },
    });

    expect(world.shell.requests).toEqual([
      {
        cwd: '/work/worktrees/agent/issue-7',
        script: buildVerifyScript(stageOf(world)),
        timeoutMs: 3_600_000,
        passEnvironment: ['DB_SOCKET'],
        network: 'local',
      },
    ]);

    const [comment = ''] = world.repoHost.bodies(PULL_REQUEST);

    expect(parseVerifyMarker(comment)).toEqual({
      result: 'passed',
      headSha: HEAD,
    });

    expect(comment).toContain('`make e2e` exited with 0 on abc1234.');
    expect(comment).toContain('All checks passed.');
    expect(world.workspaces.disposed).toHaveLength(1);

    // The same result, as a check a ruleset can require.
    expect(world.repoHost.commitStatuses).toEqual([
      {
        repository: 'acme/app',
        sha: HEAD,
        context: 'boardwright/verify',
        state: 'success',
        description: 'make e2e passed',
      },
    ]);

    // The card stays where it is: the merge stage reads the result.
    expect(world.board.moves).toEqual([]);
  });

  it('records the result and says why when the commit status cannot be set, and cuts a long status line', async () => {
    const world = verifyWorld(verifyStage({ run: `make ${'e2e-'.repeat(50)}` }));

    world.shell.result = {
      exitCode: 2,
      output: 'FAILED',
      isTimedOut: false,
    };

    await tick(world.dependencies);

    const [status] = world.repoHost.commitStatuses;

    expect(status?.state).toBe('failure');
    expect(status?.description).toHaveLength(140);
    expect(status?.description.endsWith('…')).toBe(true);

    const denied = verifyWorld();

    denied.repoHost.commitStatusError = new Error('Resource not accessible by integration');

    const report = await tick(denied.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'succeeded',
        detail: 'Verified https://github.com/acme/app/pull/9 at abc1234: passed. The boardwright/verify status was not set: Resource not accessible by integration',
      },
    });

    expect(parseVerifyMarker(denied.repoHost.bodies(PULL_REQUEST)[0] ?? '')?.result).toBe('passed');
  });

  it('records a failure with the end of the output, fenced so the output cannot close the fence', async () => {
    const world = verifyWorld();

    world.shell.result = {
      exitCode: 2,
      output: `${'x'.repeat(20_000)}\n\`\`\`\nFAILED tests/LoginTest.php`,
      isTimedOut: false,
    };

    await tick(world.dependencies);

    const [comment = ''] = world.repoHost.bodies(PULL_REQUEST);

    expect(parseVerifyMarker(comment)?.result).toBe('failed');
    expect(comment).toContain('`make e2e` exited with 2 on abc1234.');
    expect(comment).toContain('````text\n…');
    expect(comment).toContain('FAILED tests/LoginTest.php\n````');
    expect(comment.length).toBeLessThan(13_000);
  });

  it('says when the check timed out or could not run, and shows the first line of a longer command', async () => {
    const timedOut = verifyWorld(verifyStage({
      run: 'composer install\nmake e2e',
      timeoutMinutes: 20,
    }));

    timedOut.shell.result = {
      exitCode: undefined,
      output: '',
      isTimedOut: true,
    };

    await tick(timedOut.dependencies);

    expect(timedOut.repoHost.bodies(PULL_REQUEST)[0]).toContain('`composer install …` timed out after 20 minutes on abc1234.');
    expect(timedOut.repoHost.bodies(PULL_REQUEST)[0]).toContain('(no output)');

    const notRun = verifyWorld(verifyStage({ run: 'echo `date`' }));

    notRun.shell.result = {
      exitCode: undefined,
      output: 'spawn bash ENOENT',
      isTimedOut: false,
    };

    await tick(notRun.dependencies);

    expect(notRun.repoHost.bodies(PULL_REQUEST)[0]).toContain('`` echo `date` `` could not run on abc1234.');
  });

  it('runs prepare with the allowed hosts first, then the check with the local machine only, within one time limit', async () => {
    const world = verifyWorld(verifyStage({
      prepare: 'composer install\nnpm ci',
      timeoutMinutes: 20,
    }));

    const run = world.shell.run.bind(world.shell);

    // prepare takes five minutes of the twenty.
    world.shell.run = async (request) => {
      const result = await run(request);

      world.clock.advance(300_000);

      return result;
    };

    await tick(world.dependencies);

    expect(world.shell.requests.map((request) => [
      request.network,
      request.timeoutMs,
    ])).toEqual([
      [
        'allowed',
        1_200_000,
      ],
      [
        'local',
        900_000,
      ],
    ]);

    expect(world.shell.requests[0]?.script).toBe('# Built by the boardwright verify stage from the pipeline config.\nset -u\n(\ncomposer install\nnpm ci\n)\n');
    expect(parseVerifyMarker(world.repoHost.bodies(PULL_REQUEST)[0] ?? '')?.result).toBe('passed');
  });

  it('records a failed prepare as the result and does not run the check', async () => {
    const world = verifyWorld(verifyStage({ prepare: 'composer install\nnpm ci' }));

    world.shell.result = {
      exitCode: 1,
      output: 'Could not resolve host: repo.packagist.org',
      isTimedOut: false,
    };

    await tick(world.dependencies);

    expect(world.shell.requests).toHaveLength(1);

    const [comment = ''] = world.repoHost.bodies(PULL_REQUEST);

    expect(parseVerifyMarker(comment)?.result).toBe('failed');
    expect(comment).toContain('`composer install … (prepare)` exited with 1 on abc1234.');
    expect(comment).toContain('Could not resolve host');

    expect(world.repoHost.commitStatuses.map((status) => [
      status.state,
      status.description,
    ])).toEqual([
      [
        'failure',
        'composer install … (prepare) exited with 1',
      ],
    ]);
  });

  it('times the check out without running it when prepare used the whole limit, and gives the check the network when allowed', async () => {
    const world = verifyWorld(verifyStage({
      prepare: 'composer install',
      allowNetwork: true,
      timeoutMinutes: 20,
    }));

    const run = world.shell.run.bind(world.shell);

    world.shell.run = async (request) => {
      const result = await run(request);

      world.clock.advance(1_200_000);

      return result;
    };

    await tick(world.dependencies);

    expect(world.shell.requests.map((request) => request.network)).toEqual(['allowed']);
    expect(world.repoHost.bodies(PULL_REQUEST)[0]).toContain('`make e2e` timed out after 20 minutes on abc1234.');

    const open = verifyWorld(verifyStage({ allowNetwork: true }));

    await tick(open.dependencies);

    expect(open.shell.requests.map((request) => request.network)).toEqual(['allowed']);
  });

  it('waits for an approving review of the head, without checking anything out', async () => {
    for (const agentVerdict of [
      undefined,
      'changes',
    ] as const) {
      const world = verifyWorld(
        verifyStage(),
        { agentVerdict },
      );

      const report = await tick(world.dependencies);

      expect(report.entries[0]?.action).toEqual({
        kind: 'skip',
        reason: 'verify-waiting',
      });

      expect(world.workspaces.prepared).toEqual([]);
    }
  });

  it('leaves a head that already has a result, and skips an issue without a pull request', async () => {
    const verified = verifyWorld(
      verifyStage(),
      { verifyResult: 'failed' },
    );

    for (const event of [
      'started',
      'succeeded',
    ] as const) {
      verified.repoHost.store(
        ISSUE,
        formatMarker({
          stage: 'verify',
          attempt: 1,
          event,
          runId: 'r1',
        }),
      );
    }

    const report = await tick(verified.dependencies);

    expect(report.entries[0]?.action.kind).toBe('skip');
    expect(verified.shell.requests).toEqual([]);

    const withoutPullRequest = verifyWorld();

    withoutPullRequest.repoHost.openPullRequests.clear();

    expect((await tick(withoutPullRequest.dependencies)).entries[0]?.action).toEqual({
      kind: 'skip',
      reason: 'no-pull-request',
    });
  });

  it('fails without a comment when the branch moved after the pull request was read, so a later tick verifies the new head', async () => {
    const world = verifyWorld();

    world.workspaces.startSha = 'def5678';

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'failed',
        detail: 'agent/issue-7 moved from abc1234 to def5678; a later tick verifies the new head.',
      },
    });

    expect(world.repoHost.bodies(PULL_REQUEST)).toEqual([]);
    expect(world.repoHost.commitStatuses).toEqual([]);
    expect(world.shell.requests).toEqual([]);
    expect(world.workspaces.disposed).toHaveLength(1);
    expect(world.repoHost.bodies(ISSUE).map((body) => parseMarker(body)?.event)).toContain('failed');
  });

  it('records a failed run without a result and disposes the worktree when the shell throws', async () => {
    const world = verifyWorld();

    world.shell.run = () => Promise.reject(new Error('bwrap: setting up uid map: Permission denied'));

    const report = await tick(world.dependencies);

    expect(report.entries[0]?.result).toMatchObject({
      kind: 'completed',
      outcome: {
        event: 'failed',
        detail: 'The run stopped with an error: bwrap: setting up uid map: Permission denied',
      },
    });

    expect(world.repoHost.bodies(PULL_REQUEST)).toEqual([]);
    expect(world.workspaces.disposed).toHaveLength(1);
  });

  it('runs on the guard rails\' turn limit, which it does not use, and its own time limit', () => {
    const config = baseConfig({
      stages: [verifyStage({ timeoutMinutes: 15 })],
    });

    const [stage] = config.stages;

    if (stage === undefined) {
      throw new Error('No stage');
    }

    expect(stageLimits(
      config,
      stage,
    )).toMatchObject({
      maxTurns: 80,
      timeoutMs: 900_000,
    });
  });
});

describe('the verify marker', () => {
  it('reads back what it writes, and nothing it does not know', () => {
    const marker = {
      result: 'failed',
      headSha: HEAD,
    } as const;

    expect(parseVerifyMarker(`${formatVerifyMarker(marker)}\ntext`)).toEqual(marker);
    expect(parseVerifyMarker('<!-- boardwright:verify v=2 result=passed head=abc1234 -->')).toBeUndefined();
    expect(parseVerifyMarker('<!-- boardwright:verify v=1 result=skipped head=abc1234 -->')).toBeUndefined();
    expect(parseVerifyMarker('no marker')).toBeUndefined();
  });
});

/**
 * Runs a built script in a temporary checkout with Bash, as the shell would but without the sandbox.
 *
 * @throws {@link Error} when the stage is not a verify stage, which fails the test.
 */
function runScript(stage: Record<string, unknown>): {
  readonly status: number | null;
  readonly output: string;
  readonly directory: string;
} {
  const [config] = baseConfig({ stages: [stage] }).stages;

  if (config?.id !== 'verify') {
    throw new Error('Not a verify stage');
  }

  const directory = mkdtempSync(join(
    tmpdir(),
    'verify-script-',
  ));

  const path = join(
    directory,
    'verify.sh',
  );

  writeFileSync(
    path,
    buildVerifyScript(config),
  );

  const result = spawnSync(
    '/bin/bash',
    [path],
    {
      cwd: directory,
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    directory,
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();

    server.listen(
      0,
      '127.0.0.1',
      () => {
        const address = server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;

        server.close(() => {
          resolve(port);
        });
      },
    );
  });
}

describe('buildVerifyScript', () => {
  it('starts the application, waits for its port, runs the check, then runs stop and ends the application', async () => {
    const port = await freePort();
    const server = `node -e "require('http').createServer((q, s) => s.end('up')).listen(${port}, '127.0.0.1')"`;

    const result = runScript({
      id: 'verify',
      start: server,
      waitForPort: port,
      run: `node -e "fetch('http://127.0.0.1:${port}/').then((r) => r.text()).then((t) => { console.log('got', t); process.exit(t === 'up' ? 0 : 1); })"`,
      stop: 'echo stopping > stopped.txt',
    });

    expect(result.output).toContain('got up');
    expect(result.output).toContain('== stop');
    expect(result.status).toBe(0);

    expect(readFileSync(
      join(
        result.directory,
        'stopped.txt',
      ),
      'utf8',
    )).toBe('stopping\n');

    // The application was stopped with its process group: the port is free again.
    await expect(new Promise((
      resolve,
      reject,
    ) => {
      const probe = createServer();

      probe.once(
        'error',
        reject,
      );

      probe.listen(
        port,
        '127.0.0.1',
        () => {
          probe.close(() => {
            resolve('free');
          });
        },
      );
    })).resolves.toBe('free');
  });

  it('exits with the check\'s code and shows the end of the application\'s output when the check fails', () => {
    const result = runScript({
      id: 'verify',
      start: 'echo "server log line"; sleep 30',
      run: 'echo checking; exit 3',
    });

    expect(result.status).toBe(3);
    expect(result.output).toContain('checking');
    expect(result.output).toContain('== start output (last 50 lines)');
    expect(result.output).toContain('server log line');
  });

  it('stops early when the application exits before its port opens, or the port never opens', async () => {
    const port = await freePort();

    const exited = runScript({
      id: 'verify',
      start: 'echo "missing key"; exit 1',
      waitForPort: port,
      run: 'echo never',
    });

    expect(exited.status).toBe(125);
    expect(exited.output).toContain(`The start command exited before port ${port} accepted connections.`);
    expect(exited.output).toContain('missing key');
    expect(exited.output).not.toContain('never');

    const silent = runScript({
      id: 'verify',
      start: 'sleep 30',
      waitForPort: port,
      readyTimeoutSeconds: 1,
      run: 'echo never',
    });

    expect(silent.status).toBe(124);
    expect(silent.output).toContain(`Port ${port} did not accept connections within 1 seconds.`);
  });

  it('runs only the check when there is nothing to start', () => {
    const result = runScript({
      id: 'verify',
      run: 'echo alone',
    });

    expect(result.status).toBe(0);
    expect(result.output).toBe('== run\nalone\n');
  });
});
