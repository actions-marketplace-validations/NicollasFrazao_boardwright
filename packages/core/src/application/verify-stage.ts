import {
  formatVerifyMarker,
  type VerifyResult,
} from '../domain/verify-marker.ts';
import type { StageConfig } from './config.ts';
import {
  implementBranch,
  type ImplementStageDependencies,
  type StageOutcome,
} from './implement-stage.ts';
import type {
  CommitStatus,
  Issue,
  PullRequest,
  ShellPort,
  ShellResult,
} from './ports.ts';

/** What the verify stage reaches besides the other stages' ports: the sandboxed shell. */
export interface VerifyStageDependencies extends ImplementStageDependencies {
  readonly shell: ShellPort;
}

/** The verify stage's part of the config. */
export type VerifyStageConfig = Extract<StageConfig, { readonly id: 'verify' }>;

/** One run of the verify stage. */
export interface VerifyRun {
  readonly issue: Issue;
  readonly stage: VerifyStageConfig;
  readonly timeoutMs: number;
}

/** The exit code of the script when the started application exited before its port opened. */
const START_EXITED_CODE = 125;

/** The exit code of the script when the port did not open in time. */
const NOT_READY_CODE = 124;

/** How many times, a tenth of a second apart, the script checks that the started application has stopped. */
const STOP_GRACE_CHECKS = 50;

/** How many lines of the started application's output the script prints when something fails. */
const START_LOG_LINES = 50;

/** The most output a comment carries: GitHub caps a comment at 65,536 characters. */
const MAX_OUTPUT_CHARACTERS = 12_000;

const SHORT_SHA_LENGTH = 7;

/** The commit status the stage sets on the head it verified, which a ruleset can require. */
const VERIFY_STATUS_CONTEXT = 'boardwright/verify';

/** GitHub's longest commit status description. */
const MAX_STATUS_DESCRIPTION_LENGTH = 140;

/** Markdown's shortest code fence. */
const MIN_FENCE_LENGTH = 3;
const MS_PER_MINUTE = 60_000;

/**
 * Runs the verify stage: checks out the head of the issue's pull request, runs the config's commands in
 * the sandboxed shell and records the result for that head in a comment on the pull request.
 *
 * @remarks
 * The stage succeeds when it recorded a result, passed or failed, as the review stage succeeds whichever
 * verdict it reaches: a failed check is the pull request's to fix (address-feedback reads the comment),
 * not a reason to run the same head again.
 */
export async function runVerifyStage(
  dependencies: VerifyStageDependencies,
  run: VerifyRun,
): Promise<StageOutcome> {
  const repository = run.issue.ref.repository;
  const branch = implementBranch(run.issue.ref.number);

  const pullRequest = await dependencies.repoHost.findOpenPullRequest(
    repository,
    branch,
  );

  if (pullRequest === undefined) {
    return outcome(
      'failed',
      `There is no open pull request from ${branch} to verify.`,
    );
  }

  const workspace = await dependencies.workspaces.prepare({
    repository,
    branch,
    base: await dependencies.repoHost.getDefaultBranch(repository),
  });

  try {
    // A push between reading the pull request and the checkout: verify the head the comment will name.
    if (workspace.startSha !== pullRequest.headSha) {
      return outcome(
        'failed',
        `${branch} moved from ${shortSha(pullRequest.headSha)} to ${shortSha(workspace.startSha)}; a later tick verifies the new head.`,
      );
    }

    const {
      result,
      command,
    } = await runPhases(
      dependencies,
      run,
      workspace.path,
    );

    const verdict: VerifyResult = result.exitCode === 0 ? 'passed' : 'failed';

    await dependencies.repoHost.addComment(
      {
        repository,
        number: pullRequest.number,
      },
      verifyComment({
        pullRequest,
        command,
        result,
        verdict,
        timeoutMs: run.timeoutMs,
      }),
    );

    const statusProblem = await setVerifyStatus(
      dependencies,
      {
        repository,
        sha: pullRequest.headSha,
        context: VERIFY_STATUS_CONTEXT,
        state: verdict === 'passed' ? 'success' : 'failure',
        description: statusDescription({
          command,
          result,
          verdict,
          timeoutMs: run.timeoutMs,
        }),
      },
    );

    return outcome(
      'succeeded',
      `Verified ${pullRequest.url} at ${shortSha(pullRequest.headSha)}: ${verdict}.${statusProblem}`,
    );
  } finally {
    await dependencies.workspaces.dispose(workspace);
  }
}

