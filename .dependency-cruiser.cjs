// Layer rules, checked by `npm run check:architecture`. The reasoning is in
// .context/docs/architecture.md, "Layer rules".
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'A cycle makes load order matter and the layers meaningless.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'domain-imports-only-node-builtins',
      severity: 'error',
      comment: 'The domain is pure: no application code, no adapter, no npm package. Node built-ins are allowed.',
      from: { path: '^packages/core/src/domain/' },
      to: {
        pathNot: '^packages/core/src/domain/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'application-imports-only-domain',
      severity: 'error',
      comment: 'Use cases talk to the outside through ports declared in the core; zod validates the config at the boundary.',
      from: { path: '^packages/core/src/application/' },
      to: {
        pathNot: [
          '^packages/core/src/(domain|application)/',
          '^node_modules/zod/',
        ],
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'core-imports-no-other-package',
      severity: 'error',
      comment: 'The core is what every runtime shares; it never depends on an adapter or an entry point.',
      from: { path: '^packages/core/src/' },
      to: { path: '^packages/(?!core/)' },
    },
    {
      name: 'adapters-import-only-the-core',
      severity: 'error',
      comment: 'An adapter (GitHub, git, the context base, the sandboxed shell, an agent provider) implements a core port; adapters never import each other.',
      from: { path: '^packages/(github|git|context|shell|agent-[^/]+)/src/' },
      to: { path: '^packages/(?!core/)(?!$1/)' },
    },
    {
      name: 'other-packages-use-only-the-core-api',
      severity: 'error',
      comment: 'Outside the core, only its public API (src/index.ts) is imported, so its internals can change freely.',
      from: { path: '^packages/(?!core/)' },
      to: { path: '^packages/core/src/(?!index\\.ts$)' },
    },
    {
      name: 'nothing-imports-an-entry-point',
      severity: 'error',
      comment: 'The runner and the action are composition roots: they import everything, nothing imports them.',
      from: { pathNot: '^packages/(runner|action)/' },
      to: { path: '^packages/(runner|action)/' },
    },
    {
      name: 'production-code-does-not-import-test-doubles',
      severity: 'error',
      comment: 'packages/testing holds fakes and the GitHub replay for tests; no shipped code may depend on it.',
      from: { path: '^packages/(?!testing/)[^/]+/src/' },
      to: { path: '^packages/testing/' },
    },
    {
      name: 'production-code-does-not-import-tests',
      severity: 'error',
      from: { path: '^packages/[^/]+/src/' },
      to: { path: '^packages/[^/]+/test/' },
    },
    {
      name: 'no-dev-dependencies-in-src',
      severity: 'error',
      comment: 'Published code must not need a devDependency at run time; type-only imports are erased.',
      from: { path: '^packages/[^/]+/src/' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-orphans',
      severity: 'error',
      comment: 'A module nothing imports is dead code (entry points and tests excepted).',
      from: {
        orphan: true,
        pathNot: [
          '^packages/[^/]+/src/(index|cli|main)\\.ts$',
          // The entry of the GitHub Action, bundled into dist/index.js by scripts/build-action.mjs.
          '^packages/runner/src/action\\.ts$',
          '\\.test\\.(ts|mjs)$',
          '^scripts/(check-context-surfaces|build-action|build-npm)\\.mjs$',
          '\\.d\\.ts$',
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.js', '.mjs'],
    },
  },
};
