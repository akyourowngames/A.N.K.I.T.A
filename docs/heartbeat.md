# Pseudonymous install usage heartbeat

The dashboard answers **how many desktop installs report each day**. It does
not identify people or count every person who uses Ankita.

The heartbeat gives the owner install-level usage counts. It is enabled for
every desktop install in this build, with the collected fields disclosed in
Settings → Privacy.

## What it is

- **Required in this build.** The desktop app sends one report per install per
  UTC day automatically. Settings → Privacy explains what is sent; there is no
  switch to turn reporting off in this build.
- **One ping per install per day, maximum.** The app remembers the last day
  it pinged; a second launch the same day sends nothing.
- **Pseudonymous payload, exactly four fields:**

  | Field | Example | Why |
  |---|---|---|
  | `install_id_hash` | `9f2c…` (64 hex chars) | SHA-256 of a random UUID made once on the device. The raw ID never leaves the device. Its stable hash recognizes the same install across days; it does not identify the person using it. |
  | `app_version` | `2.7.6` | Which release people actually run. |
  | `platform` | `win32` | Windows / macOS / Linux split. |
  | `day` | `2026-11-27` | UTC calendar day. Daily actives = distinct hashes per day. |

  No name, email, account, prompts, file paths, or conversation content. The
  table does not store IP addresses; the receiving service may process
  connection details such as IP addresses in its request logs.
- **Fails silent.** Offline, endpoint down, or a read-only profile all mean
  "no ping today" — the app works exactly as before. The ping has a 5-second
  timeout and never blocks launch or retries aggressively.

## How it works

- Client: `desktop/electron/heartbeat.mjs`. `sendHeartbeat()` does the whole
  job; `maybeSendHeartbeat()` is the fire-and-forget wrapper called from
  `desktop/electron/main.mjs` ~6 seconds after launch, next to the update
  check. State lives in `heartbeat.json` in the app's user-data folder
  (`{ installId, lastPingDay }`, mode `0600`, same as the settings file).
- Disclosure: Settings → Privacy in
  `desktop/renderer/src/components/SettingsDialog.tsx` states that reporting
  is required in this build and lists the collected fields.
- Endpoint: a Supabase table. By default the app writes to it with a plain
  PostgREST insert. A proxy can sit in front instead; see "Proxy (IP privacy)".
  `supabase/heartbeat.sql` creates the table and a private aggregate function
  for the owner dashboard.
- Owner dashboard: `admin/` is a one-page Vercel site. Its server function
  checks a private dashboard key, then calls the aggregate function with a
  server-only Supabase service key. Neither the service key nor raw install
  hashes are sent to the browser. The page shows total, daily, weekly,
  monthly, new, and returning reported installs, platform and version counts,
  a 30-day chart, and the 12 most recently active pseudonymous install aliases.
- **This is not a count of people.** It measures desktop installs that have
  reported. A person may use multiple installs, reinstall the app, or use the
  terminal without appearing as a separate identifiable person. The short
  aliases let the owner recognize an install, not identify its user.
- Abuse surface, stated plainly: the anon key is public by design (it ships
  inside the app) and row-level security allows inserts from anyone, so a
  motivated attacker *could* inflate the count by inventing install IDs.
  The primary key `(install_id_hash, day)` caps each fake ID at one row a
  day, and the hash means fake rows are indistinguishable from real ones.
  Treat the number as directional — real enough to see growth and which
  versions people run, not auditable like a payment log. `admin/api/heartbeats.mjs`
  is that server-side check: strict four-field validation in front of the table.

## Proxy (IP privacy)

Supabase/PostgREST sees the address that connects to it. A proxy makes that
the proxy's address instead of each user's:

1. Deploy `admin/api/heartbeats.mjs` (it already lives beside the dashboard
   function; the deploy only needs `SUPABASE_URL` and `SUPABASE_SECRET_KEY`).
2. Point the desktop at it with the environment variable
   `ANKITA_HEARTBEAT_URL=https://<your-proxy>/api/heartbeats` for the app
   process. Only `https://` is accepted, plus `http://` on loopback for local
   development; any other value means no ping rather than a leaked direct one.
3. With a proxy configured the client sends **no Supabase endpoint or key at
   all** — only the four anonymised fields. The proxy adds the service key
   server-side, rejects unknown fields, methods and oversized bodies, returns
   no CORS headers, logs neither bodies nor addresses, and treats a duplicate
   as accepted.

Limits, stated plainly: the proxy removes the IP linkage from the database
side, but the hosting provider (for example Vercel) still terminates the
connection and may keep its own request logs. Drop or rotate those logs if
that linkage matters; the repository cannot enforce it.

## Setup

The app is wired to the existing A.N.K.I.T.A. Supabase project. The desktop
app reports automatically in this build. No new paid service is needed.

**Current setup:** the heartbeat table, insert-only anon policy, and owner
aggregate are applied in `A.N.K.I.T.A` under `akyourowngames`. A live test
insert succeeded and its temporary row was removed. The owner page is
deployed at [ankita-owner-dashboard.vercel.app](https://ankita-owner-dashboard.vercel.app)
with its Supabase secret and owner key stored as encrypted Vercel production
settings. Its protected API returned the live zero-user metrics. This wiring
ships in release 2.7.6. Updated desktop installs report once daily; older
installs begin reporting only after they update. A zero count means no install
has reported yet, not that nobody uses the app.

1. **Create the database objects.** Run the whole contents of
   `supabase/heartbeat.sql` in the A.N.K.I.T.A. project’s SQL Editor. It
   enables row-level security, permits public-key inserts only, and adds an
   aggregate function callable only by the Supabase service role.
2. **Set up the owner page.** Deploy `admin/` as its own Vercel project.
   Add `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and a long random
   `ADMIN_ACCESS_TOKEN` as server-side environment variables. A Supabase
   secret key maps to the service role; never send it to a browser or desktop
   app. Open the deployed page and enter the dashboard token when prompted.
3. The desktop app’s publishable Supabase key is safe to ship because users
   can only insert a daily row using the public key. Existing installs receive this
   wiring in 2.7.6.

## How the owner checks the numbers

The Vercel owner page shows the headline totals and recent pseudonymous installs.
For a direct database check, open the project’s SQL Editor and use:

Supabase dashboard → project `A.N.K.I.T.A` → **SQL Editor** → **New
query** → paste → **Run**:

```sql
-- Daily active users, last 30 days
select day, count(*) as daily_users
  from public.heartbeats
  where day >= current_date - interval '30 days'
  group by day order by day desc;
```

```sql
-- Version breakdown, last 7 days
select app_version, count(*) as users
  from public.heartbeats
  where day >= current_date - interval '7 days'
  group by app_version order by users desc;
```

These numbers are **internal only** — never published, never cited outward,
same rule as download counts. The count is directional because public client
inserts can be faked; it is not an audited list of people.

## What this does not measure

- No opt-out toggle in this build. The required-reporting notice is visible in
  Settings → Privacy.
- No tracking of the terminal (`chat.mjs`) runs. The desktop app is the
  distributed artifact; terminal runs are the same installs in practice.
- Older installs do not report until they update to 2.7.6 or later.
