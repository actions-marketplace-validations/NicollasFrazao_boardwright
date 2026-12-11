import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  mkdtemp,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  dirname,
  join,
} from 'node:path';
import type {
  SandboxDependencyCheck,
  SandboxRuntimeConfig,
} from '@anthropic-ai/sandbox-runtime';
import {
  CREDENTIAL_ENV_VARS,
  CREDENTIAL_PATHS,
  DANGEROUS_SOCKET_PATHS,
  type ShellPort,
  type ShellRequest,
  type ShellResult,
} from '@boardwright/core';

/** The part of the sandbox runtime's manager the shell uses, so a test can stand in for it. */
export interface SandboxRuntime {
  initialize(config: SandboxRuntimeConfig): Promise<void>;
  isSupportedPlatform(): boolean;
  checkDependencies(): SandboxDependencyCheck;
  wrapWithSandboxArgv(
    command: string,
    binShell: string,
    customConfig: Partial<SandboxRuntimeConfig>,
    abortSignal: undefined,
    cwd: undefined,
    options: { readonly commandId: string },
  ): Promise<{
    readonly argv: string[];
    readonly env: Readonly<Record<string, string | undefined>>;
  }>;
  registerCommandNetworkLists(commandId: string, lists: { allowedDomains: string[] }): void;
  unregisterCommandNetworkLists(commandId: string): void;
}

/** The hosts the scripts may reach and whether they may use Unix sockets: the config's `provider.sandbox`. */
export interface ShellSandbox {
  readonly allowedDomains: readonly string[];
  readonly allowUnixSockets?: boolean;
}

/** How the shell is built. */
export interface SandboxedShellOptions {
  readonly sandbox: ShellSandbox;

  /**
   * The runner's process environment, which the runtime also starts from: the scripts see only the variables
   * they need from it, never a credential.
   */
  readonly environment: Readonly<Record<string, string | undefined>>;

  /** Loads the sandbox runtime; the default imports `@anthropic-ai/sandbox-runtime`, which the Action does not ship. */
  readonly loadRuntime?: () => Promise<SandboxRuntime>;

  /** The most of a script's output kept, from its end. */
  readonly maxOutputCharacters?: number;

  /** How long a script gets to exit after SIGTERM before SIGKILL. */
  readonly killGraceMs?: number;
}

/** Variables every script gets, when the runner has them: what a shell and its tools expect to find. */
const BASE_VARIABLES: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TZ',
];

const SANDBOX_RUNTIME = '@anthropic-ai/sandbox-runtime';

/** 128 bits, the least the runtime accepts for an id that carries a network list. */
const COMMAND_ID_BYTES = 16;
const DEFAULT_MAX_OUTPUT_CHARACTERS = 64_000;
const DEFAULT_KILL_GRACE_MS = 5000;

/**
 * Runs the verify stage's scripts in Anthropic's sandbox runtime (bubblewrap and a filtering proxy on
 * Linux, Seatbelt on macOS): the credential files and the dangerous sockets are hidden, only the allowed
 * hosts and the local machine can be reached, and only the checkout and a temporary directory are writable.
 *
 * @remarks
 * The script's environment is built from a short list plus the config's `passEnvironment`, never from the
 * runner's whole environment: the runtime hands back the parent's environment with its proxy settings,
 * so only the variables it added are taken from it. A credential variable is never passed, even when listed.
 */
export class SandboxedShell implements ShellPort {
  private readonly options: SandboxedShellOptions;

  private ready: Promise<SandboxRuntime> | undefined;

  constructor(options: SandboxedShellOptions) {
    this.options = options;
  }

  /**
   * Runs the script in the checkout, in its own process group, and kills the group when it runs out of time.
   *
   * @throws {@link Error} when the sandbox runtime cannot be loaded or cannot start on this machine.
   */
  async run(request: ShellRequest): Promise<ShellResult> {
    const runtime = await this.runtime();

    const scratch = await mkdtemp(join(
      tmpdir(),
      'boardwright-verify-',
    ));

    // Unguessable: the proxy grants a script the hosts registered under the id it presents.
    const commandId = randomBytes(COMMAND_ID_BYTES).toString('base64url');

    try {
      const script = join(
        scratch,
        'verify.sh',
      );

      await writeFile(
        script,
        request.script,
        { mode: 0o600 },
      );

      const wrapped = await runtime.wrapWithSandboxArgv(
        `bash ${quoted(script)}`,
        'bash',
        { filesystem: this.filesystem([
          request.cwd,
          scratch,
        ]) },
        undefined,
        undefined,
        { commandId },
      );

      if (request.network === 'allowed') {
        runtime.registerCommandNetworkLists(
          commandId,
          { allowedDomains: [...this.options.sandbox.allowedDomains] },
        );
      }

      return await this.spawn({
        argv: wrapped.argv,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
        environment: {
          ...this.environmentFor(request.passEnvironment),
          ...this.addedBy(wrapped.env),
          TMPDIR: scratch,
        },
      });
    } finally {
      runtime.unregisterCommandNetworkLists(commandId);

      await rm(
        scratch,
        {
          recursive: true,
          force: true,
        },
      );
    }
  }

