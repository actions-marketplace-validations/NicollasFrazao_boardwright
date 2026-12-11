import { existsSync } from 'node:fs';
import {
  dirname,
  isAbsolute,
  join,
  relative,
} from 'node:path';
import {
  query as sdkQuery,
  type HookCallback,
  type HookJSONOutput,
  type McpServerConfig,
  type Options,
  type SandboxSettings,
  type SDKMessage,
  type SDKResultMessage,
  type SDKResultSuccess,
} from '@anthropic-ai/claude-agent-sdk';
import {
  CREDENTIAL_ENV_VARS,
  CREDENTIAL_PATHS,
  DANGEROUS_SOCKET_PATHS,
  findDeniedPaths,
  type AgentProvider,
  type AgentRequest,
  type AgentResult,
} from '@boardwright/core';
import { z } from 'zod';
import { resetTimeIn } from './usage-limit-reset.ts';

/** The tools an implementing agent may use without asking; anything else is denied (`dontAsk`). */
export const STAGE_TOOLS: readonly string[] = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'Bash',
  'TodoWrite',
];

/** Read-only dotcontext tools, allowed when the repository has a `.context` base. */
const DOTCONTEXT_TOOLS: readonly string[] = [
  'mcp__dotcontext__context',
  'mcp__dotcontext__explore',
  'mcp__dotcontext__agent',
  'mcp__dotcontext__skill',
];

/**
 * Tools denied even if a repository's settings allow them: the web (a path out for whatever the session
 * read) and dotcontext's `sync`, whose exports write agent surfaces the repository does not control.
 */
export const DENIED_TOOLS: readonly string[] = [
  'WebFetch',
  'WebSearch',
  'mcp__dotcontext__sync',
];

/** The runner's GitHub tokens, the merge token included; the agent's environment never carries them. */
export const TOKEN_VARIABLES: readonly string[] = [
  'BOARDWRIGHT_GITHUB_TOKEN',
  'BOARDWRIGHT_MERGE_TOKEN',
  'BOARDWRIGHT_APP_PRIVATE_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
];

const FILE_TOOLS: ReadonlySet<string> = new Set([
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
]);

/** The tools that read files, and the input fields that name what they read. */
const READ_TOOLS: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'Read',
    ['file_path'],
  ],
  [
    'NotebookRead',
    ['notebook_path'],
  ],
  [
    'Glob',
    [
      'path',
      'pattern',
    ],
  ],
  [
    'Grep',
    ['path'],
  ],
]);

