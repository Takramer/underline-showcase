# Underline

Live: https://underline.takramer.workers.dev

Pick a ticker and a quarter, and Underline writes an earnings brief from the
company's SEC filings, its earnings release and market data. Each brief shows
up in the app as report cards, and every number in it is checked against the
filing before you see it.

**This is a public copy for reading, not for running.** The production app
lives in a private repo. This copy leaves out the AI prompts, business notes
and git history. Prompt text shows as `[withheld]`, so `npm run check` fails
on the prompt-drift checks here; the build still works.

## How it works

1. **Collect.** `lib/edgar.js`, `lib/filings.js` and `lib/statements.js` pull
   reported figures and filing text from SEC EDGAR.
2. **Draft.** `lib/brief.js` asks the Anthropic API for a structured brief
   that must match a fixed schema (`lib/briefSchema.js`).
3. **Check.** The Integrity Desk (`lib/desk.js`, `lib/claims.js`,
   `lib/verify.js`) works out the key figures in code, has a second model
   try to disprove each claim, and drops or clamps anything the filing does
   not support.
4. **Bill.** `api/billing.js`, `api/stripe-webhook.js` and `lib/plans.js`
   handle plans and quotas. Every limit runs on the server, so having this
   code does not get anyone past the paywall.

## Layout

| Path | What it holds |
|---|---|
| `src/` | React app |
| `api/` | Server routes: reports, billing, Stripe webhook, watchlist cron, market data |
| `lib/` | Shared server logic: SEC data, brief writing, checks, auth, rate limits |
| `worker/` | Cloudflare Workers entry and SEO |
| `migrations/` | Supabase SQL |

Stack: React 18, Vite, Supabase, Stripe, Anthropic API, Cloudflare Workers.

## License

All rights reserved. You may read the code. You may not copy, run or reuse
it. See [LICENSE](LICENSE).
