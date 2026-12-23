---
status: accepted
---

# One environment per branch

People and agents work on several branches at once, so each branch gets its own database and
address:

- **Database:** `main_<branch>`, in one shared local Postgres. `pnpm dev` creates it.
- **Address:** `http://acme-<branch>.localhost:<port>`. Browsers send `*.localhost` to the local
  machine, so it needs no proxy. The name keeps logins apart, because cookies ignore the port.

Cloud sessions work the same way, each on its own machine.

## Consequences

- Databases of deleted branches stay until someone drops them.
- Many running branches share Postgres's `max_connections`.
