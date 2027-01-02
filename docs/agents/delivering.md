# Delivering an issue with agents

You write what you want in an issue, type one command, and the change ends up on `main`. One agent
builds it, another one tries to break it, and GitHub's merge queue decides.

```
issue → executor → reviewer → pnpm land → merge queue → main
            ↑          │
            └ problems ┘   at most three reviews
```

## Two sessions

Agents work on two sides, each with a session of its own. Nothing passes from one to the other
without you.

| Session      | You start it with           | What it does                                          | What it never does                  |
| ------------ | --------------------------- | ----------------------------------------------------- | ----------------------------------- |
| **Research** | `claude --agent researcher` | orders the backlog, tries ideas, writes issues        | label, start `/deliver`, push, land |
| **Delivery** | `/deliver 123`              | builds one ready issue, reviews it, puts it on `main` | label, release, change a setting    |

Pull `main` before you start either one. The researcher has three jobs, and starts a short-lived helper
when one is large:

- **Backlog:** which open issues are ready, what the others lack, what depends on what, who takes each
  one, and an order to follow.
- **Research:** answers a question with an experiment in a worktree of its own, on local resources
  only, or with sources. It says what it measured, how many times, and what it did not verify.
- **Formalize:** turns a request into an issue. `/formalize <request or issue number>` does only this,
  in any session.

### Where you decide

Before the work starts:

| Decision                                            | How you say it                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| What matters, and in which order                    | You tell the researcher. Its order is a proposal                                                  |
| What a request means, where the code doesn't say    | You answer the questions of `/formalize` or of the researcher, each with the answer it recommends |
| A request becomes an issue                          | You say yes after you see its text                                                                |
| An issue that exists gets a better text             | You put the text there yourself, or ask for a new issue and close the old one                     |
| An agent may build the issue                        | You read it on GitHub and add `ready-for-dev`                                                     |
| An issue that changed may still be built            | You read it again, remove the label and add it back                                               |
| The work starts, and lands if the reviewer approves | You type `/deliver 123`, or add `and stop before landing` and land it yourself                    |

While `/deliver` runs, or when it ends:

