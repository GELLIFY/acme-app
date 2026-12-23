# Testing

Tests use `bun:test` and sit next to the code. Run them with `scripts/check.sh test`, because
plain `pnpm test` needs a `.env`.

- **Database:** import the app database as usual. `src/tests/testing-db.ts` replaces it with an
  in-memory one, migrated and reset for each test.
- **UI:** use the helpers in `src/tests/test-utils.tsx`.
- Test what users of the code can observe, not how it works inside.

To try a change in the running app, follow the `verify` skill.
