/**
 * What a sandboxed command never reaches, whichever runs it: the agent's shell commands (through the
 * provider's sandbox) and the verify stage's commands (through the runner's). One list, so the two
 * sandboxes cannot drift apart.
 */

/**
 * Credential files a sandboxed shell command may not read: the GitHub CLI's token, boardwright's own App
 * key, and the usual keys and tokens of a developer's home. The agent's Read tool is kept to the worktree by its guard.
 */
export const CREDENTIAL_PATHS: readonly string[] = [
  '~/.config/gh',
  '~/.config/boardwright',
  '~/.claude/.credentials.json',
  '~/.ssh',
  '~/.aws',
  '~/.azure',
  '~/.config/gcloud',
  '~/.kube',
  '~/.docker/config.json',
  '~/.npmrc',
  '~/.git-credentials',
  '~/.netrc',
  '~/.pypirc',
  '~/.composer/auth.json',
  '~/.config/composer/auth.json',
];

/**
 * Credential variables a sandboxed shell command must not see: the agent's own (Claude Code still gets
 * them, outside the sandbox), a cloud provider's, and the registries' and GitHub's tokens. The GitHub
 * tokens are also removed from the agent's environment altogether.
 */
export const CREDENTIAL_ENV_VARS: readonly string[] = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AZURE_CLIENT_SECRET',
  'ANTHROPIC_FOUNDRY_API_KEY',
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'COMPOSER_AUTH',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'BOARDWRIGHT_GITHUB_TOKEN',
  'BOARDWRIGHT_MERGE_TOKEN',
  'BOARDWRIGHT_APP_PRIVATE_KEY',
];

/**
 * Unix sockets a sandboxed command must never reach, even when sockets are allowed: Docker and containerd
 * (root on the host), the user's runtime directories (the Claude sessions, D-Bus, GnuPG and SSH agents),
 * the system D-Bus, X11 and snapd. On Linux the sandbox cannot filter sockets by path, so they are hidden
 * from the files instead.
 */
export const DANGEROUS_SOCKET_PATHS: readonly string[] = [
  '/var/run/docker.sock',
  '/run/docker.sock',
  '/run/containerd',
  '/var/run/containerd',
  '/run/user',
  '/run/dbus',
  '/var/run/dbus',
  // eslint-disable-next-line sonarjs/publicly-writable-directories -- a path hidden from the agent, never written to
  '/tmp/.X11-unix',
  '/run/snapd.socket',
  '/run/snapd-snap.socket',
];
