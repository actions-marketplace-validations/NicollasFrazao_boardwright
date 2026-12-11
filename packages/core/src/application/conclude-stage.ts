import {
  implementBranch,
  selectAgent,
  type ImplementRun,
  type ImplementStageDependencies,
  type StageOutcome,
} from './implement-stage.ts';
import type {
  CheckedCriterion,
  Conclusion,
  Issue,
  RepoHostPort,
  SubIssue,
} from './ports.ts';
import { buildConcludePrompt } from './prompt.ts';

/** The start of a conclude report; the verdict and the checked set of sub-issues follow (ADR 0009). */
const CONCLUDE_MARKER_PREFIX = '<!-- boardwright:conclude v=1 ';

const CONCLUDE_MARKER = /^<!-- boardwright:conclude v=1 verdict=(?<verdict>met|gaps) set=(?<set>[\d+]*) -->/u;

/** Why the conclude stage does not apply to an issue right now. */
export type ConcludePrecondition = 'sub-issues-open' | 'sub-issues-checked';

/** The verdict of a conclude report. */
type ConcludeVerdict = 'met' | 'gaps';

/** The newest conclude report on an issue, as its marker records it. */
interface ConcludeReport {
  readonly verdict: ConcludeVerdict;
  readonly set: string;
}

/** The marker that starts a conclude report on the given set of sub-issues. */
export function concludeMarker(
  verdict: ConcludeVerdict,
  subIssues: readonly SubIssue[],
): string {
  return `${CONCLUDE_MARKER_PREFIX}verdict=${verdict} set=${subIssueSet(subIssues)} -->`;
}

/** The sub-issue numbers, sorted and joined by `+`: what a report was checked against. */
export function subIssueSet(subIssues: readonly SubIssue[]): string {
  return subIssues.map((subIssue) => subIssue.ref.number).toSorted((
    first,
    second,
  ) => first - second).join('+');
}

/**
 * Whether the conclude stage applies: every sub-issue is closed, and no report found gaps in this same set
 * already. A new sub-issue, such as a follow-up, changes the set. An issue with no sub-issue never gets
 * here: none carries the trigger label.
 */
export async function concludePrecondition(
  repoHost: RepoHostPort,
  issue: Issue,
): Promise<ConcludePrecondition | undefined> {
  const subIssues = await repoHost.listSubIssues(issue.ref);

  if (subIssues.some((subIssue) => subIssue.isOpen)) {
    return 'sub-issues-open';
  }

  const report = latestReport(await repoHost.listComments(issue.ref));

  return report?.verdict === 'gaps' && report.set === subIssueSet(subIssues) ? 'sub-issues-checked' : undefined;
}

/** The sub-issues of an umbrella issue: the issues whose trigger label releases the conclude stage. */
export function concludeTriggers(
  repoHost: RepoHostPort,
  issue: Issue,
): Promise<SubIssue[]> {
  return repoHost.listSubIssues(issue.ref);
}

/**
 * Runs the conclude stage: an agent checks the umbrella issue's criteria against the default branch. When
 * every one is met, the pipeline posts the report, ticks the task-list items of the closed sub-issues and
 * closes the issue; otherwise it posts the gaps and the suggested follow-ups for a person, and opens nothing.
 *
 * @remarks
 * The worktree is only read. The report is posted before the issue closes, so a close that fails leaves the
 * report and a later run closes it.
 */
