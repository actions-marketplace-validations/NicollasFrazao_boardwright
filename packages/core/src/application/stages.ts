import type { RunOutcomeEvent } from '../domain/pipeline.ts';
import {
  stageLimits,
  type PipelineConfig,
  type StageConfig,
} from './config.ts';
import {
  implementBranch,
  runImplementStage,
  type StageOutcome,
} from './implement-stage.ts';
import type { MergeFacts } from '../domain/merge-policy.ts';
import type { IssueRef } from '../domain/pipeline.ts';
import type {
  Issue,
  Logger,
  PullRequest,
} from './ports.ts';
import {
  hasFeedback,
  runFeedbackStage,
} from './feedback-stage.ts';
import {
  concludePrecondition,
  concludeTriggers,
  runConcludeStage,
  type ConcludePrecondition,
} from './conclude-stage.ts';
import {
  hasPlan,
  runRefineStage,
} from './refine-stage.ts';
import {
  isDecided,
  judge,
  runMergeStage,
  type GatekeeperLimits,
  type MergeStageConfig,
  type MergeStageDependencies,
} from './merge-stage.ts';
import { runReviewStage } from './review-stage.ts';
import {
  runVerifyStage,
  type VerifyStageConfig,
  type VerifyStageDependencies,
} from './verify-stage.ts';

const NO_PULL_REQUEST = 'no-pull-request';

/** Why a stage does not apply to an item right now. */
export type StagePrecondition =
  | 'no-pull-request'
  | 'no-feedback'
  | 'merge-waiting'
  | 'merge-not-opted-in'
  | 'verify-waiting'
  | 'has-sub-issues'
  | ConcludePrecondition;

/** An issue whose trigger label can release a stage, with its labels. */
interface TriggerIssue {
  readonly ref: IssueRef;
  readonly labels: readonly string[];
}

/**
 * What the loop needs to know about one stage: when it applies, when its work is already in place, how
 * it runs and where the card goes.
 *
 * @remarks
 * `undefined` for a Status means the stage leaves the card where it is.
 */
export interface StageHandler {
  readonly claimStatus: string | undefined;

  /** Where a card goes when the last run succeeded and its result is still in place. */
  readonly repairStatus: string | undefined;
  readonly giveUpStatus: string | undefined;

  /**
   * Whether a blocked or denied run leaves the card in the Status the stage starts from, so a person's
   * go-ahead has to be the trigger label added again (`blocked.status` equal to `when.status`).
   */
  readonly holdsBlockedInPlace: boolean;

  /**
   * The issues whose trigger label releases the stage, when they are not the item's own issue: the conclude
   * stage takes it from a sub-issue, since an umbrella issue itself is never released.
   */
  readonly triggerIssues?: (issue: Issue) => Promise<readonly TriggerIssue[]>;

  /**
   * The round the stage's attempts count in, when they do not count over the issue's whole life: the head
   * commit of the pull request the review stage reviews. A new head starts over from attempt 1, and the
   * markers record their head (#161).
   */
  readonly roundOf?: (issue: Issue) => Promise<string | undefined>;
  precondition(issue: Issue): Promise<StagePrecondition | undefined>;

  /** Whether the result of the last successful run still stands (an open pull request, a review of the head). */
  isResultInPlace(issue: Issue): Promise<boolean>;
  run(issue: Issue): Promise<StageOutcome>;
  statusAfter(event: RunOutcomeEvent): string | undefined;
}