/**
 * Runs `prepare` with the allowed hosts, then the check with the local machine only (unless the stage allows
 * the network), both within the stage's one time limit; a failed `prepare` is the result, and the check
 * does not run.
 */
async function runPhases(
  dependencies: VerifyStageDependencies,
  run: VerifyRun,
  cwd: string,
): Promise<{
  readonly result: ShellResult;
  readonly command: string;
}> {
  const startedAt = dependencies.clock.now().getTime();
  const stage = run.stage;

  if (stage.prepare !== undefined) {
    const prepared = await dependencies.shell.run({
      cwd,
      script: `# Built by the boardwright verify stage from the pipeline config.\nset -u\n(\n${stage.prepare}\n)\n`,
      timeoutMs: run.timeoutMs,
      passEnvironment: stage.passEnvironment,
      network: 'allowed',
    });

    if (prepared.exitCode !== 0) {
      return {
        result: prepared,
        command: `${firstLine(stage.prepare)} (prepare)`,
      };
    }
  }

  const remainingMs = run.timeoutMs - (dependencies.clock.now().getTime() - startedAt);

  return {
    result: remainingMs <= 0 ? {
      exitCode: undefined,
      output: '',
      isTimedOut: true,
    } : await dependencies.shell.run({
      cwd,
      script: buildVerifyScript(stage),
      timeoutMs: remainingMs,
      passEnvironment: stage.passEnvironment,
      network: stage.allowNetwork ? 'allowed' : 'local',
    }),
    command: firstLine(stage.run),
  };
}

/**
 * The Bash script the shell runs: start the application in its own process group, wait for its port, run
 * the check, then always run `stop` and end the group.
 *
 * @remarks
 * The commands are the config's, written by the board owner, and go in as they are, each in a subshell so
 * an `exit` in one ends only that command. Job control (`set -m`)
 * puts the started application in a process group of its own, so stopping it also stops what it spawned
 * (a PHP or Node server under a wrapper).
 */
export function buildVerifyScript(stage: VerifyStageConfig): string {
  const lines = [
    '# Built by the boardwright verify stage from the pipeline config.',
    'set -u',
    'started=""',
    // Next to the script: the one directory besides the checkout that the shell lets it write.
    'start_log="${BASH_SOURCE[0]%/*}/start.log"',
    'finish() {',
    ...stage.stop === undefined ? [] : [
      '  echo "== stop"',
      `  (\n${stage.stop}\n  ) || true`,
    ],
    // Waits until the whole group is gone, so its port is free when the script ends; SIGKILL after the grace.
    '  if [ -z "$started" ]; then return; fi',
    '  kill -- "-$started" 2>/dev/null',
    `  for _ in $(seq 1 ${STOP_GRACE_CHECKS}); do kill -0 -- "-$started" 2>/dev/null || return 0; sleep 0.1; done`,
    '  kill -KILL -- "-$started" 2>/dev/null',
    '}',
    'trap finish EXIT',
  ];

  if (stage.start !== undefined) {
    lines.push(
      'set -m',
      `{\n${stage.start}\n} >"$start_log" 2>&1 &`,
      'started=$!',
      'set +m',
      ...stage.waitForPort === undefined ? [] : waitForPortLines(
        stage.waitForPort,
        stage.readyTimeoutSeconds,
      ),
    );
  }

  lines.push(
    'echo "== run"',
    `(\n${stage.run}\n)`,
    'status=$?',
    ...stage.start === undefined ? [] : [
      `if [ "$status" -ne 0 ]; then echo "== start output (last ${START_LOG_LINES} lines)"; tail -n ${START_LOG_LINES} "$start_log"; fi`,
    ],
    'exit "$status"',
  );

  return `${lines.join('\n')}\n`;
}

