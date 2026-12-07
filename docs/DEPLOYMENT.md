# Deploying to Cloudways Velocity

The app is one Node.js application: API, React front end and background
tasks in one process. Velocity has no separate worker processes, so
background work goes through the `background_tasks` table, and the server
works through it every minute.

## 1. Database

Create a **PostgreSQL** database for the app in Velocity (not Supabase: the
app needs only plain Postgres, and Velocity's sits next to the app on the
same account). Turn on backups if offered.

Velocity adds `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` and `PGDATABASE` to
the app's environment variables when the database is created. The app uses
them as they are, so there is nothing to copy. (`DATABASE_URL` works too, and
wins if both are set.)

Encryption: if the string contains `sslmode=require`, the connection is
encrypted automatically. If Velocity says TLS is required but the string has
no `sslmode`, set `DATABASE_SSL=true`. To also verify the server's
certificate, put the provider's CA certificate (base64) in
`DATABASE_CA_CERT_BASE64`.

Migrations run automatically every time the server starts, before it accepts
requests. `npm run db:migrate` runs them by hand.

## 2. Application

| Setting | Value |
|---|---|
| Repository | `FixingPixels/Preconestimator`, branch `main` |
| Framework preset | **Other**, then **SSR** (not Vite CSR: that publishes static files with no server) |
| Package manager | npm |
| Node version | 22 or 24 LTS |
| Install command | `npm ci --include=dev` |
| Build command | `npm run build` |
| Start command / entry file | `npm start`, or entry file `dist/server/index.js` |
| Health check | `GET /api/health` returns `{"ok":true}` |

`--include=dev` matters: the build tools (Vite, tsup) are dev dependencies,
and `npm ci` skips them if the build environment sets `NODE_ENV=production`.

The server listens on `PORT` (default 3000). If Velocity assigns a port, it
passes it in `PORT`.

## 3. Environment variables

Set these in Velocity → Environment Variables. `.env.example` lists them all.

| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | `production` |
| `APP_URL` | yes | `https://bids.larkinbuilders.com` |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | yes | added by Velocity in step 1 (or set `DATABASE_URL`) |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` | yes | step 5 |
| `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64`, `GOOGLE_IMPERSONATE_USER` | Phase 2 | step 6 |
| `JOBTREAD_GRANT_KEY` | Phase 1 | JobTread → Settings → API |
| `ANTHROPIC_API_KEY` | yes | console.anthropic.com |
| `AIRTABLE_TOKEN` | for the Airtable sync | step 7 |
| `AIRTABLE_BASE_ID` | for the Airtable sync | `appSpFLFeRXfi2fEP` (Bid Request Tracker) |

Never set `AUTH_DEV_USER` in production (it is ignored when
`NODE_ENV=production`, but leave it out anyway).

## 4. Background tasks (no setup needed)

Velocity keeps the server running (SSR), so the server works through the
`background_tasks` queue itself: a tick every minute, each stopping after
`TICK_BUDGET_SECONDS` (default 50). Nothing needs configuring.

Check it works: open **System** in the app. "Last run under a minute ago"
should be green, and **Queue a test task** should show `system.ping` as done
within a minute.

**Optional cron backup.** A cron job running `dist/server/cron.js` every
minute does the same work and is safe alongside the in-app loop (tasks are
claimed with `FOR UPDATE SKIP LOCKED`; a task whose run is killed is retried
once its lease, `TASK_LEASE_SECONDS`, expires). Cron does not load the app's
environment variables, so source them first:

```
. /etc/profile && node dist/server/cron.js
```

The leading `. ` (dot, space) is the shell's "load this file" command, not a
`./` path. Velocity's cron screen may only accept a script path; in that case
skip cron. To run tasks from cron only, set `TASK_LOOP=false`.

## 5. Domain and Google sign-in

1. In Velocity, add the domain `bids.larkinbuilders.com` and follow its DNS
   instructions (a CNAME at your DNS host), then enable SSL.
2. In Google Cloud Console (a project owned by the Larkin Workspace):
   - OAuth consent screen: user type **Internal**, so only Larkin accounts
     can sign in at all.
   - Credentials → OAuth client ID → Web application. Authorized redirect URI:
     `https://bids.larkinbuilders.com/auth/callback`. For local testing, add
     `http://localhost:5173/auth/callback`.
3. Put the client ID and secret into `GOOGLE_OAUTH_CLIENT_ID` and
   `GOOGLE_OAUTH_CLIENT_SECRET`.

The app also checks the account on every sign-in: the address must be a
verified `@larkinbuilders.com` Workspace account.

## 6. Gmail, Drive and Sheets (Phase 2)

These run from cron with nobody signed in, so they use a service account with
domain-wide delegation acting as one user (`GOOGLE_IMPERSONATE_USER`).

1. Same Google Cloud project: enable the Gmail, Drive and Sheets APIs.
2. Create a service account and a JSON key. Encode it:
   `base64 -w0 key.json`. Put the result in
   `GOOGLE_SERVICE_ACCOUNT_JSON_BASE64`, then delete the local key file.
3. Google Workspace Admin → Security → Access and data control → API controls
   → Domain-wide delegation → Add new: the service account's client ID, with
   scopes
   `https://www.googleapis.com/auth/gmail.modify,https://www.googleapis.com/auth/drive,https://www.googleapis.com/auth/spreadsheets`.
4. Set `GOOGLE_IMPERSONATE_USER` to the mailbox bids arrive in
   (chris@larkinbuilders.com).
5. System page → Gmail, Drive & Sheets → **Test**.

## 7. Airtable Bid Request Tracker

Larkin's bid tracking lives in the Airtable base **Bid Request Tracker**
(`appSpFLFeRXfi2fEP`). The app keeps it current: `airtable.sync` runs every 15
minutes, shortly after each bid is read, and from **System → Airtable sync →
Run now**.

1. In Airtable: account → Developer hub → Personal access tokens → Create.
   Scopes `data.records:read`, `data.records:write`, `schema.bases:read`;
   access: only the Bid Request Tracker base.
2. In Velocity set `AIRTABLE_TOKEN` (mark it Sensitive) and
   `AIRTABLE_BASE_ID=appSpFLFeRXfi2fEP`, then redeploy.
3. System → Airtable → **Test** should name the first job.
4. Before the first run, check that each bidding job's code in the app equals
   its Airtable Job Code, and that its package codes match Airtable's Package
   IDs (e.g. `OAK-07B`). Packages that don't match are listed under "Packages
   not in Airtable" and their bids are not pushed.

Who writes what: Airtable owns jobs, packages and invitations (the
`bid-project-setup` and `bid-send` skills); the app owns everything from
receiving a bid onward. The sync never deletes an Airtable record, never writes
a computed field (formula, rollup, count, lookup) and never moves a status
backwards.

## Local development

```bash
cp .env.example .env    # then set DATABASE_URL
npm install
npm run db:migrate
npm run dev             # API on :3000, web on http://localhost:5173
npm run cron:dev        # one cron run, by hand
```

Tests need a disposable Postgres database:

```bash
TEST_DATABASE_URL=postgres://postgres@localhost:5432/larkin_bids_test npm test
```