/** The handler of a configured stage. */
export function handlerFor(
  dependencies: VerifyStageDependencies & MergeStageDependencies & {
    readonly config: PipelineConfig;
    readonly logger: Logger;
  },
  stage: StageConfig,
): StageHandler {
  const limits = stageLimits(
    dependencies.config,
    stage,
  );

  const run = {
    deniedPaths: dependencies.config.guardRails.deniedPaths,
    maxTurns: limits.maxTurns,
    timeoutMs: limits.timeoutMs,
    model: dependencies.config.provider.model,
  };

  const openPullRequest = (issue: Issue): Promise<PullRequest | undefined> => dependencies.repoHost.findOpenPullRequest(
    issue.ref.repository,
    implementBranch(issue.ref.number),
  );

  switch (stage.id) {
    case 'implement':
      return {
        claimStatus: stage.claim.status,
        repairStatus: stage.done.status,
        giveUpStatus: stage.blocked.status,
        holdsBlockedInPlace: stage.blocked.status === stage.when.status,

        // An issue with sub-issues is delivered by them, one pull request each, never as a whole.
        precondition: async (issue) => (await dependencies.repoHost.listSubIssues(issue.ref)).length > 0 ? 'has-sub-issues' : undefined,
        isResultInPlace: async (issue) => await openPullRequest(issue) !== undefined,
        run: (issue) => runImplementStage(
          dependencies,
          {
            ...run,
            stage,
            issue,
          },
        ),
        statusAfter: (event) => movingStatusAfter(
          stage,
          event,
        ),
      };
    case 'review':
      return {
        claimStatus: undefined,
        repairStatus: undefined,
        giveUpStatus: undefined,
        holdsBlockedInPlace: false,
        roundOf: async (issue) => (await openPullRequest(issue))?.headSha,
        precondition: async (issue) => await openPullRequest(issue) === undefined ? NO_PULL_REQUEST : undefined,
        isResultInPlace: async (issue) => {
          const pullRequest = await openPullRequest(issue);

          return pullRequest !== undefined && dependencies.repoHost.hasAgentReview(
            issue.ref.repository,
            pullRequest.number,
            pullRequest.headSha,
          );
        },
        run: (issue) => runReviewStage(
          dependencies,
          {
            ...run,
            stage,
            issue,
          },
        ),
        statusAfter: () => undefined,
      };
    case 'refine':
      return {
        claimStatus: undefined,
        repairStatus: stage.done.status,
        giveUpStatus: stage.blocked.status,
        holdsBlockedInPlace: stage.blocked.status === stage.when.status,
        precondition: () => Promise.resolve(undefined),
        isResultInPlace: (issue) => hasPlan(
          dependencies.repoHost,
          issue,
        ),
        run: (issue) => runRefineStage(
          dependencies,
          {
            ...run,
            stage,
            issue,
          },
        ),
        statusAfter: (event) => movingStatusAfter(
          stage,
          event,
        ),
      };
    case 'conclude':
      return {
        claimStatus: undefined,
        repairStatus: stage.done.status,
        giveUpStatus: stage.blocked.status,
        holdsBlockedInPlace: false,
        triggerIssues: (issue) => concludeTriggers(
          dependencies.repoHost,
          issue,
        ),
        precondition: (issue) => concludePrecondition(
          dependencies.repoHost,
          issue,
        ),

        // A run that met every criterion closed the issue; one that found gaps is held by its precondition.
        isResultInPlace: () => Promise.resolve(false),
        run: (issue) => runConcludeStage(
          dependencies,
          {
            ...run,
            stage,
            issue,
          },
        ),
        statusAfter: (event) => movingStatusAfter(
          stage,
          event,
        ),
      };
    case 'verify':
      return verifyHandler(
        dependencies,
        stage,
        limits.timeoutMs,
      );
    case 'merge':
      return mergeHandler(
        dependencies,
        stage,
        run,
      );
    case 'address-feedback':
      return {
        claimStatus: undefined,
        repairStatus: undefined,
        giveUpStatus: undefined,
        holdsBlockedInPlace: false,
        precondition: async (issue) => {
          const pullRequest = await openPullRequest(issue);

          if (pullRequest === undefined) {
            return NO_PULL_REQUEST;
          }

          return hasFeedback(await dependencies.repoHost.getFeedback(
            issue.ref.repository,
            pullRequest.number,
          )) ? undefined : 'no-feedback';
        },
        isResultInPlace: () => Promise.resolve(false),
        run: (issue) => runFeedbackStage(
          dependencies,
          {
            ...run,
            stage,
            issue,
          },
        ),
        statusAfter: () => undefined,
      };
  }
}

/**
 * The verify stage applies to a pull request whose head the pipeline's review approved, and its result
 * stands while the head has a verify comment.
 */
function verifyHandler(
  dependencies: VerifyStageDependencies,
  stage: VerifyStageConfig,
  timeoutMs: number,
): StageHandler {
  const factsOf = async (issue: Issue): Promise<MergeFacts | undefined> => {
    const pullRequest = await dependencies.repoHost.findOpenPullRequest(
      issue.ref.repository,
      implementBranch(issue.ref.number),
    );

    return pullRequest === undefined ? undefined : await dependencies.repoHost.getMergeFacts(
      issue.ref.repository,
      pullRequest.number,
    );
  };

  return {
    claimStatus: undefined,
    repairStatus: undefined,
    giveUpStatus: undefined,
    holdsBlockedInPlace: false,
    precondition: async (issue) => {
      const facts = await factsOf(issue);

      if (facts === undefined) {
        return NO_PULL_REQUEST;
      }

      return facts.agentVerdict === 'approve' ? undefined : 'verify-waiting';
    },
    isResultInPlace: async (issue) => (await factsOf(issue))?.verifyResult !== undefined,
    run: (issue) => runVerifyStage(
      dependencies,
      {
        issue,
        stage,
        timeoutMs,
      },
    ),
    statusAfter: () => undefined,
  };
}

function mergeHandler(
  dependencies: MergeStageDependencies & { readonly logger: Logger },
  stage: MergeStageConfig,
  limits: GatekeeperLimits,
): StageHandler {
  return {
    claimStatus: undefined,
    repairStatus: undefined,
    giveUpStatus: undefined,
    holdsBlockedInPlace: false,
    precondition: async (issue) => {
      const judgement = await judge(
        dependencies,
        stage,
        issue,
      );

      if (judgement === undefined) {
        return NO_PULL_REQUEST;
      }

      const {
        decision,
        failures,
      } = judgement.evaluation;

      if (
        decision === 'waiting'
        || decision === 'not-opted-in'
      ) {
        dependencies.logger.info(
          'merge.policy',
          {
            issue: `${issue.ref.repository}#${issue.ref.number}`,
            decision,
            failures: failures.map((failure) => failure.code),
          },
        );

        return decision === 'waiting' ? 'merge-waiting' : 'merge-not-opted-in';
      }

      return undefined;
    },
    isResultInPlace: async (issue) => {
      const judgement = await judge(
        dependencies,
        stage,
        issue,
      );

      return judgement !== undefined && isDecided(
        dependencies,
        judgement,
        issue,
      );
    },
    run: (issue) => runMergeStage(
      dependencies,
      stage,
      issue,
      limits,
    ),
    statusAfter: () => undefined,
  };
}

/** The Status a card-moving stage reads and sends cards to. */
interface MovingStage {
  readonly when: { readonly status: string };
  readonly done: { readonly status: string };
  readonly blocked: { readonly status: string };
}

/**
 * Where a card-moving stage (implement, refine, conclude) sends a card: forward on success, back on a failure or a
 * pause of the provider, to a person otherwise.
 */
function movingStatusAfter(
  stage: MovingStage,
  event: RunOutcomeEvent,
): string {
  switch (event) {
    case 'succeeded':
      return stage.done.status;
    case 'failed':
    case 'paused':
      return stage.when.status;
    case 'blocked':
    case 'denied':
      return stage.blocked.status;
  }
}
