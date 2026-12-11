/** A phase of the dotcontext PREVC workflow: Plan, Review, Execute, Verify, Complete. */
export type PrevcPhase = 'P' | 'R' | 'E' | 'V' | 'C';

/** Every PREVC phase, in workflow order. */
export const PREVC_PHASES: readonly PrevcPhase[] = [
  'P',
  'R',
  'E',
  'V',
  'C',
];

/**
 * What happened to a run, as recorded in the markers on its issue.
 *
 * @remarks
 * `paused` means the agent's provider refused the run for a usage limit: nothing was wrong with the work,
 * so it does not count as an attempt, and the stage waits until the marker's `until` (ADR 0008).
 */
export type RunEvent = 'started' | 'succeeded' | 'failed' | 'blocked' | 'denied' | 'paused' | 'gave-up';

/** The events a run can end with. */
export type RunOutcomeEvent = Exclude<RunEvent, 'started' | 'gave-up'>;

/** A reference to an issue: `owner/name` and its number. */
export interface IssueRef {
  readonly repository: string;
  readonly number: number;
}

/** A comment on an issue, as the repository host returns it. */
export interface IssueComment {
  readonly id: string;
  readonly body: string;
  readonly createdAt: Date;
}

/** Formats an issue reference as `owner/name#number`. */
export function formatIssueRef(ref: IssueRef): string {
  return `${ref.repository}#${ref.number}`;
}
