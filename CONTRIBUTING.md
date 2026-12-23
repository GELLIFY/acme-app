# Contributing

1. Create a branch and make the change, with a test where it makes sense.
2. Run `pnpm check`. It runs the same checks as CI.
3. Open a pull request with a [Conventional Commits](https://www.conventionalcommits.org)
   title, such as `fix(auth): refuse expired API keys`. Say what changes and how you tried it.

It needs green checks and an approval from a [code owner](.github/CODEOWNERS). If an AI agent
wrote the code, you are still its author: read it all before asking for a review.

Report security problems as described in [`SECURITY.md`](SECURITY.md), not in an issue.
