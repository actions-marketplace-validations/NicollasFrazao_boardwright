# Decision records

One file per decision: context, the options weighed, the decision and its consequences. A decision is
changed by a new record that supersedes the old one, never by editing it.

New records copy [TEMPLATE.md](./TEMPLATE.md), take the next number, and add their row here in the
same pull request.

| ADR | Decision |
| --- | --- |
| [0001](./0001-github-as-the-state-store.md) | GitHub is the state store: Status plus a run marker, no database |
| [0002](./0002-local-runner-and-action.md) | One core, two runtimes: a local runner and a GitHub Action; credentials are never stored |
| [0003](./0003-deterministic-merge-policy.md) | Agentic merge is opt-in and decided by deterministic code, through native auto-merge |
| [0004](./0004-agent-credentials-through-documented-methods.md) | The agent authenticates only through the Agent SDK's documented methods (amends 0002) |
| [0005](./0005-github-app-as-the-pipeline-identity.md) | A GitHub App is the pipeline's own identity for what it says, reviews and merges |
| [0006](./0006-verify-stage-runs-commands-in-a-sandbox.md) | The verify stage runs the config's commands locally, in a sandbox, and their exit code decides |
| [0007](./0007-verify-checks-offline-after-a-prepare-phase.md) | The verify check reaches only the local machine; installing goes in a prepare phase (amends 0006) |
| [0008](./0008-a-usage-limit-pauses-the-run-instead-of-failing-it.md) | A usage limit of the agent's provider pauses the run until its reset; it is not a failed attempt (extends the marker of 0001) |
| [0009](./0009-conclude-checks-an-umbrella-before-closing-it.md) | A `conclude` stage checks an umbrella's scope against the default branch and closes it only when every criterion is met |
