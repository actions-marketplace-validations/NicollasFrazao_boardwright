# boardwright

Agentic delivery pipelines driven by GitHub Projects. Each Status column of your board maps to an
agent role — refine, implement, review, address feedback, and optionally merge — and
boardwright moves cards through that flow the way a person would: on a branch, through a pull request,
under your rulesets and required checks.

> **Status: v0.1.25, early.** The refine, implement, review and address-feedback stages have run end to
> end with a real agent on the local runner: [#49](https://github.com/NicollasFrazao/boardwright/issues/49)
> went from a plan to [#52](https://github.com/NicollasFrazao/boardwright/pull/52), reviewed, fixed and
> approved. The Action and the merge stage have not yet run with a real agent. The roadmap is
> [issue #1](https://github.com/NicollasFrazao/boardwright/issues/1).

## How it works

- **The board is the source of truth.** A config file maps statuses to stages; a reconciliation loop
  reads the board, claims an item, runs the stage's agent in its own git worktree, and moves the card.
  State lives on GitHub (the Status plus a run marker comment), so there is no database.
- **Two runtimes, one core.** A local runner (CLI/daemon) and a GitHub Action, both running the same
  tick and authenticating the agent the same way.
- **Your repository's context decides the agent.** Playbooks and skills come from the repository's
  [dotcontext](https://github.com/vinilana/dotcontext) base (`.context/agents`, `.context/skills`),
  selected by PREVC phase; repositories without one fall back to `AGENTS.md`/`CLAUDE.md`.
- **Claude first, providers pluggable** behind an `AgentProvider` interface.
- **Merging is human by default.** Agentic merge is an opt-in stage decided by a deterministic policy
  (required checks, unresolved threads, review verdict, path denylist, size), through native
  auto-merge, never by bypassing the ruleset.

## The flow

A person releases an issue to the pipeline by adding the `boardwright:agent` label (they need triage
access to the repository) and moving its card to the Status a stage starts from. From there:

| Stage | Starts from | While it runs | When it succeeds | When the agent needs a person | What the agent does |
| --- | --- | --- | --- | --- | --- |
| `refine` (optional) | Refine | — | Ready | Todo | Reads the code and posts a plan on the issue; changes nothing. A plan that splits the issue makes the pipeline open the sub-issues instead |
| `implement` | Ready | In Progress | In review | Todo | Works on its own branch and opens a pull request that closes the issue, assigned to the issue's assignees. Skips an issue with sub-issues (`has-sub-issues`): they deliver it |
| `conclude` (optional) | In Progress | — | Done | In review | Once every sub-issue of an umbrella issue is closed and one carries the trigger label, checks each criterion of the umbrella against the default branch. Closes it only when all are met; otherwise posts the gaps and suggested follow-ups, and opens nothing ([ADR 0009](.context/docs/adr/0009-conclude-checks-an-umbrella-before-closing-it.md)) |
| `review` | In review | — | — | — | Reviews each new head of the pull request; comments only, unless `approve` is on |
| `address-feedback` | In review | — | — | — | Pushes fixes for unresolved review threads, failing checks, the pipeline's change request on the head and conflicts with the base (merged in, never rebased), then the pipeline resolves the threads it addressed |
| `merge` (opt-in) | In review | — | — | — | No agent by default: a deterministic policy merges through native auto-merge |

The card reaches Done the way it does today: your board's automation moves it when the pull request is
merged. A failed run is retried on a later tick, up to `maxAttempts`; then the pipeline gives up and
comments on the issue (and moves the card to Todo for `refine` and `implement`, to In review for
`conclude`). Deleting that comment
lets it try again. `review` counts its attempts per head of the pull request, so a new push is
reviewed from attempt 1 even after it gave up on the last head.

When refine finds an issue too large for one pull request, its plan says how to split it, and the pipeline
opens the sub-issues in order: each one is assigned like the issue, linked as its sub-issue, says which
sub-issue blocks it, and is left without the trigger label, because releasing work stays a person's
decision. The plan comment lists them. The issue itself is never implemented as a whole: implement skips any
issue with sub-issues, whoever created them.

When the agent's provider refuses a session for a usage limit (for example, the subscription's 5-hour
limit), the run is paused, not failed: it does not count as an attempt, no other agent session starts
until the reset time the provider gave, in the session or in the text of its refusal (15 minutes when
it gave none), and the same attempt starts again after it. Stages without an agent go on.

Each run leaves a hidden marker comment on the issue. Markers make every action safe to repeat: a tick
that is interrupted, or two runners on the same board, never run the same attempt twice.

## Try it

With Node 24 or newer:

```bash
npm install --global boardwright
export GITHUB_TOKEN=$(gh auth token)   # a token that can read your board (project scope) and repositories
boardwright init --owner <login> --project <number> --repository <owner/name>
boardwright doctor                     # checks the config against the board; changes nothing
boardwright once --dry-run             # prints what one tick would do; changes nothing
boardwright once                       # runs the due stages: needs ANTHROPIC_API_KEY (or another documented method)
boardwright run                        # keeps ticking until Ctrl+C
boardwright serve                      # a read-only monitoring screen on http://127.0.0.1:4317/
```

`boardwright serve` shows, in the browser, what needs you, what is running and what comes next, instead
of repeating the board's columns:
- **Figures:** running, needs you, queue, done in the last 7 days, and the success rate.
- **Repository filter:** chips that filter every section; the choice stays in the address.
- **Needs you:** each open issue whose last run ended blocked, denied or gave up, and each pull request
  the merge stage holds for its current head, with the reason and what to do.
- **Running now:** each run in flight, with the time left before its timeout.
- **Queue:** the released open issues, furthest along the board first, with their last run and pull
  request.
- **Done and activity:** what closed in the last 7 days (collapsed), and the latest 10 runs, with the
  rest one click away.

On a wide screen, recent activity is a column on the right that stays in view. It works in light and dark,
and on a phone. It reads
the same board and run markers as the stages, refreshes every minute, reads GitHub at most once a
minute however many pages are open, and never writes. It listens on `127.0.0.1` only; `--port <number>`
picks another port.

Instead of exporting the variables before every run, put them in a file and pass
`--env-file <path>` to any command, such as `boardwright doctor --env-file .env`. Node's own `.env`
parser reads it; a variable already set in the shell wins over the file, and the GitHub tokens are
still removed from the agent's environment. Keep that file out of version control.

From a clone, `npm run boardwright -- <command>` runs the same CLI from the sources on Node 26.

The agent authenticates only through the [Claude Agent SDK's documented methods](https://code.claude.com/docs/en/agent-sdk/quickstart):
an API key, Amazon Bedrock, Claude Platform on AWS, Google Cloud or Microsoft Foundry. boardwright never
offers or handles a claude.ai login.

## GitHub Action

The Action runs one tick per workflow run, the same `tick()` as `once`. Every tick reads the whole
board, so the events only decide *when* it looks; a missed event is caught by the next one or by the
schedule.

```yaml
name: boardwright

on:
  issues:
    types: [labeled]
  pull_request_review:
  check_suite:
    types: [completed]
  schedule:
    - cron: '*/15 * * * *'
  workflow_dispatch:

# One tick at a time; a queued run is enough, since the next tick sees everything that happened.
concurrency:
  group: boardwright
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  tick:
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v7          # the repository that holds pipeline.config.yml
      - uses: NicollasFrazao/boardwright@<commit sha of v0.1.25>   # pin by commit, not by tag
        with:
          github-token: ${{ secrets.BOARDWRIGHT_GITHUB_TOKEN }}
          # merge-token: ${{ secrets.BOARDWRIGHT_MERGE_TOKEN }}  # only with a merge stage
          # app-id: ${{ vars.BOARDWRIGHT_APP_ID }}               # the pipeline's GitHub App (ADR 0005), instead of merge-token
          # app-private-key: ${{ secrets.BOARDWRIGHT_APP_PRIVATE_KEY }}
          # dry-run: true
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Input | Default | |
| --- | --- | --- |
| `github-token` | — (required) | Reads the board and writes to the repositories. A user's Project needs a classic token with the `project` scope; the job's `GITHUB_TOKEN` cannot read it. |
| `merge-token` | `''` | The merge stage's token, an identity other than the one that opens pull requests. |
| `config` | `pipeline.config.yml` | The config, relative to the workspace. |
| `dry-run` | `false` | Print what the tick would do and change nothing. |

The agent's credentials go on the step's `env`, never as inputs: `ANTHROPIC_API_KEY` or a cloud
provider's variables. The Action runs on `node24`; on its first run in a job it downloads the Claude
Agent SDK and its native binary from npm, at the versions `package-lock.json` pins, and refuses any
tarball whose hash differs from the lockfile's.

## Configuration

`pipeline.config.yml`, at the root of the repository the runner or the Action reads it from
(`--config` and the Action's `config` input name another path). `boardwright init` writes a starter,
and `boardwright doctor` checks it against the board. Every option below shows its default; the
commented ones have none.

```yaml
project:
  owner: your-login              # required: the user or organization that owns the board
  number: 1                      # required: the board's number, from its URL
  statusField: Status            # the single-select field whose options are the columns
repositories:                    # required: the only repositories the pipeline acts on (owner/name)
  - your-login/your-repository
trigger:
  label: boardwright:agent       # an issue enters the pipeline only with this label...
  requireTriage: true            # ...added by someone with triage access or more
concurrency: 1                   # agent and verify runs one tick may start, nearest to done first; the rest wait (the merge policy check needs no slot)
provider:
  name: claude
  # model: claude-opus-5-5       # default: the Agent SDK's own
  sandbox:                       # the agent's shell commands run in the Claude Code sandbox
    enabled: true                # needs bubblewrap and socat on Linux; a session refuses to start without them
    # allowedDomains:            # the hosts commands may reach; default: npm, PyPI, Packagist and GitHub's download hosts
    #   - registry.npmjs.org
    # allowUnixSockets: false    # true lets commands reach Unix sockets, such as a test database's; Docker and the
    #                            # session's agents stay hidden (on Linux the sandbox cannot allow one socket by path)
git:
  # author:                      # who the agent's commits are attributed to; default: git's own config
  #   name: boardwright
  #   email: boardwright@users.noreply.github.com
guardRails:
  deniedPaths:                   # paths an agent may never change, checked in the session and on the diff
    - .github/workflows/**
    - '**/.env'
    - '**/.env.*'
    - '**/*.pem'
    - '**/*.key'
  maxTurns: 80                   # per run
  timeoutMinutes: 60             # per run
  maxAttempts: 3                 # per stage and issue (review: per head), before the pipeline gives up
board:                           # board hygiene, before the stages; every part off by default
  addNewIssues: false            # add the open issues created in the last newIssueWindowDays
  newIssueWindowDays: 2
  inferFields: []                # e.g. [Track]: single-select fields to fill from the repository's other items
  followSubIssues: false         # move a parent that has not started once a sub-issue has
  parents:
    notStarted: [Todo, Ready]    # an empty Status counts too
    started: [In Progress, In review]
    status: In Progress
stages:                          # required: at least one, each id at most once
  - id: implement
```

### Board hygiene

What a person or a board workflow would otherwise do by hand, run at the start of every tick and shown
by `once --dry-run`. No agent is involved, and each part is safe to repeat:

- **`addNewIssues`** adds the open issues of the allowlisted repositories that were created in the last
  `newIssueWindowDays` and are not on the board. Older issues are never added, so turning it on does not
  pull in a backlog.
- **`inferFields`** fills an empty single-select field (such as `Track`) with the most common value among
  the other items of the same repository, the first by name on a tie. An item whose repository has no
  valued item is left alone, and so is any field that already has a value.
- **`followSubIssues`** moves a parent issue whose Status is empty or `notStarted` to `status` once one of
  its sub-issues is `started`, so an umbrella card follows its children. With a `conclude` stage, a parent
  it parked in its `blocked` Status (an umbrella with gaps) moves back the same way.

Moving a labelled issue to Ready stays with a person: releasing work to an agent is a decision, not
hygiene.

### Stages

Every agent stage takes `maxTurns`, `timeoutMinutes` and `maxAttempts`, overriding the guard rails for that
stage, and a `context` that chooses the playbook from the repository's
[dotcontext](https://github.com/vinilana/dotcontext) base: `phase` (PREVC: `P`, `R`, `E`, `V`, `C`),
`agent` (the playbook) and `agentByLabel` (a playbook per issue label).

| Stage | Statuses (default) | `context` (default) |
| --- | --- | --- |
| `refine` | `when: Refine`, `done: Ready`, `blocked: Todo` | `P`, `architect-specialist` |
| `conclude` | `when: In Progress`, `done: Done`, `blocked: In review` | `V`, `code-reviewer` |
| `implement` | `when: Ready`, `claim: In Progress`, `done: In review`, `blocked: Todo` | `E`, `feature-developer`, `bug: bug-fixer` |
| `review` | `when: In review` | `R`, `code-reviewer` |
| `address-feedback` | `when: In review` | `E`, `feature-developer`, `bug: bug-fixer` |
| `verify` | `when: In review` | none: it runs commands, not an agent |
| `merge` | `when: In review` | `V`, `security-auditor` (the gatekeeper of `mode: agent`) |

A status is written as `when: { status: Ready }`. The Status options must already exist on the board:
boardwright never creates them, and `doctor` lists the ones that are missing.

A board without a column for blocked cards can set `blocked` to the stage's own `when` Status. A blocked or
denied run then leaves the card where it is, and the stage waits for a person instead of trying again: once
they have answered, they remove the trigger label and add it again. `doctor` warns about this setup so the
signal is not forgotten.

The `review` stage only comments by default. With `approve: true` it submits its verdict as an approval or
a change request, so a ruleset that requires approving reviews can pass without a person. That needs a
GitHub App (`BOARDWRIGHT_APP_ID` and its key, [ADR 0005](.context/docs/adr/0005-github-app-as-the-pipeline-identity.md)):
the App submits the reviews, because GitHub does not let the author of a pull request approve it. An
agent's approval then stands in for a person's review, so turning it on is a trust decision.

### The verify stage

Off unless the config lists it. When the pipeline's review approved the head of a pull request, it checks
that head out on the runner's machine, starts the application, runs a check against it and posts the result
on the pull request: the exit code of `run`, with the end of the output. `prepare` installs first with the
allowed hosts; `start`, `run` and `stop` then reach only the local machine, so the result depends on
nothing outside it ([ADR 0007](.context/docs/adr/0007-verify-checks-offline-after-a-prepare-phase.md)). A head is verified once; a failure
goes back to the agent as feedback, and `require.verify` on the merge stage holds the merge until the head
passes. The commands come only from the config, and run in Anthropic's sandbox runtime: the credential
files and variables are out of reach, only the checkout is writable, and the network is
`provider.sandbox.allowedDomains` for `prepare` and the local machine for the rest, so Docker is not available to them
([ADR 0006](.context/docs/adr/0006-verify-stage-runs-commands-in-a-sandbox.md)). It runs on the local
runner, which needs bubblewrap, socat and ripgrep on Linux; `doctor` says what is missing.

```yaml
  - id: verify
    prepare: composer install && npm ci   # optional: runs first, with provider.sandbox.allowedDomains
    start: php artisan serve --port=8000   # optional: runs in the background while `run` runs
    waitForPort: 8000                      # optional: wait until the application accepts connections
    readyTimeoutSeconds: 120
    run: make e2e                          # the check: exit 0 passes, anything else fails
    stop: php artisan cache:clear          # optional: runs after `run`, whatever happened
    passEnvironment: [DB_SOCKET]           # variables of the runner the commands see; never a credential
    allowNetwork: false                    # start, run and stop reach only the local machine
    timeoutMinutes: 20
  - id: merge
    require:
      verify: true                         # merge only a head that passed verify
```

The check decides alone, so make it repeatable: install from the lockfile in `prepare`, build the database
and the data it needs from scratch, and depend on no outside service.

The result also shows among the pull request's checks as the `boardwright/verify` commit status, set as
the pipeline's identity (the App needs `statuses: write`; `doctor` warns when it is missing). To make it
a required check, add `boardwright/verify` to the "Require status checks to pass" rule of the branch's
ruleset; the merge stage itself goes by `require.verify` either way.

### The merge stage

Off unless the config lists it. The policy is plain code, the same for every provider, and reads the
pull request fresh each time. A pull request is merged only when it is not a draft, carries the opt-in
label and not the opt-out one, its checks pass, it has no conflict and no unresolved review thread, no
changed path is denied, it is small enough, and (with `agentApproval`) the pipeline's review of the head
commit approves. It is merged at the commit that was evaluated, so a push after the evaluation fails the
merge instead of merging unchecked code. A ruleset that still holds it gets native auto-merge; nothing
bypasses it. The stage needs an identity other than the one that opened the pull request: a GitHub App
you register and install on the repositories (`BOARDWRIGHT_APP_ID` with `BOARDWRIGHT_APP_PRIVATE_KEY_FILE`,
or `BOARDWRIGHT_APP_PRIVATE_KEY` in CI; [ADR 0005](.context/docs/adr/0005-github-app-as-the-pipeline-identity.md)),
which merges as `<app>[bot]`, or a token of another account, `BOARDWRIGHT_MERGE_TOKEN`. The App wins when both
are set.

```yaml
  - id: merge
    mode: auto                   # auto: the policy decides. agent: a read-only gatekeeper may also veto, never force
    method: squash               # squash, merge or rebase
    maxAttempts: 10              # evaluations of new heads before giving up
    require:
      agentApproval: true
      maxChangedLines: 400
      deniedPaths: [.github/**, '**/migrations/**', '**/*.lock', '**/package-lock.json']
      optInLabel: boardwright:merge   # only pull requests with this label are merged; null merges any that passes
      optOutLabel: boardwright:hold   # on a pull request: a person merges it, whatever else holds
```

### Examples

- [`examples/minimal.config.yml`](examples/minimal.config.yml) — implement only; a person reviews and merges.
- [`examples/full-pipeline.config.yml`](examples/full-pipeline.config.yml) — refine, implement, review and
  address feedback over two repositories; a person merges.
- [`examples/agentic-merge.config.yml`](examples/agentic-merge.config.yml) — implement, review, address
  feedback and the merge stage with a gatekeeper; the review approves as the pipeline's GitHub App.
- [`examples/verify.config.yml`](examples/verify.config.yml) — the verify stage starting a Laravel
  application and running its smoke tests, with the merge waiting for a pass.

## Safety model

An agent can do no more than its stage allows:

- **Who can start it:** only issues in the allowlisted repositories, with the trigger label added by
  someone with triage access. A bot or an outside contributor cannot release an issue.
- **What it can touch:** its own worktree and branch. A closed list of tools, no web access, and a hook
  that denies writes to denied paths or outside the worktree and any `git push` or `gh` command. The
  pipeline, not the agent, pushes, after checking the diff against the denylist again; it never pushes to
  the base branch and never force-pushes.
- **What it can read:** the GitHub tokens and the merge token are removed from its environment, and git
  credentials are never written where it could read them.
- **How long it can run:** turn, time and attempt limits per stage.
- **What it can merge:** nothing, unless the merge stage is configured; then only what the deterministic
  policy allows, through the ruleset.

The verify stage runs the pull request's code only through the config's commands, in a sandbox without
the credentials, with writes limited to the checkout and the network to the allowed hosts and the local
machine.

The monitoring screen (`serve`) only reads: it listens on `127.0.0.1`, answers only `GET` for its own
address (so a web page that rebinds its domain to your machine cannot read it), and never puts a token
in a response.

The issue text is untrusted input to a model: these controls limit what it can cause. The threat model
is in [`.context/docs/security.md`](.context/docs/security.md).

## Adding a provider

Agents run behind one port of the core, `AgentProvider` (`packages/core/src/application/ports.ts`):

```ts
interface AgentProvider {
  run(request: AgentRequest): Promise<AgentResult>;
}
```

The request says what to do (`task`: `change` edits and commits, `review` reports a verdict and line
comments, `plan` reports a plan), where (`cwd`, a worktree the pipeline prepared), with which `prompt`,
limits (`maxTurns`, `timeoutMs`) and `deniedPaths`. The result says how it ended (`completed`,
`blocked` when the agent needs a person, `failed`) and carries the pull request text, the review or the
plan. A provider is its own package (`packages/agent-<name>`) that imports only the core and maps the
limits and the denylist to its runtime's own controls; the steps are in
[development-workflow.md](.context/docs/development-workflow.md), "A new agent provider".

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents start at [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
