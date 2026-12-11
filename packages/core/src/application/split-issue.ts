import type { IssueRef } from '../domain/pipeline.ts';
import type {
  Issue,
  PlannedSubIssue,
  RepoHostPort,
} from './ports.ts';

/** A split needs two parts at least: one part is the issue itself, not a split. */
const MIN_SPLIT_PARTS = 2;

/** A sub-issue the refine stage opened or found, with its title. */
export interface OpenedSubIssue {
  readonly ref: IssueRef;
  readonly title: string;
}

/** The parts of a plan's split, or none when the plan keeps the issue in one pull request. */
export function splitOf(parts: readonly PlannedSubIssue[] | undefined): readonly PlannedSubIssue[] {
  return parts !== undefined && parts.length >= MIN_SPLIT_PARTS ? parts : [];
}

/**
 * Opens the sub-issues a plan split the issue into, in order, and links each one to the issue.
 *
 * @remarks
 * Safe to repeat: a part whose title an existing sub-issue of the issue already has is not opened again,
 * so a run that failed half way finishes the split instead of doubling it. Each body says which issue it
 * is part of and, from the second on, which sub-issue blocks it. None is labelled: releasing work to an
 * agent stays a person's decision.
 */
export async function openSubIssues(
  repoHost: RepoHostPort,
  issue: Issue,
  parts: readonly PlannedSubIssue[],
): Promise<OpenedSubIssue[]> {
  const existing = new Map((await repoHost.listSubIssues(issue.ref)).map((subIssue) => [
    subIssue.title,
    subIssue.ref,
  ]));

  const opened: OpenedSubIssue[] = [];

  for (const [
    index,
    part,
  ] of parts.entries()) {
    const ref = existing.get(part.title) ?? await openSubIssue(
      repoHost,
      issue,
      {
        part,
        position: index + 1,
        total: parts.length,
        blockedBy: opened.at(-1)?.ref,
      },
    );

    opened.push({
      ref,
      title: part.title,
    });
  }

  return opened;
}

/** The section the plan comment ends with when the issue was split. */
export function splitSection(
  issue: Issue,
  subIssues: readonly OpenedSubIssue[],
): string {
  return [
    '## Sub-issues',
    '',
    `The issue is split into ${subIssues.length} sub-issues, one pull request each; the pipeline does not implement #${issue.ref.number} itself. Release each sub-issue with the trigger label once the one before it is merged.`,
    '',
    ...subIssues.map((
      subIssue,
      index,
    ) => `${index + 1}. #${subIssue.ref.number} ${subIssue.title}`),
  ].join('\n');
}

/** Where a part sits in the split, and the sub-issue opened before it. */
interface PartPlace {
  readonly part: PlannedSubIssue;
  readonly position: number;
  readonly total: number;
  readonly blockedBy: IssueRef | undefined;
}

async function openSubIssue(
  repoHost: RepoHostPort,
  issue: Issue,
  place: PartPlace,
): Promise<IssueRef> {
  const ref = await repoHost.createIssue({
    repository: issue.ref.repository,
    title: place.part.title,
    body: subIssueBody(
      issue,
      place,
    ),
    assignees: issue.assignees,
  });

  await repoHost.addSubIssue(
    issue.ref,
    ref,
  );

  return ref;
}

function subIssueBody(
  issue: Issue,
  place: PartPlace,
): string {
  const parent = issue.ref.number;

  return [
    `Part of #${parent}. Sub-issue ${place.position} of ${place.total} from the plan on #${parent}; the sub-issues land in order.`,
    ...place.blockedBy === undefined ? [] : [
      '',
      `**Blocked by #${place.blockedBy.number}**: release it to the pipeline once that one is merged.`,
    ],
    '',
    place.part.body.trim(),
  ].join('\n');
}
