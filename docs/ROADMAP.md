# Roadmap

Goal: automate as much of Larkin's bid leveling as possible without changing
the process Patrick already works in. The Bid Tracker sheet and the Drive
folders stay the record people look at; the app does the work behind them and
keeps the detail a sheet handles badly (bid lines, scope matrix, plugs,
pricing history).

The process it automates is the one in the Larkin skills: shadow budget →
`bid-project-setup` → `bid-send` → bids come back → `larkin-bid-review`
(+ trade modules such as `bid-review-windows`) → award.

## Phase 0: Foundation (done)

- One Node/TypeScript app for Cloudways Velocity: Hono API + React front end, Postgres (Drizzle).
- Google sign-in limited to verified @larkinbuilders.com Workspace accounts.
- Background tasks without workers: `background_tasks` table, cron every
  minute, `FOR UPDATE SKIP LOCKED`, leases, retries with backoff, schedule
  slots as dedupe keys.
- Data model for jobs, vendors, budget lines, packages, bids, bid documents,
  bid lines, scope items and the scope coverage matrix.
- System page: connection status and tests, cron health, failed-task retry.

## Phase 1: Bid board

Done (pilot: 46 Second Lane insulation):

- Jobs and vendors (Trade, Type, COI expiry, contacts, sender domains)
  synced from JobTread every 30 minutes, or on demand.
- Job page with job code and bid packages (trade, CSI division, budget).
- Package page: upload a bid PDF; Claude reads it in the background
  (`bid.extract`) into lines, options, totals, validity, inclusions,
  exclusions and payment terms. The app matches the vendor, creates or
  revises the bid (`{Package}-{nn}`), runs its own checks (missing date,
  lump sum, no quantities, totals that don't add up, license) and drops the
  file once read. Side-by-side comparison against budget, COI status.

- Job budgets from JobTread (pilot: 40 Oak St): each job's own budget lines
  (not bid requests or purchase orders) with group, cost code, cost type,
  cost and price; refreshed on demand and every 3 hours for jobs with
  packages. Lines gone from JobTread are kept as removed. Packages link to
  budget lines (suggested by cost code / name, then CSI division; people
  confirm) and their budget is the lines' total cost; bids compare against
  cost, not price.

Still to do:

- Committed cost per line from approved purchase orders; write the awarded
  vendor and committed cost back to JobTread on an approved award.
- Shadow budget: draw-line headroom for jobs that have one.
- Link each job to its Drive folder, Bid Tracker and shadow budget.
- Sync Packages and Bids tabs with the Bid Tracker.

## Phase 2: Inbox automation (the missing `bid-inbox-check`)

- Gmail check every few minutes using the history API since the last cursor.
- Match `[Bid ID]` in subjects, including Patrick's forwards; recognise
  unsolicited bids by sender against JobTread vendors.
- Download attachments, file them to `Bid Responses/{Trade}/{Vendor}_{YYYYMMDD}.pdf`,
  update the tracker row (Received, Bid File Link). Notice sent invitations
  and fill Sent Date.
- Daily: draft follow-ups (tracker interval and max), flag expiring COIs,
  warn about packages due within two days. Drafts only; nothing is sent
  without approval.

## Phase 3: Extraction and leveling

- Claude reads each PDF into structured lines, alternates, inclusions and
  exclusions, tax, freight and validity. The app re-adds the math and flags
  mismatches.
- Scope checklist per package from the RFB and shadow budget lines.
- Matrix: included / excluded / allowance / silent for each bid and scope item.
- Plugs for gaps (other bids → budget → history), each overridable.
- Leveled totals; export `{Job} {Trade} Bid Review` sheet in the existing format.

## Phase 4: Budget and award

- Compare with shadow budget lines and draw-line headroom; overruns flagged.
- Clarification and requote drafts.
- Award (Patrick approves): awarded vendor and committed cost to the shadow
  budget and JobTread; "not awarded" drafts.

## Phase 5: Compounding

- Trade modules as code (windows first, then roofing, HVAC, ...).
- Pricing history by trade and vendor feeding plugs and outlier flags.
- MCP endpoint so Claude chats and skills can call the app.
