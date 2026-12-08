# Moving Underline to Cloudflare

Started 10 November 2026. This is the working plan and the runbook. Keep it
true as each phase lands.

## The shape of the move

Three things run Underline today, and they move one at a time so that any step
can be undone by pointing traffic back.

| | Today | Target | Status |
|---|---|---|---|
| **1. Hosting** — the site and the light endpoints | Vercel | Cloudflare Workers (free) | Endpoints live on a test address; site upload is the owner's step |
| **1b. Heavy endpoints** — briefs, S-1 readings, nightly cron | Vercel | stay on Vercel (free) | Handoff built and tested |
| **2. Database** — briefs, watchlists, cache, rate limits, subscriptions | Supabase Postgres | stays on Supabase | Decided 10 Nov: not moving |
| **3. Sign-in** — magic link and Google | Supabase Auth | stays on Supabase | Decided 10 Nov: not moving |

After phase 1 the app runs on Cloudflare and still talks to Supabase over
HTTPS, exactly as it does from Vercel. Nothing about accounts, data or billing
changes. That is deliberate: hosting is the cheap, reversible part, and it is
worth having live and boring before the database moves under it.

## What it costs — measured, 10 November 2026

The endpoints were deployed on the **free** plan to
`underline.takramer.workers.dev` and called for real.

| Endpoint | Result on the free plan |
|---|---|
| Search, the IPO list, market, calendar-style reads | Work every time |
| S-1 reading (parses two 15MB prospectuses) | **Works about 3 times in 4.** 8 of 31 calls were killed with Cloudflare error 1102, "exceeded resource limits" |
| Brief generation | Not tested (needs the API keys). It parses a larger XBRL payload than the S-1 reader, so expect the same or worse |

The free plan allows 10 milliseconds of computing per request, with some
slack. The light endpoints fit. The heavy ones land on the edge of the slack,
which is why they pass sometimes and die sometimes.

⚠️ A killed request is not a caught error. `generate-report` charges a
reader's quota before the paid work and refunds it in a `catch`; a 1102 kill
never reaches the `catch`, so the reader loses a brief and gets nothing. Do
not send brief generation to a free-plan Worker.

Three ways forward, cheapest first:

1. **Free, split.** Cloudflare serves the site and the light endpoints;
   brief generation, S-1 readings and the nightly job stay on Vercel's free
   functions. $0, but Vercel is not gone, and it needs code so the browser's
   real address still reaches Vercel's rate limiter.
2. **Free, all on Cloudflare.** $0 and Vercel gone, with roughly one heavy
   request in four failing. Not recommended.
3. **Workers Paid, $5 a month.** Everything on Cloudflare and reliable. Add
   `"limits": { "cpu_ms": 60000 }` to `wrangler.jsonc`.

The database and sign-in stay on Supabase in all three (decided 10 Nov).

## Phase 1 — hosting

### What is in the repo

- `worker/index.js` — the Worker. Routes `/api/*` to the existing files in
  `api/`, serves `dist/`, applies the security headers, runs the cron.
- `worker/adapter.js` — lets a Vercel-style `(req, res)` endpoint run inside a
  Worker, so **no endpoint was rewritten** and both hosts run the same code.
- `wrangler.jsonc` — Cloudflare's config file (the counterpart of `vercel.json`).
- `worker/selfcheck.js` — part of `npm run check`. Fails if an endpoint exists
  in `api/` but is not routed, or if the app-page list drifts.

`vercel.json` is still the one list of app pages and security headers; the
Worker imports it. Do not copy those lists.

Verified locally under `wrangler dev`: every page path, real 404s, the
security headers, and each endpoint answering through the adapter. **Not
verified:** anything that needs the network or a key (EDGAR, Claude, Supabase,
Stripe), because the build sandbox has no route out from the local Worker.
The first deploy to a `workers.dev` address is where that gets tested.

### Chosen setup: the split (decided 10 Nov 2026)

Option 1. Cloudflare serves the site and the light endpoints. Three heavy ones
are handed to the Vercel deployment named in `HEAVY_ORIGIN` (`wrangler.jsonc`):

