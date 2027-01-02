# Testing

Tests use `bun:test` and sit next to the code. Run them with `scripts/check.sh test`, because
plain `pnpm test` needs a `.env`. The check also fails if the run ends without Bun's summary, for
example because code under test calls `process.exit`.

- **Database:** import the app database as usual. `src/tests/testing-db.ts` replaces it with an
  in-memory one, migrated and reset for each test.
- **Routes with an id or a wildcard:** add each one to `routesWithId` in
  `src/server/api/rest/user-isolation.test.ts`, which tests it with two users. A wildcard that
  reaches no user's item goes in `routesWithoutId`, with its number of handlers. The tests fail if
  a route of `app.ts` or `pages.ts` is in neither, if that number changes, or if a call such as
  `.get(`, `.use(` or `.route(` on the server is added in `index.ts`, `lambda.ts` or `handler.ts`.
  Routes go in `app.ts`: those three files are only read as text, so a route that they get from
  another file, or that a middleware answers by itself, is not seen. Neither are ids in a query
  string or a body.
- **UI:** use the helpers in `src/tests/test-utils.tsx`.
- Test what users of the code can observe, not how it works inside.

To try a change in the running app, follow the `verify` skill.

## Rules, properties and examples

- A rule exists only if breaking it does real harm, for example to access, money or other people's
  data. Everything else gets ordinary tests, or none.
- A rule has one main test, whose name is `Rule: ` and the sentence.
  `git grep "Rule: " -- "*.test.ts*"` lists them all.
- Before adding a test, look for the one that already covers it, and extend or replace it.
- The main test is a property when the code is ours, the inputs are many and a run is fast.
  Otherwise it is an example. Never both for the same thing.
- A property (`fast-check`) checks something that is true of the result, and doesn't repeat the
  code. Its generator can produce the cases that break it, and someone has seen it fail.
  `fc.assert` is awaited.
- When a property fails, the code, the test or the rule can be wrong. A rule changes only if the
  issue says so.
