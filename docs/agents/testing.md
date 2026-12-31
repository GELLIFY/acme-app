# Testing

Tests use `bun:test` and sit next to the code. Run them with `scripts/check.sh test`, because
plain `pnpm test` needs a `.env`.

- **Database:** import the app database as usual. `src/tests/testing-db.ts` replaces it with an
  in-memory one, migrated and reset for each test.
- **Routes with an id or a wildcard:** add each one to `routesWithId` in
  `src/server/api/rest/user-isolation.test.ts`, which tests it with two users. A wildcard that
  reaches no user's item goes in `routesWithoutId`, with its number of handlers. The tests fail if
  a route is in neither, if that number changes, or if `index.ts`, `lambda.ts` or `handler.ts` in
  `src/server` adds a route: routes go in `app.ts`. They don't see ids in a query string or a body.
- **UI:** use the helpers in `src/tests/test-utils.tsx`.
- Test what users of the code can observe, not how it works inside.

To try a change in the running app, follow the `verify` skill.
