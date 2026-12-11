/**
 * The package.json of the `boardwright` npm package: the CLI bundled in dist/cli.js, with the two packages
 * the bundle leaves out as its dependencies, at the versions package-lock.json pins: the Claude Agent SDK
 * and the sandbox runtime of the verify stage (it ships native helpers next to its code). The monorepo's
 * workspaces stay private; this is the only package published.
 */

/** The verify stage's sandbox, which the bundle imports only when a verify stage runs. */
export const SANDBOX_RUNTIME = '@anthropic-ai/sandbox-runtime';

/** The published package's name. */
export const PACKAGE_NAME = 'boardwright';

/** The files the package carries, next to its package.json. */
export const PACKAGE_FILES = ['cli.js', 'README.md', 'LICENSE', 'THIRD_PARTY_LICENSES.txt'];

/** The manifest, from the root package.json (version, description, license) and the lockfile. */
export function npmManifest(root, lock) {
  const sdk = pinned(lock, '@anthropic-ai/claude-agent-sdk');
  const sandbox = pinned(lock, SANDBOX_RUNTIME);

  return {
    name: PACKAGE_NAME,
    version: root.version,
    description: root.description,
    keywords: ['github-projects', 'agents', 'claude', 'pipeline', 'automation'],
    homepage: 'https://github.com/NicollasFrazao/boardwright#readme',
    bugs: 'https://github.com/NicollasFrazao/boardwright/issues',
    repository: {
      type: 'git',
      url: 'git+https://github.com/NicollasFrazao/boardwright.git',
    },
    license: root.license,
    author: root.author,
    type: 'module',
    bin: { [PACKAGE_NAME]: 'cli.js' },
    files: PACKAGE_FILES.filter((file) => file !== 'README.md' && file !== 'LICENSE'),
    // The bundle targets Node 24, the runtime of the Action; the repository itself develops on Node 26.
    engines: { node: '>=24' },
    dependencies: {
      '@anthropic-ai/claude-agent-sdk': sdk,
      [SANDBOX_RUNTIME]: sandbox,
    },
  };
}

/** The version package-lock.json pins for a top-level package. */
function pinned(lock, name) {
  const version = lock.packages?.[`node_modules/${name}`]?.version;

  if (typeof version !== 'string') {
    throw new Error(`package-lock.json does not pin ${name}.`);
  }

  return version;
}
