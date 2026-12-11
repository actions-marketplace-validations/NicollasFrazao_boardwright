---
type: skill
name: Context Refresh
description: Bring the context base back in step with the code after a period of changes. Use when guides describe code that moved, a phase ended, or an agent was misled by a stale document
skillSlug: context-refresh
phases: [C]
generated: 2026-12-05
status: filled
scaffoldVersion: "2.0.0"
---

# Context refresh

A periodic pass over `.context/`, in its own branch (`docs/...`) and pull request
(`docs(context): ...`). It changes documents only; a code problem it finds becomes an issue, and a
gap left open goes to [tech-debt.md](../../docs/tech-debt.md).

1. **List what moved.** Read the history since the last refresh (`git log --stat <last refresh>..`)
   and note new packages, stages, config options, CLI commands, npm scripts, CI jobs, domain words and
   decisions.
2. **Find the stale claims.** For each guide, check every path, command, count and name it states
   against the code: a path under `packages/` that no longer exists, a CI job that was renamed in
   `.github/workflows/ci.yml`, a limit that changed (`DEFAULT_MAX_ATTEMPTS`, `maxChangedLines`), a
   stage that gained a rule. Search for the claim in all its forms (the root `README.md`, the agent
   playbooks, the skills), not only where you expect it.
3. **Ask dotcontext for help on a whole file.** `context({ action: "getMap" })` gives the current
   structure; `fillSingle` on a guide gives a fresh draft to compare with. Keep the curated text and
   take only the facts that changed; never let a generated draft replace a written rule. Never run
   `exportDocs`, `exportContext` or `reverseSync`.
4. **Update in place**, following [development-conventions.md](../../docs/development-conventions.md),
   "Documentation moves with the code". Remove what is no longer true rather than marking it old. A
   decision record is never edited: a changed decision is a new record in `.context/docs/adr/`.
5. **Keep the front matter honest**: `generated` and `status: filled` on every file you finished, and
   no section left as a placeholder.
6. **Re-export and check**: `npm run export:context`, then `npm run check:context` and the rest of the
   quality gate, one command at a time.

The pull request lists each document changed and the claim it corrected.
