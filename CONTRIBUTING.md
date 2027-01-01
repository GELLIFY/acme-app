# Contributing

1. Create a branch and make the change, with a test where it makes sense.
2. Run `pnpm check`. It runs the same checks as CI.
3. After committing and before pushing, run `/code-review` in Claude Code and fix what holds up.
   It skips new files that aren't in git yet. It follows [`REVIEW.md`](REVIEW.md), and nothing
   in CI does this for you.
4. Open a pull request with a [Conventional Commits](https://www.conventionalcommits.org)
   title, such as `fix(auth): refuse expired API keys`. Say what changes and how you tried it.
5. When its checks are green, run `pnpm land <number>`. It puts the pull request in GitHub's merge
   queue, which runs the checks again on top of the latest `main` and then merges it.
   If it says the queue is off, as in a private repo on GitHub's Free plan, a person merges the
   pull request on GitHub, and only when every check is green or skipped. See
   [Without the merge queue](docs/agents/landing.md#without-the-merge-queue).

Nobody has to approve it: the [required checks](docs/agents/landing.md) decide. Without the merge
queue GitHub requires none, so the person who merges looks at them. If an AI agent
wrote the code, you are still its author: read it all before landing it.

`/deliver` is the exception: a second agent reviews instead of you, and the change lands unread
unless you ask it to stop first. See [Delivering an issue with agents](docs/agents/delivering.md).

To hand a change to agents, it first has to be a ready issue. Type `/formalize <your request>` in Claude
Code: it writes the issue with things that can be checked, shows it to you, and creates it only when you
say so. You can also write it by hand with **New issue → Change**. Then a person with access reads it
and adds the label `ready-for-dev`, which no agent may do. See
[Two sessions](docs/agents/delivering.md#two-sessions).

Report security problems as described in [`SECURITY.md`](SECURITY.md), not in an issue.
