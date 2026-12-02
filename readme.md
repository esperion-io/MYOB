# MYOB Inventory Dashboard

Foundation app for connecting to MYOB Business / AccountRight Online company files via OAuth 2.0 and listing inventory items for a multi-client inventory dashboard.

## Stack

- Node.js 20+ / TypeScript
- Express API + static UI (`public/`)
- Postgres connection store when `DATABASE_URL` is set (Railway); file fallback (`.data/`) for local

## What this gives you

1. OAuth login against MYOB with Contact, Sale, Purchase, and Inventory scopes (`sme-company-file` + contact/sales/purchases/inventory SME scopes)
2. Capture of each client `businessId` (company file GUID) from the OAuth redirect
3. Token exchange + refresh
4. Inventory listing via `GET /{businessId}/Inventory/Item`
5. Connection console UI to authorise files and probe Contact / Sale / Purchase / Inventory access

## MYOB setup (you need to do this)

1. Register for API access at [developer.myob.com](https://developer.myob.com).
2. In [my.MYOB](https://my.myob.com) → **Developer** → **Register App**:
   - App name (e.g. `Esperion Inventory Dashboard`)
   - Redirect URI (must match `MYOB_REDIRECT_URI` exactly)
3. Set the generated **API Key** and **API Secret** as `MYOB_API_KEY` / `MYOB_API_SECRET` on the Render service. They are used on Render only: off Render the app ignores them (see Run locally).
4. Authorising user must be a company file **Administrator**.
5. For keys created after March 2025, use the new SME scopes (already set in `.env.example`): Contact (`sme-contacts-*`), Sale (`sme-sales`), Purchase (`sme-purchases`), Inventory (`sme-inventory`). Re-run **Connect MYOB** after changing scopes so the company file re-consents.
6. MYOB currently expects redirect URIs to be `https://` for newer keys: register the Render service's `https://…/auth/callback`. MYOB is connected from Render only, never from a development machine (see Run locally).

### TODO — values only you can provide

- [ ] `MYOB_API_KEY`
- [ ] `MYOB_API_SECRET`
- [ ] Registered redirect URI matching `MYOB_REDIRECT_URI`
- [ ] `DATABASE_URL` (Railway Postgres reference on the app service)
- [ ] Optional: `TOKEN_ENCRYPTION_KEY` (`openssl rand -base64 32`)
- [ ] At least one MYOB company file (sandbox invite or real client file) with an admin user
- [ ] Optional: `MYOB_CF_USERNAME` / `MYOB_CF_PASSWORD` if your file still requires `x-myobapi-cftoken`

## Railway Postgres

1. In the Railway project: **+ New → Database → PostgreSQL**
2. Open your **app** service → **Variables** → add reference `DATABASE_URL` from Postgres
3. Optional: add `TOKEN_ENCRYPTION_KEY` (long random string)
4. Redeploy the app — logs should show `Connection store: postgres`
5. Allied connects once; tokens persist across redeploys

## Run locally

The dashboard is live on Render for Allied, and its MYOB login is a **single-use refresh token**: if anything on a development machine spends it, production's MYOB connection breaks. So development and testing happen on a local copy of the production database, with sync and MYOB switched off. The rules are in `CLAUDE.md` in the folder above this repository (`allied/CLAUDE.md`); in short:

- **Run the app with the `allied-local-preview` launch config** (`allied/.claude/local-preview.sh`, http://localhost:3112): the local database `allied_dev` only, sync off, MYOB off. To run a branch checked out in another worktree: `allied/.claude/local-preview.sh <worktree path>` (one preview at a time).
- **From 1.20 the preview asks for a sign-in** (up to 1.19 it had no access key). The preview script sets up a local-only admin at boot, which chooses its password at first sign-in; the copy holds no production logins, because the refresh leaves them behind. `stage-check` on the preview needs the script's local tooling key: `DASHBOARD_KEY=local-preview-key node scripts/stage-check.mjs … --base local`.
- **The data is a copy of production** in local Postgres (`allied_dev` on localhost). Refresh it with `allied/.claude/refresh-local-db.sh` (stop the preview first). It reads production read-only and never downloads the MYOB login. Saves (cart, suppliers, minimums) change only the copy.
- `npm run dev` (port 3000) and `npm run dev:local` (port 3111) also run locally, on the database in `.env` / `.env.local` (localhost); prefer the preview. `stage-check --base local` is the preview's port 3112, so for either of these pass `--base http://localhost:<port>`. From 1.20 they ask for a sign-in too: a copy with no login yet needs `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in that file (made-up, local-only values), and `stage-check` needs a `TOOLING_ACCESS_KEY` there. The preview script sets all three itself.
- **Off Render the app enforces this itself** (from 1.19, `src/localGuard.ts`): it refuses to start on a `DATABASE_URL` whose host isn't localhost, 127.0.0.1 or ::1 (as node-postgres reads it: a bracketed `[::1]` is refused, so write `localhost`), never schedules a sync, refuses Sync now, and treats `MYOB_API_KEY` / `MYOB_API_SECRET` as absent. Render sets `RENDER=true`, which turns all of that off there. "Not on Render: MYOB is off on this machine, on purpose" in the boot log is expected.
- **Never** point the app, a script or a test at production's database, put a MYOB key in `.env` or `.env.local`, press **Sync now**, or connect a MYOB company file locally. `setup-local.sh` is retired: it copied production's settings into `.env`.

### Useful endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/auth/login` | Start OAuth |
| GET | `/auth/callback` | OAuth redirect handler |
| GET | `/auth/status` | Config + connected files |
| POST | `/auth/active` | Switch active company `{ "businessId": "..." }` |
| POST | `/auth/logout` | Clear local connections |
| GET | `/api/connection/probe` | Probe Contact / Sale / Purchase / Inventory endpoint access |
| GET | `/api/dashboard/summary` | Dashboard metrics summary |
| GET | `/api/inventory/items?top=100` | List inventory items |
| GET | `/api/inventory/locations` | List inventory locations |
| GET | `/api/company` | Active company file metadata |
| GET | `/dashboard` | Allied inventory dashboard UI |

From 1.20 every route above needs a signed-in admin, except `/auth/callback` (MYOB's redirect, protected by its one-time state, which lasts ten minutes, and good only while the admin who pressed Connect is still signed in) and `/dashboard` (the page itself, which then asks for a sign-in). `/auth/*` is the MYOB connection, not the person sign-in: people sign in through `/api/session`. `/api/health` stays open for uptime checks. See "Signing in and access" below.

## Multi-client model

Each client company file is authorised separately (OAuth with `prompt=consent`). The app stores one connection per `businessId` and lets you switch the active file. Re-run **Connect MYOB** for each client.

## Project layout

```
src/
  index.ts            Express entry
  config.ts           Env config
  localGuard.ts       Off Render: local database only, no sync, no MYOB
  myob/auth.ts        OAuth authorize / token / refresh
  myob/client.ts      Business API client + inventory helpers
  routes/auth.ts      Auth routes
  routes/api.ts       Inventory / company API
  store/connections.ts Local token + company store
public/               Minimal dashboard UI
.env.example          Settings placeholders (MYOB key and secret: Render only)
```

## Notes / caveats

- Access tokens last ~20 minutes; refresh tokens ~1 week. The client refreshes automatically when expired.
- Tokens are stored on disk for local/dev convenience — use a real secret store before production.
- The legacy `GET /accountright` company-file list is deprecated for new keys; `businessId` comes from the OAuth redirect.
- Prefer `https://arl2.api.myob.com/accountright` as the API base for current cloud files.
- Rate limits are roughly 8 req/s and 1M req/day per API key; inventory defaults to page size 400 (max 1000).

## Inventory intelligence dashboard (`/dashboard`)

Decision-support product for Allied Fastenings built on read-only MYOB data.
The connection console at `/` remains the admin surface for OAuth; from 1.20
it opens for a signed-in admin only.

### Architecture

```
MYOB Business API  --(read-only GETs)-->  sync engine  -->  Postgres mirror
                                                              |
                                            analytics (SQL + risk scoring)
                                                              |
                                                    /api/insights/*  -->  /dashboard SPA
```

- `src/sync/engine.ts` mirrors items, locations, suppliers, item-layout sales
  invoices/orders, purchase bills/orders, inventory builds and adjustments into
  `myob_*` tables (paged at 400 rows, throttled under MYOB's 8 req/s limit,
  incremental via `LastModified` high-water marks with a 5-minute overlap).
- `src/insights/queries.ts` computes demand, cover, risk, buildability and
  purchasing suggestions. `platform_*` tables hold product-created data only.
- `public/dashboard.*` is the UI: Overview, Inventory, Products & BOM,
  Purchasing (CSV export), Data & Sync.

### Major product/data decisions

1. **MYOB is strictly read-only.** The sync uses GET only; there is no write
   path anywhere in the codebase. Everything the product creates (derived
   relationships, user-entered BOM rows, suggestions) stays in Postgres and is
   labelled as platform data in the UI.
2. **Position quantities are MYOB facts.** On hand / committed / on order /
   available come from the item master and are never recomputed. Our
   transaction mirror is the *evidence* layer that explains them.
   MYOB's `QuantityAvailable` *includes* on-order stock (verified against
   Allied's file: available = on hand − committed + on order for every item
   with an open PO), so analysis never uses it: cover, buildability and
   purchase suggestions use **free stock = on hand − committed**, with open-PO
   incoming subtracted separately — incoming supply is counted exactly once.
3. **Demand = direct sales + build consumption.** Item-layout invoice lines
   (credit notes net off automatically) plus components consumed by Inventory
   Build transactions. These are distinct MYOB movements, so no double
   counting. Adjustments and transfers are never demand.
4. **Product relationships are derived from Build transactions.** The Business
   API does not expose Auto-Build definitions, so composition is observed from
   builds with a single finished item (confidence grows with corroborating
   builds) and can be supplemented by Allied-entered rows, always labelled
   with their source.
5. **Every number is traceable.** Item pages show the underlying invoices,
   bills, builds, adjustments, open orders and purchase history, plus the risk
   factor breakdown and the arithmetic behind any purchase suggestion.
6. **Suppliers are resolved, regions are platform labels.** A product may have
   several suppliers, recorded by Allied in `platform_item_suppliers` with one
   marked preferred. Effective supplier = Allied's preferred → MYOB primary →
   dominant supplier inferred from purchase-bill history (Allied's file sets a
   MYOB primary on 0 of 3,100 items). Every view labels which applied. Supplier regions
   (NZ / Australia / China / Overseas — other) auto-derive from the MYOB
   address country and are overridable on the Suppliers page; region, lead
   time and notes live in `platform_supplier_meta`, never in MYOB.

7. **Minimum stock levels are Allied's, not MYOB's.** MYOB's `min_level` is
   mirrored for reference but drives nothing. The minimum in force per item
   lives in `platform_min_stock`, set on Purchasing › Minimum stock review:
   average monthly consumption over a chosen window (6, 12 or 18 months) ×
   the supplier's lead time in months, or a figure typed in by hand. It is
   frozen when applied so it can always be explained; the review page shows
   drift and offers a recalculate. The applied minimum feeds the below-min
   flag, the risk score and the cart, and in the order quantity it *replaces*
   the live lead-time term rather than adding to it (`src/insights/minStock.ts`,
   `computeItem` in `queries.ts`).

### Operating it

1. Set `DATABASE_URL` (required), the sign-in settings under "Signing in and
   access" below (`AUTH_SECRET` and a first admin are required on Render from
   1.20) and optionally `SYNC_WINDOW_DAYS` / `TARGET_COVER_WEEKS` /
   `SYNC_INTERVAL_HOURS`.
2. First-time setup of a new deployment only: open its `/dashboard` and run
   **Full sync** (it reads the whole history window; a few minutes for Allied's
   dataset). Allied's live service already syncs on its schedule. Off Render,
   Sync now is refused (1.19).
3. Afterwards use **Incremental sync** (or set `SYNC_INTERVAL_HOURS`).

### Signing in and access (from 1.20)

Everyone signs in as themselves; the shared access key no longer opens the
dashboard. Staff and warehouse logins use a name and a 4-digit code. Admins use
an email and a password (12 or more characters). Admins add, unlock and
deactivate logins on the Users page and tick the pages each person can open;
the Activity page lists every change with who made it and when. The server
checks the permission on every route, so hiding a page is never the only guard.

- Five wrong codes lock a staff or warehouse login until an admin unlocks it.
  Five wrong passwords pause an admin login for 15 minutes.
- A right code clears only the wrong codes typed on the same computer in the
  ten minutes before it, and the person is told how many. Every other wrong
  code stays on the count until an admin clears it.
- A login signs itself out after 15 minutes without activity, unless an admin
  ticked "Keep me signed in on this computer for 30 days" when signing in.
  Work in the connection console counts as activity, as work in a dashboard
  tab does, while a dashboard tab is open in that browser to pass it on to
  the server (`RELEASING.md`, "What 1.20 changed", Screens).
- Reactivating a deactivated login asks for a new code (for an admin, a
  temporary password). The code a staff or warehouse login had before is
  refused as its new one, so the old one does not come back with the login.
- A login's name uses Latin letters, digits, spaces, apostrophes, hyphens and
  full stops. Another alphabet or a hidden mark is refused; letters that only
  look alike (a capital I and a small l) still make different names. An
  admin's email cannot have a hidden character in it.
- `/api/admin/users` takes each tick as true or false. A tick sent as anything
  else is refused, and nothing is saved.
- A tab left open from before 1.20 is only ever told to reload, even in a
  browser where somebody has since signed in.
- Sign-in needs Postgres. With no `DATABASE_URL` there are no logins, and
  every protected route answers 401.
- `src/auth/` holds sign-in, sessions and permissions. `src/routes/auth.ts` is
  the MYOB OAuth connection, a different thing.

| Setting | What it is |
| --- | --- |
| `AUTH_SECRET` | Secret mixed into every stored code and password hash, and into the tokens that protect saves. On Render: required, 32 or more random characters, or the app does not start. Never change it once logins exist: every code and password stops working. The app keeps a fingerprint of it (never the secret) and, on Render, does not start on a different value: the deploy fails with "AUTH_SECRET is not the one the logins were made with. …" and the version that was serving keeps serving. Off Render a fixed development value is used when it is blank, and a different value from the one a copy's logins were made with is only a warning. |
| `AUTH_SECRET_REPLACED` | Normally not set. Set it to exactly `yes` for one start, together with a new `AUTH_SECRET`, to say the secret was replaced on purpose. That start accepts the new secret, signs everyone out, and gives the support login the password in the settings again; an admin must then reset every other code and password. Take it out again afterwards: left in, a mistyped `AUTH_SECRET` would be accepted too (`RELEASING.md`, "Stage 22 deploy", Afterwards). |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | The first admin login (Esperion's support login), created at start-up when both are set (email: an address with no hidden character pasted in with it; password: 12 to 200 characters, no tab or line break). It must choose a new password at first sign-in. The same values do nothing at later starts. A new password value is applied to that login at the next start, which is the way back in if every admin is locked out. The login is found by this email, or, if its email was edited on the Users page since, by its name and the mark the settings left on it. On Render the app does not start while no active admin login exists. |
| `BOOTSTRAP_ADMIN_NAME` | Optional name for that login. Default: Esperion support. |
| `TOOLING_ACCESS_KEY` | Key for release tooling (pass its value to `scripts/stage-check.mjs` as `DASHBOARD_KEY`). Sent as the `x-dashboard-key` header. It reads only: GET under `/api/insights`. It cannot save, and it opens nothing else. On Render: 32 or more random characters and different from `DASHBOARD_ACCESS_KEY`, or it is ignored. Blank means no tooling access. On Render the start-up log says "Release tooling key: on" or "Release tooling key: off (…)". |
| `DASHBOARD_ACCESS_KEY` | The shared access key used up to 1.19. From 1.20 it opens nothing: a request carrying it is a tab left open on 1.19, and is only told to reload, whether or not that browser is signed in. On Render it keeps its value while 1.19 could still be rolled back to, because 1.19 lets everyone in when it is unset (the start-up log says so when it is). After that it is replaced with a fresh random value, never unset (`RELEASING.md`, "Stage 22 deploy"). |
| `APP_BASE_URL` | The dashboard's own public address. Not new, but from 1.20 every signed-in save is checked against it: the browser must say the request came from the host it was sent to, or from this one. On Render it must be exactly the public https address, or saves can be refused with 403 "That request didn't come from the dashboard. Reload the page and try again." |

### Optional tuning

`TARGET_COVER_WEEKS` (default 8) drives purchasing suggestions;
`EXCESS_COVER_WEEKS` (26) and `EXCESS_MIN_VALUE` (250) decide what counts as
overstock; `SYNC_WINDOW_DAYS` (365) bounds transactional history.

### Known limitations (also shown in-app)

- History limited to the sync window; deleted MYOB documents disappear only on
  a full sync; per-location stock split is not exposed by the item master;
  supplier lead times are not yet estimated; service-layout invoices carry no
  item demand.