  /** What stops a script from running here: the runtime itself, the platform and its tools (bubblewrap, socat, ripgrep). */
  async missingDependencies(): Promise<string[]> {
    let runtime: SandboxRuntime;

    try {
      runtime = await this.load();
    } catch (error) {
      return [`${SANDBOX_RUNTIME} cannot be loaded: ${messageOf(error)}`];
    }

    if (!runtime.isSupportedPlatform()) {
      return ['The sandbox runtime does not support this platform.'];
    }

    return runtime.checkDependencies().errors;
  }

  private runtime(): Promise<SandboxRuntime> {
    this.ready ??= this.load().then(async (runtime) => {
      await runtime.initialize({
        network: {
          // No outside host by default: a script that needs them gets them under its own id.
          allowedDomains: [],
          deniedDomains: [],
          // The started application listens on the local machine, and the check connects to it.
          allowLocalBinding: true,
          ...this.options.sandbox.allowUnixSockets === true ? { allowAllUnixSockets: true } : {},
        },
        filesystem: this.filesystem([]),
      });

      return runtime;
    });

    // A runtime that failed to start is tried again on the next run, not cached as a failure.
    this.ready.catch(() => {
      this.ready = undefined;
    });

    return this.ready;
  }

  private async load(): Promise<SandboxRuntime> {
    if (this.options.loadRuntime !== undefined) {
      return await this.options.loadRuntime();
    }

    const module = await import(SANDBOX_RUNTIME) as { readonly SandboxManager: SandboxRuntime };

    return module.SandboxManager;
  }

  private filesystem(writable: readonly string[]): SandboxRuntimeConfig['filesystem'] {
    const sshAgent = this.options.environment.SSH_AUTH_SOCK;

    return {
      denyRead: [
        ...CREDENTIAL_PATHS,
        ...this.options.sandbox.allowUnixSockets === true ? [
          ...DANGEROUS_SOCKET_PATHS,
          ...sshAgent === undefined || sshAgent === '' ? [] : [dirname(sshAgent)],
        ] : [],
      ],
      allowWrite: [...writable],
      denyWrite: [],
    };
  }

  private environmentFor(passEnvironment: readonly string[]): Record<string, string> {
    const credentials = new Set(CREDENTIAL_ENV_VARS);

    const names = [
      ...BASE_VARIABLES,
      ...passEnvironment,
    ].filter((name) => !credentials.has(name) && !name.startsWith('BOARDWRIGHT_'));

    const picked: Record<string, string> = {};

    for (const name of names) {
      const value = this.options.environment[name];

      if (value !== undefined) {
        picked[name] = value;
      }
    }

    return picked;
  }

  /** The variables the runtime added or changed: its proxy settings, not the runner's own environment. */
  private addedBy(wrapped: Readonly<Record<string, string | undefined>>): Record<string, string> {
    const added: Record<string, string> = {};

    for (const [
      name,
      value,
    ] of Object.entries(wrapped)) {
      if (
        value !== undefined
        && this.options.environment[name] !== value
      ) {
        added[name] = value;
      }
    }

    return added;
  }

  private spawn(command: {
    readonly argv: readonly string[];
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly environment: Readonly<Record<string, string>>;
  }): Promise<ShellResult> {
    const maxOutput = this.options.maxOutputCharacters ?? DEFAULT_MAX_OUTPUT_CHARACTERS;
    const graceMs = this.options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const [file = 'bash'] = command.argv;

    return new Promise((resolve) => {
      let output = '';
      let isTimedOut = false;

      const keep = (chunk: Buffer): void => {
        output = `${output}${chunk.toString('utf8')}`.slice(-maxOutput);
      };

      const child = spawn(
        file,
        command.argv.slice(1),
        {
          cwd: command.cwd,
          env: command.environment,
          // Its own process group, so a timeout ends everything the script started.
          detached: true,
          stdio: [
            'ignore',
            'pipe',
            'pipe',
          ],
        },
      );

      child.stdout.on(
        'data',
        keep,
      );

      child.stderr.on(
        'data',
        keep,
      );

      const timer = setTimeout(
        () => {
          isTimedOut = true;

          killGroup(
            child.pid,
            'SIGTERM',
          );

          setTimeout(
            () => {
              killGroup(
                child.pid,
                'SIGKILL',
              );
            },
            graceMs,
          ).unref();
        },
        command.timeoutMs,
      );

      child.once(
        'error',
        (error) => {
          clearTimeout(timer);

          resolve({
            exitCode: undefined,
            output: `${output}\n${error.message}`.trim(),
            isTimedOut,
          });
        },
      );

      child.once(
        'close',
        (code) => {
          clearTimeout(timer);

          resolve({
            exitCode: isTimedOut || code === null ? undefined : code,
            output,
            isTimedOut,
          });
        },
      );
    });
  }
}

function killGroup(
  pid: number | undefined,
  signal: NodeJS.Signals,
): void {
  if (pid === undefined) {
    return;
  }

  try {
    process.kill(
      -pid,
      signal,
    );
  } catch {
    // The group already ended.
  }
}

/** A path as one shell word. */
function quoted(path: string): string {
  return `'${path.replaceAll(
    '\'',
    '\'\\\'\'',
  )}'`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