/** Where a glob pattern stops being a literal path. */
const GLOB_SYNTAX = /[*?[{]/u;

/** Pushing and talking to GitHub are the pipeline's job, after it has checked the change. */
const FORBIDDEN_COMMAND = /\bgit\s+push\b|(?:^|[;&|(\s])gh\s/u;

const MS_PER_MINUTE = 60_000;

/** How much of the agent's final text the diagnostics show when its report could not be read. */
const FINAL_TEXT_TAIL_CHARACTERS = 2000;

/** How many mismatched field paths an unreadable report's failure names. */
const MAX_REPORTED_PATHS = 5;

const UNATTENDED = [
  'You are running unattended inside boardwright, an agentic delivery pipeline. No one answers questions during this session.',
  'If you cannot go on without a decision from a person, stop and report status "blocked" with exactly what is missing.',
  'Report your result in the structured output: "completed" with a pull request title and body, or "blocked".',
].join('\n');

/**
 * The JSON Schema draft of the report schemas. The Claude Code CLI rejects a `--json-schema` that declares
 * draft 2020-12, zod's default: "no schema with key or ref".
 */
const SCHEMA_DRAFT = { target: 'draft-07' } as const;

const agentReport = z.object({
  status: z.enum([
    'completed',
    'blocked',
  ]),
  summary: z.string(),
  pullRequestTitle: z.string().min(1).optional(),
  pullRequestBody: z.string().optional(),
  addressedThreadIds: z.array(z.string()).optional(),
});

/** The structured output every session must end with. */
export const REPORT_SCHEMA: Record<string, unknown> = z.toJSONSchema(
  agentReport,
  SCHEMA_DRAFT,
);

const reviewReport = z.object({
  status: z.enum([
    'completed',
    'blocked',
  ]),
  summary: z.string(),
  verdict: z.enum([
    'approve',
    'changes',
  ]),
  comments: z.array(z.object({
    path: z.string().min(1),
    line: z.int().positive(),
    body: z.string().min(1),
  })),
});

/** The structured output a review session must end with. */
export const REVIEW_REPORT_SCHEMA: Record<string, unknown> = z.toJSONSchema(
  reviewReport,
  SCHEMA_DRAFT,
);

const planReport = z.object({
  status: z.enum([
    'completed',
    'blocked',
  ]),
  summary: z.string(),
  plan: z.string(),

  // The sub-issues to open instead, in order, when the issue is too large for one pull request.
  split: z.array(z.object({
    title: z.string().min(1),
    body: z.string().min(1),
  })).optional(),
});

/** The structured output a planning session must end with. */
export const PLAN_REPORT_SCHEMA: Record<string, unknown> = z.toJSONSchema(
  planReport,
  SCHEMA_DRAFT,
);

const concludeReport = z.object({
  status: z.enum([
    'completed',
    'blocked',
  ]),
  summary: z.string(),

  // One entry per criterion, task-list item and "done when" line of the umbrella issue (ADR 0009).
  criteria: z.array(z.object({
    criterion: z.string().min(1),
    verdict: z.enum([
      'met',
      'unmet',
      'unclear',
    ]),
    evidence: z.string().min(1),
  })),
  followUps: z.array(z.object({
    title: z.string().min(1),
    body: z.string().min(1),
  })),
});

/** The structured output a conclude session must end with. */
export const CONCLUDE_REPORT_SCHEMA: Record<string, unknown> = z.toJSONSchema(
  concludeReport,
  SCHEMA_DRAFT,
);

/** The tools a reviewing or planning agent may use: it reads and runs checks, it never edits. */
export const REVIEW_TOOLS: readonly string[] = [
  'Read',
  'Glob',
  'Grep',
  'Bash',
];

const WRITE_TOOLS: readonly string[] = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
];

/** Environment variables, some unset. */
type Environment = Record<string, string | undefined>;

/** The part of the SDK the provider calls; tests replace it. */
export type QueryFunction = (params: {
  prompt: string;
  options: Options;
}) => AsyncIterable<SDKMessage>;

/** What the provider can be given instead of its defaults. */
export interface ClaudeProviderOptions {
  readonly query?: QueryFunction;

  /** The environment the agent's process starts from, before the tokens are removed. */
  readonly environment?: Readonly<Record<string, string | undefined>>;

  /** The config's `provider.sandbox`; without it, shell commands run unsandboxed. */
  readonly sandbox?: AgentSandbox;

  /**
   * Receives what only the runner's owner should see, such as the end of the agent's final text when its
   * report could not be read; never posted to GitHub.
   */
  readonly diagnostics?: (message: string) => void;

  /** The current time, to read a reset time the provider writes as a wall-clock time; defaults to the system clock. */
  readonly now?: () => Date;
}

/** Whether the agent's shell commands run in the SDK's sandbox, the hosts they may reach, and Unix sockets. */
export interface AgentSandbox {
  readonly enabled: boolean;
  readonly allowedDomains: readonly string[];
  readonly allowUnixSockets?: boolean;
}

/**
 * The Claude provider: one Claude Agent SDK session per stage run.
 *
 * @remarks
 * Credentials are whatever the Agent SDK resolves from the environment: an API key or a cloud provider
 * (ADR 0004). The provider never reads, stores or refreshes them.
 */
export class ClaudeAgentProvider implements AgentProvider {
  private readonly query: QueryFunction;

  private readonly environment: Readonly<Record<string, string | undefined>>;

  private readonly sandbox: AgentSandbox | undefined;

  private readonly diagnostics: ((message: string) => void) | undefined;

  private readonly now: () => Date;

  constructor(options: ClaudeProviderOptions = {}) {
    this.query = options.query ?? sdkQuery;
    this.environment = options.environment ?? process.env;
    this.sandbox = options.sandbox;
    this.diagnostics = options.diagnostics;
    this.now = options.now ?? (() => new Date());
  }

  /** Runs the session to its result, aborting it when the stage's time runs out. */
  async run(request: AgentRequest): Promise<AgentResult> {
    const abort = new AbortController();

    const timer = setTimeout(
      () => {
        abort.abort();
      },
      request.timeoutMs,
    );

    let refusal: UsageLimit | undefined;

    try {
      let result: SDKResultMessage | undefined;

      for await (const message of this.query({
        prompt: request.prompt,
        options: this.optionsFor(
          request,
          abort,
        ),
      })) {
        if (message.type === 'result') {
          result = message;
        }

        refusal = usageLimitIn(message) ?? refusal;
      }

      if (abort.signal.aborted) {
        return timedOut(request);
      }

      return refusal !== undefined && !hasSucceeded(result) ? paused(
        this.withResetTime(
          refusal,
          resultText(result),
        ),
        resultText(result),
      ) : toAgentResult(
        result,
        request.task,
        (finalText) => this.diagnostics?.(`The agent's final text ended with:\n${finalText.slice(-FINAL_TEXT_TAIL_CHARACTERS)}`),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (abort.signal.aborted) {
        return timedOut(request);
      }

      const limit = refusal ?? (USAGE_LIMIT_TEXT.test(message) ? { resetsAt: undefined } : undefined);

      return limit === undefined ? failed(`The agent session failed: ${message}`) : paused(
        this.withResetTime(
          limit,
          message,
        ),
        message,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** The limit with the reset time its text gives, when the session itself gave none. */
  private withResetTime(
    limit: UsageLimit,
    text: string,
  ): UsageLimit {
    return { resetsAt: limit.resetsAt ?? resetTimeIn(
      text,
      this.now(),
    ) };
  }

  /** The SDK options of a run; exposed for tests and for reading what a session is allowed to do. */
  optionsFor(
    request: AgentRequest,
    abort: AbortController,
  ): Options {
    const isReadOnly = request.task !== 'change';

    const hasContextBase = existsSync(join(
      request.cwd,
      '.context',
    ));

    const mcpServers: Record<string, McpServerConfig> = hasContextBase
      ? {
          dotcontext: {
            type: 'stdio',
            command: 'npx',
            args: [
              '-y',
              '@dotcontext/mcp@1.1.1',
            ],
          },
        }
      : {};

    return {
      cwd: request.cwd,
      ...request.model === undefined ? {} : { model: request.model },
      maxTurns: request.maxTurns,
      permissionMode: 'dontAsk',
      allowedTools: [
        ...isReadOnly ? REVIEW_TOOLS : STAGE_TOOLS,
        ...hasContextBase ? DOTCONTEXT_TOOLS : [],
      ],
      disallowedTools: [
        ...DENIED_TOOLS,
        ...isReadOnly ? WRITE_TOOLS : [],
      ],
      settingSources: ['project'],
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: UNATTENDED,
      },
      outputFormat: {
        type: 'json_schema',
        schema: reportSchemaFor(request.task),
      },
      hooks: {
        PreToolUse: [{
          hooks: [guardTools(
            request.cwd,
            request.deniedPaths,
          )],
        }],
      },
      mcpServers,
      ...this.sandbox?.enabled === true ? {
        sandbox: sandboxSettings(
          this.sandbox,
          this.environment,
        ),
      } : {},
      env: withoutTokens(this.environment),
      abortController: abort,
      persistSession: false,
    };
  }
}

/**
 * A `PreToolUse` hook that denies writes to denied paths or outside the worktree, reads outside the
 * worktree, and commands that push or call GitHub.
 *
 * @remarks
 * This is the first line; the core checks the diff again before anything is pushed, because a shell
 * command can still write a file this hook cannot see. Reads are limited to the worktree because the
 * session runs as the machine's user, whose home holds credentials (the GitHub CLI's token, keys).
 */
export function guardTools(
  cwd: string,
  deniedPaths: readonly string[],
): HookCallback {
  return (input) => {
    if (input.hook_event_name !== 'PreToolUse') {
      return Promise.resolve({});
    }

    const reason = deniedReason(
      cwd,
      deniedPaths,
      input.tool_name,
      input.tool_input,
    );

    return Promise.resolve(reason === undefined ? {} : deny(reason));
  };
}

function deniedReason(
  cwd: string,
  deniedPaths: readonly string[],
  toolName: string,
  toolInput: unknown,
): string | undefined {
  const fields = typeof toolInput === 'object' && toolInput !== null ? toolInput as Record<string, unknown> : {};

  const readFields = READ_TOOLS.get(toolName);

  if (readFields !== undefined) {
    return readProblem(
      cwd,
      readFields,
      fields,
    );
  }

  if (FILE_TOOLS.has(toolName)) {
    const target = fields.file_path ?? fields.notebook_path;

    return typeof target === 'string' ? pathProblem(
      cwd,
      deniedPaths,
      target,
    ) : undefined;
  }

  if (
    toolName === 'Bash'
    && typeof fields.command === 'string'
    && FORBIDDEN_COMMAND.test(fields.command)
  ) {
    return 'boardwright pushes the branch and opens the pull request after checking the change; commit and stop.';
  }

  return undefined;
}

/** A read may name any path of the worktree, a denied one included, and nothing outside it. */
function readProblem(
  cwd: string,
  readFields: readonly string[],
  fields: Readonly<Record<string, unknown>>,
): string | undefined {
  for (const field of readFields) {
    const value = fields[field];

    if (typeof value !== 'string') {
      continue;
    }

    // A pattern is checked up to its first wildcard: `/home/**` reads from /home.
    const target = field === 'pattern' ? value.split(GLOB_SYNTAX)[0] ?? '' : value;

    if (
      target !== ''
      && worktreePath(
        cwd,
        target,
      ) === undefined
    ) {
      return `${value} is outside the worktree; agents read only the worktree.`;
    }
  }

  return undefined;
}

/**
 * The target relative to the worktree, with forward slashes; `undefined` when it is outside, a
 * home-relative path (`~`) included.
 */
function worktreePath(
  cwd: string,
  target: string,
): string | undefined {
  if (target.startsWith('~')) {
    return undefined;
  }

  const path = relative(
    cwd,
    isAbsolute(target) ? target : join(
      cwd,
      target,
    ),
  ).replaceAll(
    '\\',
    '/',
  );

  return path.startsWith('..') || isAbsolute(path) ? undefined : path;
}

function pathProblem(
  cwd: string,
  deniedPaths: readonly string[],
  target: string,
): string | undefined {
  const path = worktreePath(
    cwd,
    target,
  );

  if (path === undefined) {
    return `${target} is outside the worktree.`;
  }

  return findDeniedPaths(
    [path],
    deniedPaths,
  ).length > 0 ? `${path} is a denied path for agents.` : undefined;
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason,
    },
  };
}

/**
 * The SDK's sandbox for the agent's shell commands: no credential file or credential variable, only the
 * listed hosts, and no retry outside the sandbox. With `allowUnixSockets`, commands may connect to Unix sockets, and the
 * dangerous ones (and the SSH agent's directory) are hidden.
 *
 * @remarks
 * The SDK refuses to start the session when the sandbox cannot run (bubblewrap and socat on Linux), rather
 * than run the commands unsandboxed.
 */
export function sandboxSettings(
  sandbox: AgentSandbox,
  environment: Readonly<Record<string, string | undefined>> = {},
): SandboxSettings {
  const credentials = { envVars: CREDENTIAL_ENV_VARS.map((name) => ({
    name,
    mode: 'deny' as const,
  })) };

  if (sandbox.allowUnixSockets !== true) {
    return {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { denyRead: [...CREDENTIAL_PATHS] },
      network: { allowedDomains: [...sandbox.allowedDomains] },
      credentials,
    };
  }

  const sshAgent = environment.SSH_AUTH_SOCK;

  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      denyRead: [
        ...CREDENTIAL_PATHS,
        ...DANGEROUS_SOCKET_PATHS,
        ...sshAgent === undefined || sshAgent === '' ? [] : [dirname(sshAgent)],
      ],
    },
    network: {
      allowedDomains: [...sandbox.allowedDomains],
      allowAllUnixSockets: true,
    },
    credentials,
  };
}

/** A copy of the environment without the GitHub tokens. */
export function withoutTokens(environment: Readonly<Environment>): Environment {
  const copy = { ...environment };

  for (const name of TOKEN_VARIABLES) {
    copy[name] = undefined;
  }

  return copy;
}

function toAgentResult(
  result: SDKResultMessage | undefined,
  task: AgentRequest['task'],
  onUnreadable: (finalText: string) => void,
): AgentResult {
  if (result === undefined) {
    return failed('The agent session ended without a result.');
  }

  if (result.subtype !== 'success') {
    return failed(`The agent session stopped: ${result.subtype}.`);
  }

  if (task === 'review') {
    return toReviewResult(
      result,
      onUnreadable,
    );
  }

  if (task === 'plan') {
    return toPlanResult(
      result,
      onUnreadable,
    );
  }

  if (task === 'conclude') {
    return toConcludeResult(
      result,
      onUnreadable,
    );
  }

  const report = agentReport.safeParse(result.structured_output);

  if (!report.success) {
    return unreadableReport(
      'result',
      result,
      report.error,
      onUnreadable,
    );
  }

  const {
    status,
    summary,
    pullRequestTitle,
    pullRequestBody,
  } = report.data;

  return {
    status,
    summary,
    pullRequest: pullRequestTitle === undefined ? undefined : {
      title: pullRequestTitle,
      body: pullRequestBody ?? '',
    },
    review: undefined,
    addressedThreadIds: report.data.addressedThreadIds ?? [],
    plan: undefined,
  };
}

function reportSchemaFor(task: AgentRequest['task']): Record<string, unknown> {
  switch (task) {
    case 'change':
      return REPORT_SCHEMA;
    case 'review':
      return REVIEW_REPORT_SCHEMA;
    case 'plan':
      return PLAN_REPORT_SCHEMA;
    case 'conclude':
      return CONCLUDE_REPORT_SCHEMA;
  }
}

function toConcludeResult(
  result: SDKResultSuccess,
  onUnreadable: (finalText: string) => void,
): AgentResult {
  const report = concludeReport.safeParse(result.structured_output);

  if (!report.success) {
    return unreadableReport(
      'check',
      result,
      report.error,
      onUnreadable,
    );
  }

  return {
    status: report.data.status,
    summary: report.data.summary,
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: undefined,
    ...report.data.status === 'completed' ? {
      conclusion: {
        criteria: report.data.criteria,
        followUps: report.data.followUps,
      },
    } : {},
  };
}

function toPlanResult(
  result: SDKResultSuccess,
  onUnreadable: (finalText: string) => void,
): AgentResult {
  const report = planReport.safeParse(result.structured_output);

  if (!report.success) {
    return unreadableReport(
      'plan',
      result,
      report.error,
      onUnreadable,
    );
  }

  return {
    status: report.data.status,
    summary: report.data.summary,
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: report.data.status === 'completed' ? report.data.plan : undefined,
    ...report.data.status === 'completed' && report.data.split !== undefined ? { split: report.data.split } : {},
  };
}

function toReviewResult(
  result: SDKResultSuccess,
  onUnreadable: (finalText: string) => void,
): AgentResult {
  const report = reviewReport.safeParse(result.structured_output);

  if (!report.success) {
    return unreadableReport(
      'review',
      result,
      report.error,
      onUnreadable,
    );
  }

  return {
    status: report.data.status,
    summary: report.data.summary,
    pullRequest: undefined,
    addressedThreadIds: [],
    plan: undefined,
    review: report.data.status === 'completed'
      ? {
          verdict: report.data.verdict,
          comments: report.data.comments,
        }
      : undefined,
  };
}

/**
 * The failure of a session whose structured report could not be read: whether it was missing or which
 * fields did not match, and how the session ended.
 *
 * @remarks
 * Only field paths and the SDK's end-of-session facts, never the values or the agent's text: the summary is
 * posted on the issue. The agent's final text goes to `onUnreadable`, which stays on the runner.
 */
function unreadableReport(
  kind: 'result' | 'plan' | 'review' | 'check',
  result: SDKResultSuccess,
  error: z.ZodError,
  onUnreadable: (finalText: string) => void,
): AgentResult {
  onUnreadable(result.result);

  const what = result.structured_output === undefined || result.structured_output === null
    ? 'it reported nothing'
    : `these fields did not match: ${mismatchedPaths(error)}`;

  const ending = [
    `ended: ${result.terminal_reason ?? 'unknown'}`,
    `stop reason: ${result.stop_reason ?? 'none'}`,
    `turns: ${String(result.num_turns)}`,
  ].join(', ');

  return failed(`The agent finished without reporting its ${kind} in the expected form: ${what} (${ending}).`);
}

/** The distinct paths of the fields that failed validation, the root shown as `(the whole report)`. */
function mismatchedPaths(error: z.ZodError): string {
  const paths = new Set(error.issues.map((issue) => issue.path.length === 0 ? '(the whole report)' : issue.path.map(String).join('.')));

  return [...paths].slice(
    0,
    MAX_REPORTED_PATHS,
  ).join(', ');
}

/** A refusal of the provider for a usage limit, with the reset time when it gave one. */
interface UsageLimit {
  readonly resetsAt: Date | undefined;
}

/**
 * The words Claude Code ends a session with when the subscription is out of usage. A fallback only: the
 * session's `rate_limit_event` and the assistant message's `error` say it without parsing text.
 */
const USAGE_LIMIT_TEXT = /you['’]ve (?:hit|reached) your .*limit|out of usage credits/iu;

const MS_PER_SECOND = 1000;

/** The usage limit a session message reports, if it is one: a rejected rate limit or a rate-limited reply. */
function usageLimitIn(message: SDKMessage): UsageLimit | undefined {
  if (
    message.type === 'rate_limit_event'
    && message.rate_limit_info.status === 'rejected'
  ) {
    const resetsAt = message.rate_limit_info.resetsAt;

    return { resetsAt: resetsAt === undefined ? undefined : new Date(resetsAt * MS_PER_SECOND) };
  }

  if (
    message.type === 'assistant'
    && message.error === 'rate_limit'
  ) {
    return { resetsAt: undefined };
  }

  return undefined;
}

/** A session can see a rejected limit and still finish, on overage; only one that did not finish paused. */
function hasSucceeded(result: SDKResultMessage | undefined): boolean {
  return result?.subtype === 'success' && !result.is_error;
}

function resultText(result: SDKResultMessage | undefined): string {
  return result?.subtype === 'success' ? result.result : 'The session ended without a result.';
}

function paused(
  limit: UsageLimit,
  detail: string,
): AgentResult {
  return {
    ...failed(`The provider refused the session for a usage limit: ${detail}`),
    status: 'paused',
    ...limit.resetsAt === undefined ? {} : { resumeAt: limit.resetsAt },
  };
}

function timedOut(request: AgentRequest): AgentResult {
  return failed(`The agent session ran out of time after ${Math.round(request.timeoutMs / MS_PER_MINUTE)} minutes.`);
}

function failed(summary: string): AgentResult {
  return {
    status: 'failed',
    summary,
    pullRequest: undefined,
    review: undefined,
    addressedThreadIds: [],
    plan: undefined,
  };
}