| Runs on Cloudflare | Handed to Vercel |
|---|---|
| The site, sign-in callbacks, billing, Stripe webhook, archive, watchlist, calendar, market, random pick, the IPO list and search | Brief generation, one company's S-1 reading, the nightly job |

Tested live on the test address: 12 of 12 S-1 readings succeeded through the
handoff, against 23 of 31 when the Worker ran them itself.

**`PROXY_SECRET` is what makes it safe.** Vercel limits an anonymous reader by
their IP. Behind the Worker it would see Cloudflare's address for everybody, so
the Worker sends the reader's real address in a header and proves who it is
with this shared secret. It must be the same value on both hosts. Without it
the Worker refuses the heavy endpoints (503) instead of forwarding blind.

**The Claude key goes on Vercel, not Cloudflare,** because that is where briefs
are built in this setup:

```bash
vercel env add ANTHROPIC_API_KEY production
```

### Deploys are automatic

`.github/workflows/deploy-cloudflare.yml` builds and ships to Cloudflare on
every merge to `main`, using the `CLOUDFLARE_API_TOKEN` repository secret
(added 10 Nov 2026). It uploads the site's files as well as the Worker, so
step 6 below is only needed for a deploy by hand. Steps 2–5 and 8 are still
yours, once: a deploy ships code, never the Worker's secrets.

### Deploying it (you, once — about 20 minutes)

Run these from the repo folder on your own machine. (The site's files cannot
be uploaded from a Claude cloud session: its network overwrites the temporary
credential that step uses. Everything else has been tested from one.)

1. Sign in.

   ```bash
   npx wrangler login
   ```

2. Copy the settings from Vercel into a local, git-ignored file.

   ```bash
   vercel env pull .env.production
   ```

3. Give the same values to Cloudflare as encrypted secrets.

   ```bash
   npx wrangler secret bulk .env.production
   ```

4. Make the shared secret and set it on both hosts. The first command prints a
   random value; paste that same value when each of the next two asks.

   ```bash
   openssl rand -hex 32
   ```

   ```bash
   npx wrangler secret put PROXY_SECRET
   ```

   ```bash
   vercel env add PROXY_SECRET production
   ```

   Then redeploy Vercel so it picks the value up (any merge to `main` does it,
   or run `vercel --prod`).

5. Tell Cloudflare its own public address (Stripe redirects use it).

   ```bash
   npx wrangler secret put PUBLIC_BASE_URL
   ```

   Enter `https://underline.takramer.workers.dev` until a real domain goes on.

6. Build and ship. The `VITE_*` values in `.env.production` are baked into the
   site at build time, which is why step 2 comes first.

   ```bash
   npm run cf:deploy
   ```

7. Open `https://underline.takramer.workers.dev` and check, in order: the
   home page loads; `/ipo` lists filings; opening one works; a cached brief
   opens. Sign-in **will not work yet** (step 8).

8. Tell the two outside services about the new address. Nothing here affects
   the Vercel site.
   - **Supabase** → Authentication → URL Configuration → add the new address
     to Redirect URLs. Sign-in then works on both.
   - **Stripe** → Developers → Webhooks → add a second endpoint at
     `<new address>/api/stripe-webhook` with the same three events, and put
     its signing secret in with `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.
     Leave the Vercel endpoint in place until cutover.

### Cutover (later, and reversible)

Only after the Cloudflare address has opened briefs, taken a test payment and
handled a sign-in:

1. Point the domain at the Worker (or, with no custom domain, start sharing
   the `workers.dev` address).
2. Set `PUBLIC_BASE_URL` to it and change Supabase's Site URL.
3. **Keep the Vercel project.** In the split it still builds briefs, reads
   S-1s and runs the nightly job. Its `crons` block stays; the Cloudflare cron
   stays off.

### Leaving Vercel entirely (if ever)

Move to Workers Paid ($5/month), add `"limits": { "cpu_ms": 60000 }` and set
the cron list in `wrangler.jsonc`, delete the `vars` block holding
`HEAVY_ORIGIN`, put `ANTHROPIC_API_KEY` and `CRON_SECRET` on Cloudflare, then
remove `crons` from `vercel.json`. No endpoint code changes.

## Database and sign-in

Staying on Supabase (decided 10 Nov 2026). Both hosts reach it over HTTPS with
the same keys. Nothing to migrate.
