import {
  implementBranch,
  selectAgent,
  type ImplementRun,
  type ImplementStageDependencies,
  type StageOutcome,
} from './implement-stage.ts';
import type {
  Issue,
  RepoHostPort,
} from './ports.ts';
import { buildPlanPrompt } from './prompt.ts';
import {
  openSubIssues,
  splitOf,
  splitSection,
} from './split-issue.ts';

/** The hidden marker that starts a plan comment; deleting the comment asks for a new plan. */
export const PLAN_MARKER = '<!-- boardwright:plan v=1 -->';

/** Whether the issue still carries a plan the pipeline posted. */
export async function hasPlan(
  repoHost: RepoHostPort,
  issue: Issue,
): Promise<boolean> {
  const comments = await repoHost.listComments(issue.ref);

  return comments.some((comment) => comment.body.startsWith(PLAN_MARKER));
}

/**
 * Runs the refine stage: an agent reads the repository and the issue and writes a plan, which the
 * pipeline posts as a comment on the issue. When the plan splits the issue, the pipeline opens the
 * sub-issues first and lists them at the end of the plan; the implement stage then leaves the issue alone.
 *
 * @remarks
 * The plan is a comment, not a file: the portfolio repositories ignore `.context/plans/` as dotcontext's
 * local state, so a plan written there would never reach a pull request. The worktree is only read.
 */
export async function runRefineStage(
  dependencies: ImplementStageDependencies,
  run: ImplementRun,
): Promise<StageOutcome> {
  const repository = run.issue.ref.repository;

  const workspace = await dependencies.workspaces.prepare({
    repository,
    branch: implementBranch(run.issue.ref.number),
    base: await dependencies.repoHost.getDefaultBranch(repository),
  });

  try {
    const context = await dependencies.context.load(
      workspace.path,
      {
        phase: run.stage.context.phase,
        agent: selectAgent(
          run.stage,
          run.issue.labels,
        ),
      },
    );

    const result = await dependencies.agent.run({
      stage: run.stage.id,
      task: 'plan',
      cwd: workspace.path,
      prompt: buildPlanPrompt({
        issue: run.issue,
        context,
      }),
      maxTurns: run.maxTurns,
      timeoutMs: run.timeoutMs,
      deniedPaths: run.deniedPaths,
      model: run.model,
    });

    if (result.status !== 'completed') {
      return outcome(
        result.status,
        result.summary,
      );
    }

    const plan = result.plan?.trim() ?? '';

    if (plan === '') {
      return outcome(
        'failed',
        'The agent finished without a plan.',
      );
    }

    const subIssues = await openSubIssues(
      dependencies.repoHost,
      run.issue,
      splitOf(result.split),
    );

    const section = subIssues.length === 0 ? '' : `\n\n${splitSection(
      run.issue,
      subIssues,
    )}`;

    await dependencies.repoHost.addComment(
      run.issue.ref,
      `${PLAN_MARKER}\n**boardwright plan** for #${run.issue.ref.number}\n\n${plan}${section}`,
    );

    const numbers = subIssues.map((subIssue) => '#' + String(subIssue.ref.number)).join(', ');

    return outcome(
      'succeeded',
      subIssues.length === 0 ? 'Posted the plan on the issue.' : `Posted the plan and split the issue into ${numbers}.`,
    );
  } finally {
    await dependencies.workspaces.dispose(workspace);
  }
}

function outcome(
  event: StageOutcome['event'],
  detail: string,
): StageOutcome {
  return {
    event,
    detail,
    pullRequest: undefined,
  };
}
