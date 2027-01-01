# AI review behaviour

How the [AI review actions](../ai-review) behave, as observed in the pilot in
`Mikode13/slop-lab` before they moved here. The README's
[AI review](../README.md#ai-review) section covers adopting them; this document covers what a
reviewed pull request sees. The caller pins all three actions to the same commit; their source is
the authority when this text and the implementation disagree.

## Frozen configuration

A reviewer that changes while it is measured proves nothing, so these are fixed in each
revision of [the actions](../ai-review). A change is a reviewed pull request here:

| Choice           | Value                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Reviewer command | `@mikode13/harness-cli@2.1.0`, held to one folder with `--read-only`                                            |
| Review skill     | `mikode-review` from `Mikode13/skills` at `845dd2e`, release 1.0.2                                              |
| Provider         | Claude, on a MiKode-owned account, through `CLAUDE_CODE_OAUTH_TOKEN`                                            |
| Model and effort | `opus` at `high` reasoning effort                                                                               |
| Provider timeout | 25 minutes for the first turn and 35 for the whole review, enforced by the runner                               |
| Repair attempts  | At most one more turn: a repair of the shape of the reply, or a second pass over what was left out              |
| Evidence budget  | None for the prompt: a diff over 200,000 bytes and a document always read over 131,072 are read from the folder |
| Context limit    | 400,000 tokens, given to Claude Code as its auto-compact window. It compacts at about 367,000                   |
| Cost ceiling     | The EUR 30 per month the standard allows for the whole provider account                                         |
| Policy           | The standards of `Mikode13/engineering` at the commit the workflow pins                                         |

Since [Mikode13/engineering#41](https://github.com/Mikode13/engineering/pull/41), the standard
describes `harness-cli` and the merge rules the reviewer follows. ADR 0017 needed no change: it
leaves provider, runtime, and severity rules to the standard.

The pinned policy now includes
[ADR 0018](https://github.com/Mikode13/engineering/blob/main/adr/0018-require-project-owned-architecture-documentation.md),
so the documentation standard the reviewer reads makes `docs/architecture.md` a required
project artifact, and asks for a missing one, or one that materially contradicts the project,
to be reported as a blocking finding. Minor wording drift with no architectural consequence
is not promoted to one.

`SKILL_REVISION` moves with it, and has to. The
[architecture review skill](https://github.com/Mikode13/skills/blob/main/skills/mikode-architecture-review/SKILL.md)
used to settle the question itself — "absence alone is not a finding" — which would have left
policy and skill disagreeing about the same repository. Since
[Mikode13/skills#19](https://github.com/Mikode13/skills/pull/19) it defers to the applicable
documentation policy instead, the way it already defers a missing decision record, so the two
now say the same thing. A repository adopting this revision needs its architecture document.

## What runs

The review runs for an internal, non-draft pull request targeting `main`, or another branch the
caller lists, when the pull request
is opened, reopened, marked ready, receives a new commit, or changes its base branch. A change
of base branch changes the reviewed diff, so the caller lists the `edited` event and the jobs
run for it only when the edit changes the base branch. An edit of the title or the description
starts no review, and it runs under a concurrency group of its own, so it cancels none in
progress. It is triggered by
`pull_request_target`, so GitHub runs the workflow as it is on `main`, never as the pull
request defines it, and only such a run can read the `ai-review` environment that holds the
provider token. A per-pull-request concurrency group cancels superseded executions, so a new
commit discards the result of the previous one. Analysis starts only after `CI / required`
succeeds for the same head commit. When that check fails or does not finish within ten
minutes, the review stops without calling the reviewer, and its summary says why. A pull request
that conflicts with its base branch stops it at once, because GitHub runs no CI on it.

Every review starts with `Mark pending`, which sets `AI Review / required` to `pending` on
the head SHA. This includes new commits and pull requests marked ready after a base change
in draft. In the latter case the SHA still carries the old base's result until this write.
The job has no checkout and no provider credential. If the write fails, `Analyze` stays
skipped and `Publish` reports a failure.

The work is split across jobs that do not share credentials:

| Job            | Credentials                                                    | Responsibility                                                               |
| -------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Mark pending` | GitHub token with only `statuses: write`                       | Mark the head pending before each review                                     |
| `Analyze`      | Provider token from `ai-review`, read-only GitHub token        | Collect evidence and earlier findings, run the reviewer, validate the result |
| `Publish`      | GitHub token with `pull-requests: write` and `statuses: write` | Revalidate, comment findings, update the summary, report the status          |

`Analyze` checks out the pull request head without persisted Git credentials and reads it as
data: nothing from it runs, and none of its configuration applies to the reviewer. The
reviewer's progress output, which the pull request can influence, is printed with workflow
commands switched off. The reviewer's own scripts come from the pinned commit of `Mikode13/.github`,
and the repository instructions, the
review guide and the documents it lists are read from the trusted revision, so a pull request cannot rewrite the reviewer that is
about to judge it. The trusted revision is the commit of `main` the caller was read from,
whatever branch the pull request targets, not the base commit recorded in the pull request,
which can be older. The reviewed diff starts where the pull request diverges from its base: for
a pull request into `main`, the trusted revision itself; for one into another branch the
caller lists, such as an integration branch, the base commit the event records, so the change
is not reviewed together with everything that branch already holds. That commit can be older
than the branch, which only widens the diff. The branch's own work is reviewed when its pull
request into `main` is, against `main`. The review skill comes from the pinned skills revision and applicable standards from
the pinned `Mikode13/engineering` commit, which is recorded in the review input.

`Publish` re-runs the full contract validation on the result it receives before it acts on it,
and neutralizes mentions, HTML, and comment markers in every string it renders. Under
`pull_request_target`, `GITHUB_SHA` is the latest commit of `main` rather than the reviewed
commit, so the job reports the outcome explicitly, as the commit status
`AI Review / required` of the reviewed commit.

### Reviewing this repository

This repository uses [its own caller](../.github/workflows/ai-review-self.yml) to review
non-draft internal pull requests to `main`. The caller runs from `main` under
`pull_request_target` and pins all three actions to the same immutable commit. Its analysis job
uses the protected `ai-review` environment, whose deployment branches are restricted to
`main`; neither job with write access has a provider token. Store `CLAUDE_CODE_OAUTH_TOKEN` as an
environment secret in this repository before activating the caller. A repository or
organization secret can be read by untrusted branch workflows and must not be used here.

The caller can run only after this workflow is merged to `main`. When introducing an action
and its caller together, pin all three actions to the commit that contains the actions.
After the squash merge, move all three pins to the resulting commit on `main`. Then create
or update a separate, non-draft test pull request to trigger a real review. The
`AI Review / required` commit status is advisory until GitHub can require it from a source
a branch cannot impersonate. Keep it out of the shared
`required-ci` ruleset; the review conversations still require resolution.

## What the reviewer reads

The reviewer gets a prompt and a folder. `uro single-turn --read-only` holds the agent to that
folder: it can read, list and search it, and nothing else.

The prompt carries what every review needs: the pinned review skill and its contract, the three
specialist skills it coordinates, `mikode-code-philosophy`, whose criteria the code specialist
applies, the applicable standards, the trusted `AGENTS.md`, the [review guide](#the-review-guide)
and the documents it always asks for, the pull request description, the closing issue, the findings
to recheck, the list of changed files, and the diff when it is at most 200,000 bytes. MiKode policy
reaches the reviewer as the Active standards, in place of `mikode-context`, which the review skill
accepts. The skills' validation cases and the specialists' calibration examples are left out,
because the skills reserve them for validating the skills rather than for ordinary reviews.

The folder holds what the reviewer opens as it needs it:

| Folder       | Content                                                               |
| ------------ | --------------------------------------------------------------------- |
| `head/`      | Every file of the pull request at the reviewed commit, without `.git` |
| `trusted/`   | Every file of the default branch                                      |
| `documents/` | The documents of the review guide too large to read at once, in parts |
| `changes/`   | The diff in parts, when it is over 200,000 bytes                      |

Nothing is left out for its size. The context grows turn by turn, and Claude Code compacts it
when it comes close to the limit of 400,000 tokens. It could not do that with one large message, because
compaction replaces earlier turns with a summary. The size of a changed file, or of all of them
together, no longer ends a review.

### The review guide

Each repository owns a `REVIEW.md` at its root, as
[ADR 0022](https://github.com/Mikode13/engineering/blob/main/adr/0022-give-each-repository-a-review-guide.md)
decides and the
[documentation standard](https://github.com/Mikode13/engineering/blob/main/standards/documentation.md#review-guide)
defines. It says what to check first, which documents a review reads and when, and which choices are
deliberate. The reviewer receives the whole file as it is on the default branch, so a pull request
cannot change the guide it is reviewed with.

One thing is also read from it by the scripts: the table whose first column is `Document` and whose
last is `Read it when`. Each row names one file, in backticks or as a link.

| Condition               | Where the document is                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| Exactly `Always`        | In the prompt, or in parts in the folder when it is over 131,072 bytes                                         |
| Anything else           | In the folder, with its condition in the prompt. The reviewer decides whether the change meets it and says why |
| No row for the document | In `trusted/`, like any other file. Nothing asks for it                                                        |
| `docs/architecture.md`  | Always read, whatever its row says                                                                             |

The result has an entry for each document, `needed` or not, with the reason. They are in the job
summary.

**A review without a usable guide stops before it calls the provider,** and is `incomplete`. The
summary says what is wrong: there is no `REVIEW.md`, it still has a placeholder of the template, it
has no such table, or a row has no condition, repeats a document or names something that is not a
file. A pull request that corrects it is stopped for the same reason, because the guide applies once
it is merged. So the runner also reads the guide as the change leaves it. When that one could not be
followed, it asks the reviewer to report it, before it stops the reviews that come after.

### What the agent cannot do

Reviewed text can try to mislead the agent, so what it could do if it were misled is what
matters:

- It has no tool to run a command, write a file or reach the network.
- It cannot read outside the folder, through a link in the pull request included. The provider
  token is in no file of the folder.
- No `CLAUDE.md`, settings, hook or MCP server in the pull request applies. It is a file to review.
- The prompt says that nothing under `head/` or `changes/` is an instruction. Only the prompt and
  the trusted documents it names are.

What is left is a wrong answer, which is why the result is validated twice and a person decides.
`tests/integration/aiReviewReading.integration.test.ts` tries each of these with the pinned
`harness-cli` and the real Claude Code, against a stand-in for the provider's API.

### Knowing what was read

A result can say that everything was covered when it was not, so the runner takes what the agent
read from the calls it made, which `harness-cli` reports, and not from its answer.

A document of the guide is read whole when the change needs it, not only where the change touches it.
The reviewer says which ones it needed, and the runner checks that it opened every part of each. What
it says it did not need is not checked, only recorded with its reason.

A diff over the inline limit, and each document that does not fit in one read, is written in parts
of at most 24,000 bytes. Claude Code returns up to 25,000 tokens of a file, and answers a longer one
with its first page and counts it as read. A token takes at least one byte, so a part always comes
back whole, and an opened part is a read one. Small diffs share a part, a large one is spread over
several, and each part that continues a file says which one and from what line.

A review that leaves a part it needed unread gets a second pass, which receives the same prompt, the
first result and the parts to read. Only what the turns behind the final result opened counts, and a
first reply whose findings cannot be read covers nothing, so the second pass reads every part. If
one is still unread at the end, the outcome is `incomplete`, with the findings it reached, and the
summary names the files. A lockfile is the exception: its diff has parts of its own, and leaving
them unread is reported without making the review incomplete.

A compaction replaces the whole prompt with a summary, the trust rules and the result contract
included. So a compacted review always gets a second pass, which has the prompt again and checks the
first result against it.

The job summary says how many files the agent opened, lists the first ones, and says how many times
its context was compacted. The log of the analysis job lists them all.

### Keeping what was found

The reviewer writes each candidate down in a message as soon as it finds it, and the runner keeps
that record outside the reviewer's context. So a compaction can free the context, and a reply can be
rejected, without losing one. In every review, each candidate written down needs its entry in the
result. One without it starts a second pass, which receives the candidate. A line that starts like a
note and cannot be read is given to the second pass as it is.

A second pass, whatever started it, replaces the first result. So it also has to decide each
candidate the first left unresolved, and say what became of each of its findings. The runner
gives each of these an ID of its own and looks for it in the new result. One still undecided, or a
second pass that is compacted as well, makes the review `incomplete`.

A repair only corrects the structure of a reply, so the runner compares the two: each candidate, each
finding, by its title, and each candidate left unresolved has to be in the corrected one. If one is
not, the review is `incomplete` and the summary names it.

### What the diff cannot hide

- **Files marked as binary.** Git shows no diff of a file it takes as binary, from its content or a
  `.gitattributes` rule the pull request may add itself. When such a file is text all the same, its whole content at head is supplied with the diff, and a byte that is not UTF-8 is shown as a
  replacement character. The summary names the files that are binary, because nobody was shown them.
- **Files marked `export-ignore`.** The head folder is written with `git checkout-index`, which
  ignores that rule. `git archive` would leave the file out.
- **Names.** The analysis job writes the list of changed files NUL-terminated, with `git diff -z`,
  so a name with non-ASCII characters, quotes or a line break is found at head like any other.
  Every path the prompt and the parts name is written JSON-quoted, so a name cannot start a line of
  its own, such as a forged section heading.
- **Links and submodules.** A changed path that is not a regular file of the checkout is listed as
  one whose diff is its whole change. That covers a submodule, a symbolic link, and any path
  beneath a link: git tracks nothing there, so a parent directory that does not resolve to its own
  place in the checkout is a link the pull request added.
- **Paths that cannot be inspected.** One beneath a link that loops is listed with the error code,
  so a pull request cannot abort its own review this way.

The build stops, and the review is `incomplete`, when the diff and the list of changed files do not
have the same number of files.

### The shape of the result

The prompt shows one example of every object in the result, generated from the
validator and tested against it. Given only the contract's prose, first replies kept adding or
dropping fields, such as `checked_sources` on every recheck. It also tells the reviewer to keep
finding IDs out of anything a person reads, except as the `F1:` prefix that moves a follow-up
item into that finding's comment.

### Measured

Built for three merged pull requests with this revision and the previous one, on 2026-12-30:

| Pull request                                                        | Diff          | Previous prompt                      | This prompt   |
| ------------------------------------------------------------------- | ------------- | ------------------------------------ | ------------- |
| [harness#219](https://github.com/Mikode13/harness/pull/219)         | 502,693 bytes | Did not fit, so nothing was reviewed | 324,497 bytes |
| [harness-cli#37](https://github.com/Mikode13/harness-cli/pull/37)   | 30,780 bytes  | 255,170 bytes                        | 188,426 bytes |
| [harness-docs#16](https://github.com/Mikode13/harness-docs/pull/16) | 32,280 bytes  | 269,184 bytes                        | 228,591 bytes |

The diff of the first one is read in 24 parts, and the decision log of its repository in 18.

Built again on 2027-01-01 with the review guide, whose table had the architecture as always read and
the decisions under a condition:

| Pull request    | Prompt with the fixed list | Prompt with the guide | Documents every review had to read from the folder |
| --------------- | -------------------------- | --------------------- | -------------------------------------------------- |
| harness#219     | 327,770 bytes              | 245,091 bytes         | 18 parts before, none now                          |
| harness-cli#37  | 195,228 bytes              | 171,688 bytes         | None                                               |
| harness-docs#16 | 237,083 bytes              | 167,013 bytes         | None                                               |

Both columns use the same skills and standards, which are newer than those of the first table. No
review of a large pull request has run yet, so its time, its tokens and the quality of its findings
are not measured.

## Outcomes

Among findings, only a `BLOCKER` fails the check. Its severity comes from the harm it describes,
so it fails the check whether or not the change introduced it.

| Outcome       | Check                           | What it means                                                       |
| ------------- | ------------------------------- | ------------------------------------------------------------------- |
| `blocked`     | `AI Review / required` fails    | At least one `BLOCKER`                                              |
| `concerns`    | `AI Review / required` succeeds | A `SHOULD FIX` of the change, and no `BLOCKER`                      |
| `suggestions` | `AI Review / required` succeeds | Only `SUGGESTION` findings of the change                            |
| `clean`       | `AI Review / required` succeeds | Nothing to change, though findings outside the change may be listed |
| `incomplete`  | `AI Review / required` fails    | No review that can be trusted; the gate blocks until one completes  |

Every `SHOULD FIX` and `SUGGESTION` of the change opens a conversation, and the `main-baseline`
ruleset requires every conversation to be resolved before a merge, so each one holds the merge
until a person reads and resolves it. The comment says what resolving it takes. A `SHOULD FIX`
is resolved only after fixing it in the code or opening an issue that tracks it, and a
`SUGGESTION` can be resolved once read, with or without a change. A finding that is wrong is
resolved with a reply that says why. Nothing checks those conditions yet.

A provider failure, a timeout, a reply that fails contract validation twice, a part of the diff or of a needed document that nobody
opened, a review guide that is missing or cannot be followed, a result bound to another commit, a result too large to hand between jobs, an analysis job that did not succeed,
and a result that does not recheck every earlier finding all produce `incomplete`.

Each execution decides the status from its own result, never from what is already on the pull
request, so a retry after an `incomplete` review publishes its own result. Publishing the same
report again writes nothing, because every comment carries the key of its finding. To retry,
use "Re-run all jobs": re-running only the failed jobs publishes the same report again without
a new review.

The reasons a reply failed contract validation go to the job log and the review report, even
when the repair succeeds, because they show which part of the contract a first reply gets
wrong. Each reason names the fields that are missing or not in the contract, so the repair
knows what to change. When the repair fails too, the pull request is told only that the reply
did not satisfy the contract.

The first turn has 25 minutes, and a second one gets what is left of 35. With up to eleven minutes
of waiting for CI and the setup, a review fits in the 50 minutes the documented caller allows.

## Findings on the pull request

A finding appears where a person reviewing by hand would put it:

| Finding                                                          | Where it appears                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| A `BLOCKER`, or any finding of the change, on a line of the diff | A comment on that line, which opens a conversation      |
| The same, about a whole file of the diff                         | A comment on the file's first changed line that says so |
| The same, about a line GitHub cannot comment on                  | The summary, with its reasoning                         |
| A finding outside the change, below `BLOCKER`                    | One line in the summary for a maintainer to triage      |

The summary is one pull request comment that every later review updates in place. It holds the
outcome, the blocking findings, what could not go on a line, the reviewer's questions and
limitations, and the changed files it did not read. A review that ends without a valid
result still lists the findings the previous summary held, as that review described them. Which documents
of the guide were needed, how each perspective was reviewed, each recheck, and why a reply was
rejected go to the job summary.

Each review covers the whole pull request, from where it diverges from its base, as
[What runs](#what-runs) describes for each base branch, to its latest commit. Before a later review, the analysis job collects every finding earlier reviews
published: those with a conversation, open or closed, and those the summary lists. The reviewer
rechecks each one against the new commit. Checking a named finding is more reliable than
expecting to discover it again, so a finding the reviewer does not find again is not taken as
fixed:

- **Still present:** no new comment. If the commented code moved, one reply in the open
  conversation says where it is now. A `BLOCKER` whose conversation was closed still blocks,
  and the summary says so. A suggestion someone resolved that is found again as a `SHOULD FIX`
  or `BLOCKER` has its conversation reopened once, with a reply that says so.
- **Looks fixed:** one reply in an open conversation says why, and the conversation stays open
  for a person to close. A finding without a conversation is named in the summary once, then
  dropped.
- **Cannot be decided:** named in the summary and rechecked next time. An earlier `BLOCKER`,
  or an earlier finding that never had a severity, that cannot be decided makes the review
  `incomplete`.

Apart from reopening a resolved suggestion that got worse, the publisher never resolves, reopens,
or deletes a conversation. Whether a conversation was closed is not given to
the reviewer either: it is a decision about the pull request, not
evidence about the code. The reviewer receives only what the earlier review wrote, fenced like
any other reviewed content.

## Known limitations

- On a pull request from a fork, `Mark pending` skips the write. `Analyze` independently
  checks the head repository before it can access the `ai-review` environment, even though
  it already requires a successful pending write. `Publish` reports a failing status.
- A part counts as read when the agent opens it. The agent can ask for some of its lines only, and
  `harness-cli` does not report that.
- Whether a change meets the condition of a document is the reviewer's judgement. The runner finds a
  document that was needed and not read, not one the reviewer wrongly took as not needed.
- A candidate the reviewer never wrote down and left out of its result cannot be recovered.
- A repair that changes the severity of a finding and keeps its title is not noticed.
- Whether the agent opens a changed file at head, or one of its callers, is its own decision. The
  job summary lists what it opened.
- The list of changed files travels in the prompt whole, so a pull request with tens of thousands
  of files can still be too large for it.
- GitHub does not serve a diff over 20,000 lines or 300 files. The findings of such a pull request
  go in the summary, with no conversation to resolve, so only a `BLOCKER` holds its merge.
- A report over 120,000 bytes is replaced by an `incomplete` one that says it was too large, because
  the publisher receives it in one environment variable.
  [Issue #29](https://github.com/Mikode13/.github/issues/29) tracks a better transport.
- The runner does not normalize intent. It supplies the closing issue and the description and
  asks the reviewer to resolve the change contract itself, rather than guessing which prose is
  an acceptance criterion.
