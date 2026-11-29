# IHC Inventory — Inguraidhoo Health Center

Web app for managing the health center's stock: medicines, medical consumables, lab supplies, office and housekeeping items, and an equipment register.

Runs entirely on **Netlify**: static web pages + one Netlify Function (`/api`) + **Netlify Database** (managed Postgres). No other service or account is needed.

## Features

- **Staff logins with roles**
  | Role | Can do |
  |---|---|
  | Administrator | Everything: users, settings, departments, categories, delete items |
  | Store keeper / Pharmacist | Add/edit items, receive stock, stock counts, disposal, suppliers, equipment |
  | Staff (nurse / doctor) | View stock, issue to departments, record returns, log equipment faults/services |
  | Viewer | Read-only: stock, transactions, reports |
- **Stock items** grouped by type and category, with unit, dosage form, strength, storage location and reorder level.
- **Batches and expiry dates**: each receipt is stored per batch. Issuing picks the batch that expires first, and the app refuses to issue expired stock.
- **Receive stock** (supplier, invoice no., several items at once) and **Issue stock** (to OPD, Emergency, Lab, and so on).
- **Stock count adjustments**, **disposal / write-off** (expired, damaged, recalled), and **returns** to the store.
- **Alerts**: out of stock, below reorder level, expired, and expiring soon (default 90 days, which you can change).
- **Stock card / transaction ledger**: every change records who made it, when, and the balance afterwards.
- **Equipment register**: asset tags, serial numbers, department, status, warranty, service due dates, and repair/service history.
- **Reports**: stock on hand (with value), consumption by item and department, expiry, and a reorder list. Each one exports to CSV (opens in Excel) or prints / saves as PDF.
- Works on phones and tablets.

## Deploy (first time)

1. **GitHub**: sign in as the health center account and create a new repository (for example `ihc-inventory`). Upload everything in this folder **except** `node_modules` (it is listed in `.gitignore`).
   - Using GitHub Desktop: *File → Add local repository* → choose this folder → *Publish repository*.
2. **Netlify**: sign in with `inguraidhoohealthcenter@gmail.com` → *Add new project → Import an existing project → GitHub* → pick the repository.
   - Build command: leave empty
   - Publish directory: `public` (already set in `netlify.toml`)
   - Click **Deploy**.
3. Netlify sees `@netlify/database` in `package.json`, creates the Postgres database, and runs the migration in `netlify/database/migrations/` automatically.
4. Open the site URL. The first visit shows **first-time setup**: create the administrator account there.
5. Go to **Settings & users** to add staff accounts. Each new user gets a temporary password and must change it at first sign-in.

> Do step 4 right after deploying. Until an admin exists, anyone who opens the link could create the first admin account.

Optional: under *Domain management* in Netlify, rename the site to something like `ihc-inventory.netlify.app`.

## Hosting on Cloudflare Pages (free, no monthly credits)

The same code also runs on Cloudflare Pages (`functions/api/[[path]].js` is the Cloudflare adapter; `server/app.mjs` holds the shared API logic). Data stays in Supabase.

1. In Cloudflare: **Workers & Pages → Create → Pages → Connect to Git**, choose this GitHub repository. Framework preset: **None**. Build command: `npm install`. Build output directory: `public`.
2. Connect the database with **Hyperdrive** (recommended): **Storage & databases → Hyperdrive → Create**, paste the Supabase *Transaction pooler* connection string, and turn **caching off**. Then in the Pages project: **Settings → Bindings → Add → Hyperdrive**, variable name `HYPERDRIVE`.
   (Alternative: add a secret variable `IHC_DB_URL` with the connection string instead.)
3. Redeploy. The site is served at `https://<project>.pages.dev`.

Passwords are stored with PBKDF2 (fast enough for Cloudflare's free plan). Accounts created earlier are upgraded automatically the next time each person signs in.

## Using a Supabase database (optional, saves Netlify credits)

By default the app uses Netlify Database. To keep the data in a free Supabase project instead:

1. Create a project at supabase.com (sign in as the health center). Pick region **South Asia (Mumbai)** and save the database password somewhere safe.
2. In Supabase: **SQL Editor → New query**, paste all of `supabase/schema.sql`, then **Run**.
3. In Supabase: **Connect** → **Transaction pooler** → copy the connection string and put your database password in place of `[YOUR-PASSWORD]`.
4. In Netlify: **Project configuration → Environment variables → Add a variable**. Key: `IHC_DB_URL`, Value: the connection string. Mark it as **secret**.
5. In Netlify: **Deploys → Trigger deploy → Deploy project**. The app now uses Supabase.

The schema switches off Supabase's public data API for these tables (row level security on, no policies). The app reaches the data only through its own server function. Free Supabase projects pause after a week with no activity; open the dashboard and click **Restore** if that happens.

## Day-to-day use

1. **Add items** (*Stock items → Add item*). Enter any stock already on the shelf as *Opening stock*.
2. **Receive stock** when a delivery arrives. Medicines and lab items need a batch number and expiry date.
3. **Issue stock** to departments. Leave the batch on *Auto* so the earliest-expiring batch goes out first.
4. **Monthly**: do a physical count (*item → Count*), dispose of expired batches (*item → Dispose*), and print the consumption and stock-on-hand reports.

## Making changes later

- Database changes must be made as **new** migration files in `netlify/database/migrations/` (for example `20270115000000_add_xyz.sql`). Never edit a migration that has already been deployed, because Netlify will reject the deploy.
- Local development: install the Netlify CLI (`npm i -g netlify-cli`), then run `npm install`, `netlify link`, `netlify dev`, and `npm run db:migrate:local` once.

## Project layout

```
public/                     Web app (index.html, app.js, styles.css)
server/app.mjs              API logic: auth, items, stock, reports, equipment, users
netlify/functions/api.mjs   Netlify adapter
functions/api/[[path]].js   Cloudflare Pages adapter
netlify/database/migrations Database schema (applied by Netlify on deploy)
netlify.toml                Netlify settings and security headers
```

## Security notes

- Passwords are hashed with PBKDF2-SHA256 (older scrypt hashes are upgraded at sign-in). Five wrong passwords lock the account for 15 minutes, and an admin can unlock it.
- Sign-in sessions last 7 days. Disabling a user or resetting their password signs them out everywhere.
- Netlify **deploy previews** get a copy of the production data. Don't share preview links outside the team.
