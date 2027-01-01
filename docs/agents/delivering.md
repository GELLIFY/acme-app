# Delivering an issue with agents

You write what you want in an issue, type one command, and the change ends up on `main`. One agent
builds it, another one tries to break it, and GitHub's merge queue decides.

```
issue → executor → reviewer → pnpm land → merge queue → main
            ↑          │
            └ problems ┘   at most three reviews
```

## Before the first time

- Install [Claude Code](https://code.claude.com/docs/en/setup) and sign in to GitHub with
  `gh auth login`. You need write access to the repo.
- `main` needs the merge queue, with the rules in `.github/rulesets/main.json`. Without it,
  `/deliver` stops at the last step, with a reviewed pull request.
- A new repo doesn't have the label. Create it once:

  ```sh
  gh label create ready-for-dev --description "Read by a person: an agent can take it"
  ```

## 1. Write the issue

On GitHub choose **New issue → Change**. Spend your time on **Done when**: the executor builds it
and the reviewer checks it, line by line. Write things someone can run or see, with the expected
result.

| Can't be checked       | Can be checked                                                        |
| ---------------------- | --------------------------------------------------------------------- |
| The list handles dates | `/todo` shows overdue items first, and one without a date comes last  |
| Errors are clear       | A title of 300 characters answers 400 and the message names the limit |

One issue is one change. If "Done when" has two unrelated halves, write two issues.

## 2. Label it

Read the issue once more, comments included, and add **ready-for-dev**. `/deliver` refuses an issue
without it. In a public repo anyone can write an issue, and agents follow its text: the label says
that someone with access has read it. Read it again if it was edited after that.

## 3. Run it

Open Claude Code in the repo, on an up-to-date `main`, and type:

```
/deliver 123
```

It lands what the reviewer approves without waiting for you. To read the code first, type
`/deliver 123 and stop before landing`.

Leave the session open until it ends. The agents work in their own copies under `.claude/worktrees/`,
so you can keep using yours. You can ask how it is going at any time.

## What you will be asked

- **Permissions.** An agent that needs one asks in your session. In manual mode that is often, so
  auto mode suits this better. Auto mode can refuse to land a pull request that no person approved.
  If it does, open `/permissions` → **Recently blocked** and approve it there, or run the
  `pnpm land` command that Claude shows you.
- **Decisions.** It always stops before a release to production, a change to a repository setting,
  ruleset or Actions policy, and anything on a cloud account.

Landing releases nothing. Production is released by hand, see `docs/agents/aws.md`.

## Where to look

- **The pull request:** what changed, the evidence, what was not verified, and the reviewer's
  verdict for every round.
- **Your session:** a summary at the end. `/tasks` shows the agents at work.
- **A new issue:** what the reviewer found but didn't block on. It has no label, so nothing starts
  until you decide.

## When it stops

| It says                             | What to do                                                            |
| ----------------------------------- | --------------------------------------------------------------------- |
| The issue isn't ready               | Add what is missing, or the label, and run it again                   |
| Problems after three reviews        | Read the last verdict. Usually the issue asks for too much: split it  |
| `Not landed: …`                     | The reason follows. See [Landing a change](landing.md)                |
| The queue removed the change        | It stays open. See "When the queue removes a change" on the same page |
| A command was refused               | Run it yourself if you agree. Agents don't look for a way around      |
| Nothing, because the session closed | `claude --resume`, pick the session, and ask it to go on              |

## How it is made

| File                              | What it holds                                                  |
| --------------------------------- | -------------------------------------------------------------- |
| `.github/ISSUE_TEMPLATE/`         | the four sections                                              |
| `.claude/skills/deliver/SKILL.md` | the loop: who starts, how many rounds, when to stop            |
| `.claude/agents/executor.md`      | how to build: own worktree, checks, pull request, never merges |
| `.claude/agents/reviewer.md`      | how to judge: clean context, runs it, attacks it, only reads   |

- The reviewer doesn't get the executor's report, because someone told that it works looks less hard.
- Both agents keep their context between rounds. The reviewer runs its earlier attacks again each
  time, because a fix can break what already worked.
- They use the model of your session.
- These limits are instructions. What really keeps a bad change out of `main` is the
  [required checks and the queue](landing.md).

When a run goes wrong in a way that can happen again, fix the file that should have prevented it.
