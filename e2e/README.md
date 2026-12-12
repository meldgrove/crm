# End-to-end tests

Playwright tests that drive the web app and the public pages in a browser,
against a running application with its own disposable database. The
global setup (`e2e/global-setup.ts`) creates the first administrator
(`e2e/support/accounts.ts`) and saves their signed-in session in
`e2e/.auth/`. Tests read the emails the application sends from the local
mail catcher of `compose.dev.yaml`.

## Running the tests

Start PostgreSQL and the mail catcher, create an empty database, build and
start the application, then run the tests:

```sh
docker compose -f compose.dev.yaml up -d
psql postgres://crm:crm@localhost:55433/postgres \
  -c "drop database if exists crm_e2e with (force)" -c "create database crm_e2e"

secret() { node -p "require('node:crypto').randomBytes(32).toString('base64')"; }
export DATABASE_URL=postgres://crm:crm@localhost:55433/crm_e2e APP_URL=http://localhost:3000 \
  AUTH_SECRET="$(secret)" ENCRYPTION_KEY="$(secret)" PUBLIC_CAPTCHA_DIFFICULTY=1000 \
  WEBHOOK_ALLOW_HTTP=true WEBHOOK_ALLOW_PRIVATE_NETWORKS=true

npm run build
RUN_MIGRATIONS=true node apps/server/dist/main.mjs &
# Once it listens, seed the disposable database for legacy password tests.
node e2e/seed-migration.mjs
echo '{"smtpUrl": "smtp://localhost:1025", "from": "Meldgrove CRM <crm@example.org>"}' \
  | node apps/server/dist/cli.mjs settings apply system-email
npx playwright install            # once: downloads the browsers
E2E_BASE_URL=http://localhost:3000 npm run test:e2e
```

- `PUBLIC_CAPTCHA_DIFFICULTY=1000` keeps the security check of public forms
  fast.
- The webhook settings let tests deliver webhooks to receivers on the same
  machine.
- Start each run with an empty database: the global setup only creates the
  administrator when no account exists yet.

Useful options:

```sh
npm run test:e2e -- e2e/core                  # one folder or file
npm run test:e2e -- --grep "invite"           # tests whose title matches
npm run test:e2e -- --headed                  # watch the browser
npx playwright show-trace test-results/<test>/trace.zip
```

A failing test keeps a trace and a screenshot in `test-results/`. With
`CI` set, failures are retried once and an HTML report is written to
`playwright-report/`.

During development you can run the server with `npm run dev:server` and the
Vite dev server instead of the build; point `APP_URL` and `E2E_BASE_URL` at
the Vite address (`http://localhost:5173`).

## Writing tests

- Group tests by area in folders (`e2e/<area>/*.spec.ts`), with shared
  helpers in `e2e/support/` or the area's `fixtures.ts`.
- Use `test.use({ storageState: ADMIN_STATE })` to start signed in as the
  administrator. Create other people, records and API keys through the REST
  API in the test itself.
- Tests run one at a time against one database. Make them independent of
  each other: use unique names and email addresses (at `example.org`) in
  every test, and never rely on data another test created.
- Find elements the way people do: by role, label and visible text.
- Never use real personal data.