| Decision                                                                        | How you say it                                                                                                        |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The issue isn't ready                                                           | You do what it says is missing, and start it again                                                                    |
| An open pull request already refers to the issue                                | It asks if it should go on from there                                                                                 |
| A release, a setting, a cloud account                                           | You do it or allow it, see [below](#what-you-will-be-asked)                                                           |
| A command that was refused                                                      | You approve it or run it yourself                                                                                     |
| Something only you can decide stops an agent, or its steps don't say what to do | It tells you and stops. You answer                                                                                    |
| Problems after three reviews                                                    | You split the issue or change it, then label it again                                                                 |
| The queue is off                                                                | You merge the reviewed pull request yourself                                                                          |
| A security hole that is already on `main`                                       | You report it in private, as `SECURITY.md` says                                                                       |
| What is left over becomes work                                                  | `/deliver` opens an issue for it without showing it to you first. It has no label, so nothing starts until you add it |

With agents, a change reaches `main` only after two things that you do: the label, and the line with
`/deliver`. No agent does either. They don't cover the other ways to `main`: someone who runs
`pnpm land` or asks an agent to, a merge by hand where the queue is off, and the updates that Renovate
merges by itself.

## Before the first time

- Set up the repo as in [Getting started](../../README.md#getting-started): Node, pnpm, bun, Docker and
  `pnpm install`. `/deliver` and `pnpm land` also need [jq](https://jqlang.org/download/).
- Install [Claude Code](https://code.claude.com/docs/en/setup) and sign in to GitHub with
  `gh auth login`. You need write access to the repo. The reviewer's verdicts and the
  follow-up issues are posted under your account.
- `main` needs the merge queue. The command that starts a project turns it on only where GitHub has one:
  a public repo of an organization, or a private one on Enterprise Cloud. To add it later, see "Protect
  `main`" in `docs/new-project.md`, which is in the template if your project deleted it. Without a queue
  `/deliver` stops with a reviewed pull request, and a person merges it. See
  [Without the merge queue](landing.md#without-the-merge-queue).
- The repo needs the label. The same command creates it. By hand:

  ```sh
  gh label create ready-for-dev --description "Read by a person: an agent can take it"
  ```

## 1. Write the issue

Type `/formalize` and what you want, or the number of an issue that isn't ready. It asks what only you
can decide, shows the text, and creates the issue when you say so. An issue that exists already it
doesn't edit: you put the new text there. It also says if the change has to land as two pull requests.

Or write it yourself: on GitHub choose **New issue → Change**. Spend your time on **Done when**: the
executor builds it and the reviewer checks it, line by line. Write things someone can run or see, with
the expected result.

| Can't be checked       | Can be checked                                                        |
| ---------------------- | --------------------------------------------------------------------- |
| The list handles dates | `/todo` shows overdue items first, and one without a date comes last  |
| Errors are clear       | A title of 300 characters answers 400 and the message names the limit |

One issue is one change. If "Done when" has two unrelated halves, write two issues.

## 2. Label it

Read the issue once more, comments included, and add **ready-for-dev**. `/deliver` refuses an issue
without it. In a public repo anyone can write an issue, and agents follow its text: the label says
that someone with access has read it. If the issue changes after that, `/deliver` refuses to start:
read it again, then remove the label and add it back. GitHub says when an issue last changed, not
what changed, so a comment, a ticked "Done when" box or a pull request that refers to it counts too.
Add the label last.

`/deliver` checks this once, when it starts, and keeps a copy of the text. Comments don't stop a run.
Before it lands the change, the issue has to be open, with its label and the same title and body.

An issue can hold text that the page doesn't show: HTML comments, link definitions, attributes, the
alt text of images, collapsed blocks. Choose **Edit** to see them. `/deliver` refuses HTML comments
that are not from the template. It also refuses most invisible characters, which **Edit** doesn't show
either.

## 3. Run it

Pull `main` first, because the agents read AGENTS.md from your checkout. Then open Claude Code there
and type:

```
/deliver 123
```

It lands what the reviewer approves without waiting for you. To read the code first, type
`/deliver 123 and stop before landing`.

Leave the session open until it ends. The agents work in their own copies under `.claude/worktrees/`,
so you can keep using yours. You can ask how it is going at any time.

To stop it, tell Claude to stop the run. To stop one agent, open `/tasks`, select it and press `x`.
The pull request stays open. If it is already in the queue, see
[Taking a change out of the queue](landing.md#taking-a-change-out-of-the-queue).

### In a cloud session

The same commands work in a
[Claude Code cloud session](https://code.claude.com/docs/en/claude-code-on-the-web), so your computer
can be off:

1. Connect GitHub once, as in
   [GitHub authentication options](https://code.claude.com/docs/en/claude-code-on-the-web#github-authentication-options).
   You need write access to the repo.
2. Open a session on this one repository, at [claude.ai/code](https://claude.ai/code) or from the other
   places on that page. Not a thread of a Claude project: there the repo's hooks and deny rules
   [don't apply](https://code.claude.com/docs/en/claude-projects#what-threads-pick-up-from-your-repositories).
3. Type `/formalize …` or `/deliver 123`, as on your computer.

[GitHub's GraphQL is refused there](https://code.claude.com/docs/en/cloud-environments#github-proxy),
and with it `gh pr` and `gh issue`. So the scripts and the agents use `gh api` with REST paths. Keep it
so when you change them. The researcher and `pnpm measures` don't run there.

## What you will be asked

- **Permissions.** An agent that needs one asks in your session. In manual mode that is often, so
  auto mode suits this better. Auto mode can refuse to land a pull request that no person approved.
  If it does, open `/permissions` → **Recently blocked** and approve it there, or run the
  `pnpm land` command that Claude shows you.
- **Decisions.** It always stops before a release to production, a change to a repository setting,
  ruleset or Actions policy, and anything on a cloud account.

Landing releases to `staging`, if the project has it. A person promotes it to production, see
`docs/agents/aws.md`.

## Where to look

- **The pull request:** what changed, the evidence, what was not verified, and the reviewer's
  verdict for every round.
- **Your session:** a summary at the end. `/tasks` shows the agents at work.
- **A new issue:** what the reviewer found but didn't block on, or what is left after three reviews.
  It has no label, so nothing starts until you decide.
- **Only your session:** a security hole that is already on `main`. Claude doesn't publish it. Report
  it in private, as [`SECURITY.md`](../../SECURITY.md) says.

How it goes over time, such as reverts, refusals, rounds and how long each step takes, is in
[Measures](measures.md).

## When it stops

| It says                             | What to do                                                            |
| ----------------------------------- | --------------------------------------------------------------------- |
| The issue isn't ready               | Do what it says, then run it again                                    |
| Problems after three reviews        | Read the last verdict. Usually the issue asks for too much: split it  |
| `Not landed: …`                     | The reason follows. See [Landing a change](landing.md)                |
| The queue removed the change        | It stays open. See "When the queue removes a change" on the same page |
| A command was refused               | Run it yourself if you agree. Agents don't look for a way around      |
| Nothing, because the session closed | `claude --resume`, pick the session, and ask it to go on              |

## How it is made

| File                                      | What it holds                                                   |
| ----------------------------------------- | --------------------------------------------------------------- |
| `.github/ISSUE_TEMPLATE/`                 | the four sections                                               |
| `.claude/agents/researcher.md`            | the research session: its three jobs and its limits             |
| `.claude/agents/experiment.sh`            | keeps an experiment away from real databases, keys and accounts |
| `.claude/skills/formalize/SKILL.md`       | how a request becomes an issue, and when to ask                 |
| `.claude/skills/formalize/draft-ready.sh` | tries `issue-ready.sh` on a draft, before there is an issue     |
| `.claude/skills/deliver/SKILL.md`         | the loop: who starts, how many rounds, when to stop             |
| `.claude/skills/deliver/issue-ready.sh`   | what makes an issue ready: label, no later change, sections     |
| `.claude/agents/executor.md`              | how to build: own worktree, checks, pull request, never merges  |
| `.claude/agents/reviewer.md`              | how to judge: clean context, runs it, attacks it, only reads    |

- The reviewer doesn't get the executor's report, because someone told that it works looks less hard.
- `/formalize`, like `/deliver`, starts only when a person types it. The researcher reads the same
  file when it does that job, so there is one way to write an issue.
- Both agents keep their context between rounds. The reviewer runs its earlier attacks again each
  time, because a fix can break what already worked.
- By default they use the model of your session.
- These limits are instructions. What really keeps a bad change out of `main` is the
  [required checks and the queue](landing.md).

When a run goes wrong in a way that can happen again, fix the file that should have prevented it.
