# Launch compliance notes

Written 2026-11-17 against the Launch Readiness checklist
(ducktate.com/learn/launch-readiness). Not legal advice. Keep each section
true when the code changes, like `LegalView.jsx`.

## Who Underline is for

- General audience, **18 or over**. The terms and privacy notice both say so.
- Not marketed to anyone under 13 (COPPA). If anyone says a user is under 18:
  delete the account through the account delete path and log the date here.
- **No health data.**
- **No user posts or uploads** that other people see. Briefs are written by
  the pipeline, not by users. No DMCA agent is needed until that changes.
- **No text messages, no marketing email.** The only email is the sign-in
  link Supabase sends.
- **AI:** Anthropic writes the briefs. The privacy notice names it, the Method
  page explains what the model writes and what is measured, and every brief
  is checked against its sources (`lib/verify.js`). Not a chatbot, not a
  companion: one written report per request, no conversation. Any claim on
  the site about accuracy must stay backed by `lib/verify.js` and its
  self-check (FTC: no AI claim you cannot prove).

## Renewal notices

The yearly plan's first term is a year, so California wants a reminder 15 to
45 days before it renews, and every subscriber a yearly reminder of price,
interval and how to cancel. Stripe can send both: turn on emails about
upcoming renewals in the Stripe dashboard (Thomas, since Stripe is live).

## Breach plan

**Who decides:** Thomas Kramer, the operator. There is no one else.

**Lawyer to call:** _not chosen yet. Fill in a name and number before
launch._

What Underline holds that matters in a breach: account emails, each
account's briefs and watchlist, Stripe customer references, and rate-limit
counters keyed on IP.

1. **Contain, same hour.** Rotate whatever leaked: the Supabase service-role
   key, the Stripe secret key and webhook secret, `ANTHROPIC_API_KEY` and its
   per-family keys, `PROXY_SECRET`, `CRON_SECRET`. Keys sit on both Vercel and
   Cloudflare. Revoke all Supabase sessions.
2. **Find out what and who.** Which tables, which users, which dates. Save
   the logs before they roll off.
3. **Tell users.** Email each affected address. Say what leaked, when, what
   you did, and what they should do. The privacy notice already promises
   this "without undue delay".
4. **Tell regulators.** Check each against the 50-state survey linked from
   the checklist; these are the ones known today:
   - North Carolina (N.C.G.S. 75-65): notify affected people without
     unreasonable delay, and the NC Attorney General's Consumer Protection
     Division. Over 1,000 people at once: also the consumer reporting
     agencies.
   - California (SB 446, in force 2026): notify affected residents within
     30 days of discovery.
   - EU users (GDPR Art. 33): the regulator within 72 hours.
5. **Write it down here:** date found, what leaked, who was told and when.

## Accessibility statement (draft, publish once a contact address exists)

> Underline aims to meet WCAG 2.2 level AA. Pages work from the keyboard,
> focus stays visible, and both themes are built to AA contrast. Known gaps:
> the revenue flow diagram is a drawing, and its figures are repeated in the
> Key financials table for screen readers. The operator is legally blind and
> builds and checks the site at high zoom. To report a problem: _contact
> address pending_.

Check the "known gaps" line against the site before publishing it.

## Still needs Thomas

- Contact email. `contact@underline.report` is on a domain nobody has
  registered, so mail to it, arbitration opt-outs included, goes nowhere.
  Swap `CONTACT` in `src/components/LegalView.jsx` once a Gmail address
  exists.
- A mailing address (virtual mailbox) for Stripe's site requirements.
- Stripe: renewal emails (above) and a support phone (Google Voice).
- The LLC, then two hours with a securities lawyer (see LEGAL_POSTURE.md).
