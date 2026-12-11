import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  DEFAULT_DENIED_PATHS,
  InvalidConfigError,
  parsePipelineConfig,
  stageLimits,
} from '../src/index.ts';
import {
  baseConfig,
  firstStage,
} from '@boardwright/testing';

describe('parsePipelineConfig', () => {
  it('fills every default the docs promise', () => {
    const config = baseConfig();

    expect(config.trigger).toEqual({
      label: 'boardwright:agent',
      requireTriage: true,
    });

    expect(config.concurrency).toBe(1);
    expect(config.provider.name).toBe('claude');
    expect(config.git).toEqual({});

    expect(config.guardRails).toEqual({
      deniedPaths: DEFAULT_DENIED_PATHS,
      maxTurns: 80,
      timeoutMinutes: 60,
      maxAttempts: 3,
    });

    expect(config.board).toEqual({
      addNewIssues: false,
      newIssueWindowDays: 2,
      inferFields: [],
      followSubIssues: false,
      parents: {
        notStarted: [
          'Todo',
          'Ready',
        ],
        started: [
          'In Progress',
          'In review',
        ],
        status: 'In Progress',
      },
    });

    expect(config.stages[0]).toEqual({
      id: 'implement',
      when: { status: 'Ready' },
      claim: { status: 'In Progress' },
      done: { status: 'In review' },
      blocked: { status: 'Todo' },
      context: {
        phase: 'E',
        agent: 'feature-developer',
        agentByLabel: { bug: 'bug-fixer' },
      },
    });
  });

  it('reports every problem with the path of the field', () => {
    const parse = (): unknown => parsePipelineConfig({
      project: { owner: 'acme' },
      repositories: ['not-a-repository'],
      stages: [],
      extra: true,
    });

    expect(parse).toThrow(InvalidConfigError);

    try {
      parse();
    } catch (error) {
      const problems = (error as InvalidConfigError).problems.join('\n');

      expect(problems).toContain('project.number');
      expect(problems).toContain('repositories.0: expected owner/name');
      expect(problems).toContain('stages');
      expect(problems).toContain('extra');
    }
  });

  it('rejects an unknown stage and a stage listed twice', () => {
    expect(() => baseConfig({ stages: [{ id: 'deploy' }] })).toThrow(InvalidConfigError);

    expect(() => baseConfig({
      stages: [
        { id: 'implement' },
        { id: 'implement' },
      ],
    })).toThrow(/each stage may appear once/u);
  });
});

describe('the verify stage config', () => {
  it('fills its defaults, and the merge stage does not require it unless asked', () => {
    const config = baseConfig({
      stages: [
        {
          id: 'verify',
          run: 'make e2e',
        },
        { id: 'merge' },
      ],
    });

    expect(config.stages[0]).toEqual({
      id: 'verify',
      when: { status: 'In review' },
      run: 'make e2e',
      allowNetwork: false,
      readyTimeoutSeconds: 120,
      passEnvironment: [],
    });

    expect(config.stages[1]).toMatchObject({ require: { verify: false } });
  });

  it('needs a command, a start command to wait for, a real port and variable names', () => {
    const problems = (stage: Record<string, unknown>): string => {
      try {
        baseConfig({ stages: [stage] });
      } catch (error) {
        return (error as InvalidConfigError).problems.join('\n');
      }

      return '';
    };

    expect(problems({ id: 'verify' })).toContain('stages.0.run');

    expect(problems({
      id: 'verify',
      run: '   ',
    })).toContain('stages.0.run');

    expect(problems({
      id: 'verify',
      run: 'make e2e',
      waitForPort: 8000,
    })).toContain('stages.0.waitForPort: waitForPort needs a start command');

    expect(problems({
      id: 'verify',
      start: 'php artisan serve',
      run: 'make e2e',
      waitForPort: 70_000,
    })).toContain('stages.0.waitForPort');

    expect(problems({
      id: 'verify',
      run: 'make e2e',
      passEnvironment: ['db socket'],
    })).toContain('stages.0.passEnvironment.0: expected an environment variable name');

    expect(problems({
      id: 'verify',
      run: 'make e2e',
      maxTurns: 10,
    })).toContain('maxTurns');
  });
});

describe('stageLimits', () => {
  it('uses the guard rails unless the stage overrides them, with a grace period before a run is stale', () => {
    const config = baseConfig({
      guardRails: { timeoutMinutes: 30 },
      stages: [
        {
          id: 'implement',
          maxAttempts: 5,
        },
      ],
    });

    expect(stageLimits(
      config,
      firstStage(config),
    )).toEqual({
      maxTurns: 80,
      timeoutMs: 30 * 60_000,
      maxAttempts: 5,
      staleAfterMs: 35 * 60_000,
    });
  });
});
