# Larkin Bids

Bid leveling for Larkin Builders, hosted at `bids.larkinbuilders.com` on
Cloudways Velocity. It automates the bidding process Larkin already runs in
Google Drive, Gmail, the Airtable Bid Request Tracker and JobTread: bid intake, filing,
extraction, scope leveling, budget comparison and award.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the phases and
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) to deploy.

## How it fits together

```
React app ──► Hono API ──► Postgres ◄── task loop (every minute, in the same process)
                 │                              │
                 └─────── JobTread · Airtable · Gmail · Drive · Claude
```

- **Web**: React + Tailwind (`src/client`), served by the API in production.
- **API**: Hono on Node (`src/server`). Every `/api` route requires a signed-in
  `@larkinbuilders.com` user.
- **Background work**: Velocity has no worker processes, but it keeps the
  server running. Work is queued in `background_tasks`; the server runs a tick
  every minute that claims tasks (`FOR UPDATE SKIP LOCKED`) and works for up
  to `TICK_BUDGET_SECONDS`. `dist/server/cron.js` runs the same tick from cron
  as an optional backup. Recurring work is declared in
  `src/server/tasks/schedules.ts`; task handlers are registered in
  `src/server/tasks/index.ts`.
- **Data**: Drizzle schema in `src/server/db/schema.ts`; migrations in
  `drizzle/` (`npm run db:generate` after schema changes).

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API on :3000 and Vite on :5173 (proxying `/api` and `/auth`) |
| `npm run cron:dev` | One cron run against your local database |
| `npm run build` | Builds `dist/client` and `dist/server` |
| `npm start` | Migrates, then serves the built app |
| `npm run typecheck` | Type-checks client and server |
| `npm test` | Unit tests; database tests need `TEST_DATABASE_URL` |
| `npm run db:generate` | New migration from schema changes |
