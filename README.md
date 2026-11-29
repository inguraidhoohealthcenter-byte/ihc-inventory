# IHC Inventory — Inguraidhoo Health Center

Web app for the health center's stock (medicines, consumables, lab and office supplies, equipment register) and the weekly **duty rosters**.

- **Live site:** https://ihc-inventory.pages.dev (Cloudflare Pages, free plan)
- **Database:** the health center's Supabase project (Postgres), reached through Cloudflare **Hyperdrive**
- **Code:** this GitHub repository. Every change pushed to `main` is deployed by Cloudflare automatically.

## Features

- **Staff logins with roles**
  | Role | Can do |
  |---|---|
  | Administrator | Everything: users, settings, departments, categories, delete items, edit rosters |
  | Store keeper / Pharmacist | Add/edit items, receive stock, stock counts, disposal, suppliers, equipment |
  | Staff (nurse / doctor) | View stock, issue to departments, record returns, log equipment faults/services |
  | Viewer | Read-only: stock, transactions, reports, rosters |

  Any account can also be given **“Can edit duty rosters”** (Settings & users → edit the account).
- **Stock items** with batches and expiry dates; issuing picks the earliest-expiring batch and refuses expired stock.
- **Receive / issue / count / dispose / return**, with a full transaction ledger.
- **Alerts** for out of stock, reorder level, expired and expiring soon.
- **Equipment register** with service due dates and history.
- **Reports** exported as styled Excel files or printed / saved as PDF.
- **Duty rosters** — three weekly rosters (Sunday to Saturday):
  - *Health Care Attendants & Drivers* (Duty Roster B, with Break Release and On-call rows)
  - *Nurses*
  - *Doctors*

  Type shift codes straight into the grid (M, E, N, F, OFF, AL, ONCALL, M*, OFF©…). OFF is shaded orange, leave yellow, and a full week of AL prints as **ANNUAL LEAVE**. “Copy last week” starts a new week, “⋯” fills a whole row. Each roster has its own staff list, title, extra rows, shift key boxes and signature blocks (Roster settings). Print gives an A4 landscape sheet in the same layout as the paper roster; Export Excel gives a spreadsheet.
- Works on phones and tablets.

## Setting up from scratch

1. **Supabase**: create a project, then **SQL Editor → New query** and run `supabase/schema.sql`, then `supabase/roster.sql`.
2. **Cloudflare**: **Storage & databases → Hyperdrive → Connect database**. Paste the Supabase *Session pooler* connection string (port 5432) with the database password, and turn **caching off**. Put the new Hyperdrive ID in `wrangler.toml`.
3. **Cloudflare Pages**: **Workers & Pages → Create → Pages → Connect to Git**, pick this repository. Build command `npm install`, output directory `public`. `wrangler.toml` turns on `nodejs_compat` and the `HYPERDRIVE` binding.
4. Open the site. The first visit shows **first-time setup**: create the administrator account straight away.

## Day-to-day use

1. **Add items** (*Stock items → Add item*). Enter stock already on the shelf as *Opening stock*.
2. **Receive stock** when a delivery arrives; **issue stock** to departments.
3. **Monthly**: physical count, dispose of expired batches, print the consumption and stock reports.
4. **Rosters**: open *Duty roster*, pick the week, **Edit roster**, type the shifts, then **Print** for signatures.

## Making changes later

- Database changes: add a new `.sql` file in `supabase/` and run it once in the Supabase SQL Editor *before* pushing code that needs it. Write it so it is safe to run twice (`if not exists`).
- Local run: `npm install`, then serve `public/` with `wrangler pages dev public` and a `IHC_DB_URL` binding to a local Postgres.

## Project layout

```
public/                     Web app (index.html, app.js, styles.css, xlsx.js)
server/app.mjs              API logic: auth, items, stock, reports, equipment, users, rosters
functions/api/[[path]].js   Cloudflare Pages adapter (uses Hyperdrive)
supabase/schema.sql         Main database tables
supabase/roster.sql         Duty roster tables (+ starting staff lists)
wrangler.toml               Cloudflare settings (nodejs_compat, Hyperdrive binding)
public/_headers             Security headers
netlify/…                   Old Netlify adapter (no longer used)
```

## Security notes

- Passwords are hashed with PBKDF2-SHA256 (older scrypt hashes are upgraded at sign-in). Five wrong passwords lock the account for 15 minutes, and an admin can unlock it.
- Sign-in sessions last 7 days. Disabling a user or resetting their password signs them out everywhere.
- Netlify **deploy previews** get a copy of the production data. Don't share preview links outside the team.