export async function runConcludeStage(
  dependencies: ImplementStageDependencies,
  run: ImplementRun,
): Promise<StageOutcome> {
  const {
    issue,
  } = run;

  const subIssues = await dependencies.repoHost.listSubIssues(issue.ref);

  const workspace = await dependencies.workspaces.prepare({
    repository: issue.ref.repository,
    branch: implementBranch(issue.ref.number),
    base: await dependencies.repoHost.getDefaultBranch(issue.ref.repository),
  });

  try {
    const context = await dependencies.context.load(
      workspace.path,
      {
        phase: run.stage.context.phase,
        agent: selectAgent(
          run.stage,
          issue.labels,
        ),
      },
    );

    const result = await dependencies.agent.run({
      stage: run.stage.id,
      task: 'conclude',
      cwd: workspace.path,
      prompt: buildConcludePrompt({
        issue,
        subIssues,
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

    const conclusion = result.conclusion;

    if (
      conclusion === undefined
      || conclusion.criteria.length === 0
    ) {
      return outcome(
        'failed',
        'The agent finished without checking any criterion.',
      );
    }

    const isMet = conclusion.criteria.every((criterion) => criterion.verdict === 'met');

    await dependencies.repoHost.addComment(
      issue.ref,
      reportBody(
        issue,
        subIssues,
        conclusion,
        isMet,
      ),
    );

    if (!isMet) {
      return outcome(
        'blocked',
        `${conclusion.criteria.filter((criterion) => criterion.verdict !== 'met').length} of ${conclusion.criteria.length} criteria are not met; the report lists them.`,
      );
    }

    const ticked = tickTaskList(
      issue.body,
      subIssues,
    );

    if (ticked !== issue.body) {
      await dependencies.repoHost.updateIssueBody(
        issue.ref,
        ticked,
      );
    }

    await dependencies.repoHost.closeIssue(issue.ref);

    return outcome(
      'succeeded',
      `Every criterion is met; closed #${issue.ref.number}.`,
    );
  } finally {
    await dependencies.workspaces.dispose(workspace);
  }
}

/**
 * Ticks the unticked task-list items that name a sub-issue closed as completed. An item that names one
 * closed as not planned stays as it is: that sub-issue delivered nothing.
 */
export function tickTaskList(
  body: string,
  subIssues: readonly SubIssue[],
): string {
  const completed = new Set(subIssues.filter((subIssue) => subIssue.closedAs === 'completed').map((subIssue) => subIssue.ref.number));

  return body.split('\n').map((line) => tickLine(
    line,
    completed,
  )).join('\n');
}

/** The line with its box ticked when it is an unticked task-list item naming one of the numbers. */
function tickLine(
  line: string,
  completed: ReadonlySet<number>,
): string {
  const item = /^(?<indent>[ \t]*[-*+] )\[ \]/u.exec(line);

  if (item?.groups?.indent === undefined) {
    return line;
  }

  const named = (line.match(/#\d+/gu) ?? []).some((reference) => completed.has(Number(reference.slice(1))));

  return named ? `${item.groups.indent}[x]${line.slice(item[0].length)}` : line;
}

function latestReport(comments: readonly { readonly body: string }[]): ConcludeReport | undefined {
  for (const comment of comments.toReversed()) {
    const groups = CONCLUDE_MARKER.exec(comment.body)?.groups;

    if (
      groups?.verdict !== undefined
      && groups.set !== undefined
    ) {
      return {
        verdict: groups.verdict === 'met' ? 'met' : 'gaps',
        set: groups.set,
      };
    }
  }

  return undefined;
}

const VERDICT_LABELS: Record<CheckedCriterion['verdict'], string> = {
  met: 'met',
  unmet: '**unmet**',
  unclear: '**unclear**',
};

function reportBody(
  issue: Issue,
  subIssues: readonly SubIssue[],
  conclusion: Conclusion,
  isMet: boolean,
): string {
  const numbers = subIssues.map((subIssue) => `#${subIssue.ref.number}`).join(', ');

  return [
    concludeMarker(
      isMet ? 'met' : 'gaps',
      subIssues,
    ),
    `**boardwright conclude** for #${issue.ref.number}, checked against the default branch after ${numbers}`,
    '',
    isMet ? 'Every criterion is met, so the pipeline closes the issue.' : 'Some criteria are not met, so the issue stays open for a person to decide. The pipeline opened nothing; the follow-ups below are suggestions.',
    '',
    '| Criterion | Verdict | Evidence |',
    '| --- | --- | --- |',
    ...conclusion.criteria.map((criterion) => `| ${cell(criterion.criterion)} | ${VERDICT_LABELS[criterion.verdict]} | ${cell(criterion.evidence)} |`),
    ...isMet || conclusion.followUps.length === 0 ? [] : [
      '',
      '## Suggested follow-ups',
      '',
      'Add one as a sub-issue of this issue to have it checked again once it closes.',
      ...conclusion.followUps.flatMap((followUp) => [
        '',
        `### ${followUp.title.trim()}`,
        '',
        followUp.body.trim(),
      ]),
    ],
  ].join('\n');
}

/** Text safe in one Markdown table cell: no line breaks, no column separators. */
function cell(text: string): string {
  return text.split('\n').map((line) => line.trim()).filter((line) => line !== '').join(' ').replaceAll(
    '|',
    String.raw`\|`,
  );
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