function waitForPortLines(
  port: number,
  readyTimeoutSeconds: number,
): string[] {
  const showLog = `tail -n ${START_LOG_LINES} "$start_log"`;

  return [
    `ready_by=$((SECONDS + ${readyTimeoutSeconds}))`,
    `until (exec 3<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null; do`,
    `  if ! kill -0 "$started" 2>/dev/null; then echo "The start command exited before port ${port} accepted connections."; ${showLog}; exit ${START_EXITED_CODE}; fi`,
    `  if [ "$SECONDS" -ge "$ready_by" ]; then echo "Port ${port} did not accept connections within ${readyTimeoutSeconds} seconds."; ${showLog}; exit ${NOT_READY_CODE}; fi`,
    '  sleep 1',
    'done',
  ];
}

function verifyComment(input: {
  readonly pullRequest: PullRequest;
  readonly command: string;
  readonly result: ShellResult;
  readonly verdict: VerifyResult;
  readonly timeoutMs: number;
}): string {
  const {
    pullRequest,
    command,
    result,
    verdict,
  } = input;

  const output = result.output.length > MAX_OUTPUT_CHARACTERS
    ? `…${result.output.slice(-MAX_OUTPUT_CHARACTERS)}`
    : result.output;

  return [
    formatVerifyMarker({
      result: verdict,
      headSha: pullRequest.headSha,
    }),
    `**boardwright verify** · ${verdict}`,
    '',
    `${inlineCode(command)} ${endOf(input)} on ${shortSha(pullRequest.headSha)}.`,
    '',
    '<details><summary>Output (the last lines)</summary>',
    '',
    codeBlock(output === '' ? '(no output)' : output),
    '',
    '</details>',
  ].join('\n');
}

/**
 * Sets the verify status on the head; resolves why it could not, to add to the run's detail, or `''`.
 *
 * @remarks
 * The comment already recorded the result, and it stays what the merge policy and address-feedback read,
 * so a repository whose App lacks `statuses: write` keeps working without the status.
 */
async function setVerifyStatus(
  dependencies: VerifyStageDependencies,
  status: CommitStatus,
): Promise<string> {
  try {
    await dependencies.repoHost.setCommitStatus(status);

    return '';
  } catch (error) {
    return ` The ${status.context} status was not set: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The status's one line: `make e2e passed`, `npm ci (prepare) exited with 1`. */
function statusDescription(input: {
  readonly command: string;
  readonly result: ShellResult;
  readonly verdict: VerifyResult;
  readonly timeoutMs: number;
}): string {
  const description = `${input.command} ${input.verdict === 'passed' ? 'passed' : endOf(input)}`;

  return description.length > MAX_STATUS_DESCRIPTION_LENGTH
    ? `${description.slice(
      0,
      MAX_STATUS_DESCRIPTION_LENGTH - 1,
    )}…`
    : description;
}

function endOf(input: {
  readonly result: ShellResult;
  readonly timeoutMs: number;
}): string {
  if (input.result.isTimedOut) {
    return `timed out after ${Math.round(input.timeoutMs / MS_PER_MINUTE)} minutes`;
  }

  return input.result.exitCode === undefined ? 'could not run' : `exited with ${input.result.exitCode}`;
}

/** A fence longer than any run of backticks in the text, so the output cannot close it. */
function codeBlock(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/gu) ?? []).map((run) => run.length),
  );

  const fence = '`'.repeat(Math.max(
    MIN_FENCE_LENGTH,
    longest + 1,
  ));

  return `${fence}text\n${text}\n${fence}`;
}

/** The first line of a command, with an ellipsis when it has more. */
function firstLine(command: string): string {
  const [first = ''] = command.split('\n');

  return first === command ? first : `${first} …`;
}

function inlineCode(text: string): string {
  return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
}

function shortSha(sha: string): string {
  return sha.slice(
    0,
    SHORT_SHA_LENGTH,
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
