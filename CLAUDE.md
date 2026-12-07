# Larkin Bids

Bid leveling app for Larkin Builders. Read README.md and docs/ROADMAP.md first.

- Node 22+, TypeScript. Client in `src/client` (React, Tailwind, shadcn/ui in
  `components/ui`), server in `src/server` (Hono, Drizzle, Postgres), shared
  API types in `src/shared/api.ts`.
- Hosting is Cloudways Velocity: no worker processes, so the web server runs
  the task loop itself (`src/server/tasks/loop.ts`; cron is an optional
  backup). Anything slow or external goes through `background_tasks`
  (`src/server/tasks`), never inline in a request. Handlers must
  be idempotent (they can be retried after a killed run) and should watch
  `ctx.signal`.
- Use dedupe keys for anything triggered by external events (Gmail message
  IDs, schedule slots) so it is never processed twice.
- Schema changes: edit `src/server/db/schema.ts`, then `npm run db:generate`.
  Never edit an applied migration.
- Larkin's process rules carry over from its skills: never send email to
  vendors without explicit approval, never delete Drive files or JobTread
  records, never write formula columns in the shadow budget.
- Airtable (Bid Request Tracker) has one writer per field: it owns jobs,
  packages and invitations; the app owns bids from receipt onward. Never delete
  Airtable records, never write computed fields (enforced by WRITABLE_FIELDS in
  `src/server/integrations/airtable.ts`), never move a status backwards.
- Before committing: `npm run typecheck` and
  `TEST_DATABASE_URL=... npm test`.
