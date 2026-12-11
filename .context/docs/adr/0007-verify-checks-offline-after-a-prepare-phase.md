# 0007. The verify check reaches only the local machine; installing goes in a prepare phase

- Status: accepted
- Date: 2026-12-05
- Issue: [#120](https://github.com/NicollasFrazao/boardwright/issues/120)
- Relates to: [0006](./0006-verify-stage-runs-commands-in-a-sandbox.md) (amends its network rule)

## Context

ADR 0006 gave every verify command the sandbox's allowed hosts. A check that installs dependencies while it
runs depends on the registries at that moment, so a slow mirror or an outage fails a head for a reason that
has nothing to do with the change, and the same head can pass on the next try. The result should depend on
the head and the config only.

## Options

1. **Two phases: `prepare` with the allowed hosts, then `start`, `run` and `stop` with the local machine
   only.** Wins: the check itself cannot reach outside the machine; installs still work.
2. **Keep one phase with the allowed hosts and recommend installing elsewhere.** Loses: nothing enforces it.
3. **No network at all, dependencies from a cache on the machine.** Loses: the runner would have to manage
   per-repository caches; it can come later on top of option 1.

## Decision

- **Config.** `prepare` (optional) runs first with `provider.sandbox.allowedDomains`. `start`, `run` and
  `stop` reach only the local machine unless `allowNetwork: true` (default `false`).
- **Sandbox.** The shell starts the sandbox runtime with no outside host. A script that asks for the
  network (`ShellRequest.network: 'allowed'`) gets the allowed hosts through a per-command list registered
  under a random 128-bit id, removed when the script ends.
- **Result.** A failed or timed-out `prepare` is the head's result, named `(prepare)` in the comment, and
  the check does not run. `timeoutMinutes` bounds both phases together.

## Consequences

- The check's outcome no longer depends on outside services; flakiness from the network moves to `prepare`,
  where its failure says so.
- A check that truly needs an outside host must opt in with `allowNetwork`, which is visible in the config.
- The per-command id is attribution, not a boundary between concurrent scripts: the stage runs one script
  at a time, so no other live id can be presented.
