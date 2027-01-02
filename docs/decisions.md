# Project decisions

A chronological log of decisions specific to `Mikode13/.github`. Cross-project decisions
live in [`Mikode13/engineering`](https://github.com/Mikode13/engineering), and the
mechanics of each workflow are documented in [`README.md`](../README.md); this file records
the reasoning a future maintainer could not recover from either.

## Plugin versions are committed in the functional PR

**Decision.** Content plugins use an opt-in Documentation version check and separate
central workflows to update paired host manifests in the functional PR and publish GitHub
release history after main CI. PR titles choose patch (`fix`), minor (`feat`), or major
(breaking) increments; the distributed diff determines whether a release is needed.

**Context.** Plugin clients read committed manifest versions, whereas npm package versions
are assigned at publication. ADR 0011's registry workflow does not cover this distribution
model. A separate release PR would postpone delivery and add another review cycle.

**Consequences.** The consumer owns only declarative callers and an App installation with
Contents write access. Bash and `jq` process GitHub data without running consumer code in
the privileged job. CI repeats the same calculation without write credentials. Concurrent PRs
that release or repair a plugin must incorporate current main; unrelated changes are
compared with their merge-base. Host-cache updates remain a rollout check. The
central repository owns executable code and integration tests; no Node.js project is
introduced into the content repository.

**Review refinements.** The live main ref and merge-base replace potentially stale event
base metadata. Main CI checks a coherent single version increment against the actual
parent instead of inferring a second release type from the squash message. Existing
discrepant or single-host manifests can be repaired from their highest numeric version.
These changes remove avoidable adoption and recovery failures without relaxing the
atomic App commit or immutable tag checks.

## The Documentation capability formats with the shared export, from a pinned toolchain

**Decision.** The Documentation capability resolves `@mikode13/code-style/prettier` from a
committed [`docs-toolchain/`](../docs-toolchain), rather than passing Prettier an inline
empty configuration and resolving its tools with `pnpm dlx` and `pnpm add` at run time.

**Context.** The step wrote `printf '{}' > prettier.json` and formatted every Markdown file
against it. An empty configuration is not neutral: it selects Prettier's own defaults. On
Markdown containing code examples the two capabilities produced different files — spaces and
double quotes from Documentation, tabs and single quotes from Source — so a repository that
enabled both could not satisfy them at once. Reproduced on a Markdown fixture with `js` and
`json` blocks before anything was changed.

Nothing had failed yet only because no caller combined `documentation` with Markdown code
samples: `Mikode13/engineering` uses the legacy `docs` profile, which runs the repository's
own `docs:check` against the repository's own Prettier resolution, and the content-only
fixture contains prose alone.

The same step resolved `prettier`, `markdownlint-cli2`, `remark-cli`, and
`remark-validate-links` at run time. Version numbers were pinned, but their transitive
graphs were not, so the check that gates every consuming repository could change without a
commit here.

**Consequences.** Documentation now costs a sparse checkout and an install, which is slower
than `pnpm dlx`. The lint configuration has to tolerate what the formatter produces: `MD010`
is disabled inside fenced code blocks because the shared configuration indents embedded code
with tabs, and `MD013` is disabled because line length belongs to `printWidth`. Updating a
documentation tool is now a reviewable lockfile change rather than a silent resolution, and
`@mikode13/code-style` is pinned here like any other dependency — a formatting policy change
reaches the Documentation capability through a deliberate bump, not on its next run.

**Alternatives considered.** Copying the shared option object into a central JSON file would
have removed the checkout, but it recreates the defect one level down: a copy stops tracking
the standard the moment either changes, which is the exact failure `@mikode13/code-style`
exists to prevent. Requiring consumers to own the documentation tooling was rejected because
ADR 0015 defines the Documentation capability as not requiring Node.js, pnpm, or a lockfile
from the consuming repository.

**Lesson.** An empty configuration is a configuration. `{}` reads as "no opinion" and behaves
as "the tool's opinion instead of ours".

## The workflow suites run under Vitest, and `check` no longer runs them

**Decision.** The five `scripts/test-*.mjs` files become Vitest suites under
`tests/integration/`, `pnpm test` runs them, and `pnpm run check` runs formatting, linting,
type checking and the static CI status contract validation only. `pnpm test` aggregates
every offline Vitest project in the workspace, this repository's own suites and the
contract fixtures' alike, with `test:integration` and `test:fixtures` as focused scripts.

**Context.** The previous arrangement broke two active standards at once. The testing
standard puts this repository in scope — it contains executable logic — and requires Vitest
with a fixed `tests/` layout; these were hand-rolled `node:assert` scripts. The git workflow
standard requires a `check` script that runs formatting, linting and type checking and
**must not** run tests; `check` chained five of them.

The tests themselves were never the problem. They install real pinned toolchains, extract
the literal scripts out of the workflow files, and run a real `semantic-release` dry run
against a scratch Git repository — that is what the defects worth catching here need, and
none of it changed. Only the runner, the layout and the script that invokes them did.

`scripts/validate-ci-status-contract.mjs` deliberately stays a script inside `check`. It
asserts that job names in the workflow files match the required status contract: a static
consistency check over repository artifacts, in the same family as `actionlint`, not a
behavioural test.

**Consequences.** `pre-push` now runs the real suites through `pnpm test` rather than
through `check`, and the `workflow and repository checks` job gained an explicit `pnpm test`
step — without it the migration would have silently removed these tests from CI, since
nothing else ran them there. The `release toolchain mechanics` job installs dependencies and
invokes the same suite through Vitest with `RELEASE_TOOLCHAIN_DIRECTORY`, unchanged in
substance. Suites need `allowImportingTsExtensions`, because Vitest resolves TypeScript
itself and the support modules are imported by their real path.

The integration project sets `fileParallelism: false`. `releaseSemverRules` and
`releaseToolchain` both install into `release-toolchain/`, and the second writes generated
configuration files inside it while running; Vitest parallelises test files by default, so
running them as suites introduced a race on shared on-disk state that did not exist while
they were sequential scripts. Serialising the project is the honest fix — the alternative,
giving each suite its own copy of the toolchain, would install the same pinned graph twice
to buy back a few seconds.

Two support artifacts keep extensions the testing standard's suffix table does not list.
`tests/support/fakes/gh.fake.cjs` is copied to an extensionless `gh` executable on a child
process's `PATH`, and an extensionless script only defaults to CommonJS without a sibling
`package.json`; a `.ts` file cannot be executed by Node at all. The package fixtures under
`tests/support/fixtures/` are directory trees whose files are the fixture — a `dist/index.js`
that must be JavaScript on disk. The mandated roots and categories are honoured; only the
extensions differ, because the standard's table describes test _modules_ and has no category
for an on-disk asset that must be executable. Worth raising against the standard rather than
quietly repeating.

## The AI reviewer is a reusable workflow called by a thin caller

**Decision.** The automated pull request reviewer lives here as the reusable workflow
`ai-review.yml` and the scripts in `ai-review/`. Each repository adds a caller on
`pull_request_target` that pins a full SHA. The reviewer's scripts are checked out at
`job.workflow_sha`, the commit that defines the running workflow, instead of being read from
the reviewed repository. The result is the commit status `AI Review / required`, which stays
unrequired: the standard forbids requiring a status a branch can report itself.

**Context.** The reviewer ran as a pilot inside `Mikode13/slop-lab`, where every fix was a
pull request reviewed by the pilot itself. It was promoted once live runs stopped exposing
pipeline defects, after the layered-architecture migration converged across its pushes.
The pilot design assumed a ruleset that requires the workflow at a fixed SHA. That rule runs
the workflow only for the default activity types, so a draft marked ready would wait for the
next push, and it is a separate change to the organization ruleset. A caller reuses the
mechanism the CI workflow already has.

**Consequences.** A caller adopts a reviewer update by moving one SHA, and the previous SHA is
the rollback. The reviewer, its skill and policy revisions, its model, and its harness version change only through
a pull request here, and a repository under review can no longer alter or remove them. The
status is still matched by name, so a workflow a branch adds could report a passing
`AI Review / required`; closing that needs a ruleset that requires the pinned workflow or a dedicated GitHub App,
and until then the check cannot be required. The
token stays in each caller's `ai-review` environment, so adopting the reviewer means creating
that environment there. The 47 tests that covered the pilot's scripts moved with them and run
in `pnpm test`.

**Lesson.** Promote only what live runs have stopped breaking. In a shared repository each
defect the pilot found would have been noise in every adopter.

## A pull request into an integration branch is reviewed against that branch

**Decision.** The reviewed diff starts at the pull request's base branch. For a pull request
into the caller's default branch that is still `github.sha`, the commit the caller was read
from. For one into another branch the caller lists, it is `pull_request.base.sha`, the base
commit the event records. The trusted sources, the repository instructions, the architecture
document and the decision log, still come from `github.sha`, and the publisher revalidates
against the same base the analysis reviewed. Proposed in
[#37](https://github.com/Mikode13/.github/issues/37); the maintainer accepted the event's base
commit over the branch's head on 2026-12-17.

**Context.** [Harness PR #209](https://github.com/Mikode13/harness/pull/209) targeted
`feat/router-integration`. The [failed review](https://github.com/Mikode13/harness/actions/runs/49867486690)
used `github.sha`, which identifies the default branch under `pull_request_target`.
Running `git diff --shortstat` in `Mikode13/harness` shows the effect of the base choice.

| Base                      | Commit range        | Files | Insertions | Deletions |
| ------------------------- | ------------------- | ----: | ---------: | --------: |
| `main`                    | `a42837d...0b678c2` |    46 |      5,229 |       223 |
| `feat/router-integration` | `c71c0ae...0b678c2` |    14 |      1,110 |       198 |

The comparison with `main` included earlier work already on the integration branch.
The reviewed files exceeded the 1,650,000-byte budget, so the review stopped before calling
the provider. Rebuilding the input with the integration base fit the budget with no omissions.

**Alternatives considered.**

- The base branch's head, resolved at run time. Not chosen: the publication job runs later and
  would resolve another commit once the branch moved, and passing it between the jobs changes
  the caller's interface. The event's base commit is the same in both jobs. When it is older
  than the branch, the diff only grows: a pull request that merged newer work from its base
  branch is reviewed with that work, and may again stop fitting the budget.
- The trusted sources from the base branch too. Not chosen: anyone who can push to an
  integration branch could then rewrite the instructions of the reviewer judging the pull
  requests into it.

**Consequences.** A caller that lists an integration branch adopts this by moving its pin.
Nothing from the pull request or the base branch runs: the base branch's name reaches the
scripts only through `env`, in the message of a pull request that conflicts with it. Work
pushed straight to an integration branch is not in the diff of a pull request into it; it is
reviewed in the branch's own pull request into `main`, which is diffed against `main` as before.
A pull request reviewed against an integration branch and then retargeted to `main` would keep
that review's status, so a caller also lists the `edited` event, runs the review for it only when
the base branch changed, and gives any other edit a concurrency group of its own, as the
caller in the README shows.

## Every review marks the head pending before analysis

**Context.** [Issue #40](https://github.com/Mikode13/.github/issues/40) identified a gap
in the base-branch change above. GitHub associates a status with the head SHA and context.
Changing the base changes the diff without changing either key. A previous success could
therefore remain visible throughout the next analysis, which can run for 50 minutes.

A pull request can also pass review against an integration branch, return to draft, switch
to `main` and become ready again. The edit happens while reviews are disabled. The later
`ready_for_review` event carries no base change, so checking only `edited` misses this case.

**Decision.** Every eligible review starts with [`pending`](../ai-review/pending/action.yml).
This job writes `pending` to `AI Review / required` with only `statuses: write`. It reads
no checkout and receives no provider credential. Pin all three actions together.

**Consequences.** New commits incur one extra job and status write. A single prerequisite
now covers every review, including when a draft becomes ready. A failed write stops analysis
and the existing publisher reports a failed review. Drafts and metadata edits still start
no review. The previous status can remain visible while GitHub schedules the job or if GitHub
cannot accept status writes.

## The reviewer reads a folder instead of receiving one prompt

**Context.** The reviewer received everything in one message, capped at 1,650,000 bytes, with a cap
for each file too. A pull request over either was not reviewed at all, as happened to
[harness#219](https://github.com/Mikode13/harness/pull/219), with 92 files. Raising the caps again
only moves the point where that happens, and compaction cannot help: it replaces earlier turns with
a summary, and one message has no earlier turns. One prompt was chosen because a run without
`--auto-approve` stalled on a permission request and the harness allowed three turns.
`harness-cli` 2.1.0 has neither limit and can hold an agent to reading one folder.
[Issue #39](https://github.com/Mikode13/.github/issues/39) has the design.

**Decision.** The prompt keeps what every review needs, and the agent reads the rest from a folder
with the reviewed files, the default branch's files, and the diff in parts when it is large. The
caps on the prompt and on each file are gone.

- **The documents a change is judged against are read whole.** The trusted architecture, decisions
  and README travel in the prompt, and one over 131,072 bytes is read in parts like a large diff. It
  costs about 170,000 tokens for the decision log of the harness, and a search would miss the
  decision nobody thought to look for.
- **What was read is checked, not asked.** The runner compares the parts with the files
  `harness-cli` reports as opened. An unread part starts a second pass, and one still unread at the
  end makes the review `incomplete`. Only lockfiles are exempt.
- **Parts of 24,000 bytes.** Claude Code answers a file over 25,000 tokens with its first page, as a
  completed read. Measured against a stand-in API that counts tokens at several densities: at 1.4
  characters a token, as dense text such as base64 may have, 40,000 characters came back cut, and at
  2.5 they came back whole. A token takes at least one byte, so 24,000 bytes always fit.
- **A compacted review is always checked.** A compaction replaces the prompt with a summary, so the
  result would be given without the trust rules and the contract in full. A second pass has them
  again and checks it. One that is compacted too leaves the review `incomplete`.
- **Candidates are written down.** The second pass has to decide each one the first noted and did not
  decide or left unresolved, and each finding it reported, or the review is `incomplete`. The agent has no tool to write with, so it notes them in its messages,
  which `harness-cli` prints.
- **At most two turns**, as before, now with 35 minutes between them instead of 15 each.
- **Limits.** The review standard asks for explicit limits for time, turns and context. The time is
  35 minutes and the turns are two. The context has 400,000 tokens, given to Claude Code as its
  auto-compact window. That is also its default today for the model in use; measured with the
  stand-in API, both compact at about 367,000. It is set so that a new release cannot move it. The
  calls the agent makes inside a turn are bounded by its time alone.

**Alternatives considered.**

- Keeping one prompt with a higher cap. It fails the same way later.
- Always reading the diff from the folder. A small one would cost extra calls and nothing would be
  gained, since it fits in the prompt.
- A tool that records findings. It would need a server of our own beside the agent, and an exception
  to a folder that only allows reading.
- A reviewer for each module and one for the whole, for very large pull requests. Left until this
  has been tried.

**Consequences.** The size of a pull request no longer decides whether it is reviewed. A large one
costs more calls and time, and the agent decides which files to open beyond the diff, so a review
can miss what the whole files would have shown it. The job summary lists what it opened, which is
how to judge that. Two parts of the design rest on how Claude Code behaves and not on a contract:
how much one read returns, and that messages reach stderr. The integration suite checks both with
the pinned release. A review in the harness starts near
300,000 tokens, because its decision log is read whole, so one that explores much is compacted and
takes a second pass. The first real review runs after the pins move, because this repository's own caller uses the revision this change replaces.

## The repository says what its reviewer reads

**Context.** The [folder](#the-reviewer-reads-a-folder-instead-of-receiving-one-prompt) came with a
fixed list: the architecture, the decisions and the README were read whole in every review of every
repository. In the harness that is 455,725 bytes of decisions for a change that departs from none,
and a document outside the list was never mentioned. The runner also checked what became of each
candidate only when the context had been compacted, and nothing compared a repaired reply with the
one it replaced. [Issue #45](https://github.com/Mikode13/.github/issues/45) has both, and
[ADR 0022](https://github.com/Mikode13/engineering/blob/main/adr/0022-give-each-repository-a-review-guide.md)
gives every repository a `REVIEW.md`.

**Decision.** The reviewer follows the `REVIEW.md` of the default branch, and the fixed list is gone.

- **The result says which documents were needed, in a field of its own.** Version 3 of the review
  contract has `documents`. The runner checks that every part of each needed one was opened, as it
  does with the diff.
- **A fixed finding says what the fix rests on.** The same version has `fixed_by` in each recheck:
  `content` when the files show it, `statement` when it depends on what somebody wrote outside them.
  This revision only checks the field. A person still closes every conversation until the reviewer
  implements [ADR 0023](https://github.com/Mikode13/engineering/blob/main/adr/0023-let-the-reviewer-resolve-fixed-conversations.md).
- **A condition is free text, and only `Always` has a meaning for the runner.** `docs/architecture.md`
  is always read whatever the guide says, as the documentation standard requires.
- **A guide that is missing or cannot be followed stops the review before the provider is called.**
  Its result could not count, so it would only spend. There is no mode that warns: a repository
  adopts this when it moves its pins, in a pull request that also adds the guide.
- **Every candidate written down is accounted for in every review.** The record stays in the runner
  and is published at the end, with the result.
- **A repair is compared with what it repairs.** It has only the reply to work from, so it may not
  lose a candidate or a finding, nor settle what was unresolved.
- **The shared prompt describes no repository.** It said that known defects in `src/` were deliberate
  teaching material. A repository where that is true says it in its guide.

**Alternatives considered.**

- Naming the needed documents in `context`, which already exists in the contract. It would have
  changed nothing in the skill, but that field is prose for a reader, and a missing entry could not
  be told from a document that was not needed.
- Following a guide with errors as far as possible. A row with a wrong path would then drop a
  document from every review, and nobody would notice.
- Publishing each finding as it is found. It needs write access in the job that reads what the pull
  request controls, and a run that stops halfway would leave comments nobody had checked.

**Consequences.** A review pays only for the documents its change needs. The reviewer can still judge
a document unnecessary and be wrong, and only its reason shows it. A review that forgets a candidate
now costs a second pass, where it used to end: how often that happens has to be watched in the first
real reviews. A repository cannot move its pins without a complete guide, and one that later breaks
its guide gets no review until it is corrected. Moving the pins of this repository adds its own
`REVIEW.md`.
