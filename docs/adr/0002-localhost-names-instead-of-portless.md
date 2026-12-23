---
status: accepted
---

# `*.localhost` names instead of portless

ADR-0001 put portless in front of the dev servers. It needed a separate install and a
proxy started with sudo on port 443, and cloud sessions could not use it, so there were
two ways to run the app.

`pnpm dev` now starts `next dev` on a free port and opens it at
`http://acme-<branch>.localhost:<port>` (`http://localhost:3000` on `main`). Browsers
resolve those names to the local machine on their own. The database per worktree from
ADR-0001 is unchanged.

## Consequences

- One path on every machine, local or cloud, with nothing to install.
- Logins stay separate per worktree, because each has its own host name. The port alone
  would not do that.
- Local URLs are `http` and include a port. The port can change if the usual one is taken.
