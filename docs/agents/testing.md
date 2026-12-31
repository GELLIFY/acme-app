# Testing

Tests use `bun:test` and sit next to the code. Run them with `scripts/check.sh test`, because
plain `pnpm test` needs a `.env`. The check also fails if the run ends without Bun's summary, for
example because code under test calls `process.exit`.

- **Database:** import the app database as usual. `src/tests/testing-db.ts` replaces it with an
  in-memory one, migrated and reset for each test.
- **Routes with an id or a wildcard:** add each one to `routesWithId` in
  `src/server/api/rest/user-isolation.test.ts`, which tests it with two users. A missing one
  fails the tests.
- **UI:** use the helpers in `src/tests/test-utils.tsx`.
- Test what users of the code can observe, not how it works inside.

To try a change in the running app, follow the `verify` skill.
