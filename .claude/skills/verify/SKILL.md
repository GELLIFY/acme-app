---
name: verify
description: Check a change by running the app and using it like a person would. Use before committing a change that affects what the app does, or when asked to verify, try out or demo one.
---

# Verify a change

`pnpm check` says the code is sound. This says the feature works. Only test data
is used, so nothing real is read or sent.

## 1. Start the app

```sh
pnpm install
docker compose up -d --wait db
export BETTER_AUTH_SECRET=fake-secret-for-verify-only-0123456789
export RESEND_API_KEY=re_fake_key_for_verify
pnpm dev
```

- Run `pnpm dev` in the background and wait for `Ready in`. Use the URL it prints:
  the address differs per branch.
- Export the two fake values even if a `.env` exists. They take priority over it,
  so no real email goes out.
- The first run on a branch creates, migrates and seeds its own database. The seeded
  login is at the top of `src/server/db/seed.ts`.
- In a cloud session, a hook puts Node 24 first and starts Docker. If Docker isn't
  running, see `/tmp/dockerd.log`.

`curl <url>/api/health` returns `{"status":"ok"}` when the app reaches its database.

## 2. Use what changed

Go through the changed part, then try something that should fail, such as bad input,
no login, or another user's data.

- **UI:** use a browser tool, such as `agent-browser`, the built-in browser, or
  Playwright, which cloud sessions have.
  Reload after saving something, because the todo list shows new items before the
  server confirms them.
- **REST API:** `curl <url>/api/rest/...`. Without a session cookie or an
  `x-api-key` header, protected routes answer 401.
- **Sign-in over curl:** send an `Origin` header with the printed URL, or it is refused.

Examples that should hold on an unchanged app:

| Action | Result |
|---|---|
| Open `/todo` signed out | Redirect to `/sign-in?return_to=todo` |
| Sign in with a wrong password | "Invalid email or password", still on `/sign-in` |
| Add a one-letter todo | Refused with a validation message |
| Add a normal todo, then reload | It is still there |

## 3. Report

Show what you did and what happened: the command output, or a screenshot for UI
changes. Include the case that should fail. If you couldn't check something, say so.

Then stop the dev server you started, and leave the database container running if
it was already up.
