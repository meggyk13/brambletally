# Brambletally

A project tracker for makers: projects with steps and sub-steps, supplies, deadlines, a journal, Shuffle (the GTD-style inbox), a weekly review, and shared projects. Magic-link sign-in, no passwords. Live at **brambletally.com**. Tagline: "a keeping-book for makers".

It began as **noodlr** (a single-file prototype, now archived in `noodlr-src`), was built inside Rayhana's Repositorium, and moved to its own repo and domain on 2026-09-07. The Repositorium's `_redirects` still send `/tools/brambletally` here.

Small user base. Don't describe it as bigger than it is.

## Read these first

- `README.md`: stack, first-time setup, local dev.
- `worker/README.md`: how the API is routed, bindings, secrets, route list.
- `docs/plan.md`: the build plan and every feature spec, dated. New features get a "Planned: ... (spec'd <date>)" section here before they're built.
- `docs/design.md`: brand, themes, type, icons, copy rules. Pass 3 is the current design plan.
- `docs/open-questions.md`: decisions settled on 2026-09-12. Don't re-decide them.
- `STATUS.md`: where things stand right now. Read it at the start of a session; keep it current (see the end of this file).
- `docs/social-plan.md`: profiles, following, help-wanted board, notifications, moderation, Supporter tier. Phases 1 to 3 are built and merged (the README's "Not built yet" is out of date).

## How it's built

- **Frontend:** Astro, static output. The app is one client-rendered page (`src/pages/app.astro`, served at `/app`) driven by `public/app.js` and `public/app.css` (both large; edit surgically). `src/pages/index.astro` is the landing page, `src/pages/legal/` the terms and cookies pages.
- **Backend:** one Cloudflare Worker with static assets. The edge serves `dist/` first; `worker/index.js` only handles `/api/*`. One module per endpoint in `worker/api/`, mapped in `worker/routes.js`.
- **Database:** D1 `brambletally`, binding `DB`. `schema.sql` is the full schema for a fresh install and already includes every migration. `migrations/` holds changes for the live database. Run one or the other, never both. A new migration also gets folded into `schema.sql`.
- **Email and bot check:** Resend for magic links and invites, Turnstile on sign-in. With no secrets set, links are logged to the console and the bot check is skipped.
- **Crons:** `0 15 * * 1` (weekly digest, Sunday morning Pacific; Cloudflare counts Sunday as 1) and `0 12 * * *` (due-date reminders). They must match `DIGEST_CRON` and `REMINDERS_CRON` in `worker/api/lib/constants.js` byte for byte, or the job silently stops.
- **Domain-bearing config:** `CANONICAL_ORIGIN` and `FROM_EMAIL` in `worker/api/lib/constants.js`, and the Turnstile site key in `public/app.js`. Emailed links are always built from `CANONICAL_ORIGIN`, never the request's Host header.
- `TOS_VERSION` in `constants.js`: bump it when the Terms or Acceptable Use change materially; everyone re-accepts on next load.
- Roles: `viewer < editor < owner`. No role on a project returns 404, not 403, so existence doesn't leak.

## Run and deploy

- Astro only (API calls 404): `npm run dev`.
- Full stack: copy `worker/.dev.vars.example` to `.dev.vars`, load the schema locally with `npx wrangler d1 execute brambletally --local --file=./schema.sql`, then `npm run build` and `npx wrangler dev`. `migrations/seed_dev_next.sql` seeds the Next view.
- Deploy: `npm run deploy` (builds, then `wrangler deploy`). The repo is also set up for Cloudflare Workers Builds, whose `wrangler deploy` runs the build itself (see the `build` block in `wrangler.jsonc`).
- Apply a new migration to the live database one file at a time, before deploying code that needs it: `npx wrangler d1 execute brambletally --remote --file=./migrations/<file>.sql`. Don't use `d1 migrations apply`: it would also run `seed_dev_next.sql`, which is local test data.

## Design and copy

- Look: cottagecore and folk-medieval (woodcut, botanical marginalia, ink on parchment). Muted and earthy, calm motion, never a bright SaaS dashboard. The UI vocabulary stays plain; the old-world feel is the skin, not the words.
- Themes: Bramble, Hearth and Fen are free; Damson, Vellum and Raven are Supporter. Every theme value is contrast-checked against WCAG AA. A new color or component must pass in all six themes, light and dark.
- Supporter principle: function is free and unlimited; capacity and extra character are what Supporter buys.
- Copy: short declarative sentences. No "not only X but also Y", no "In conclusion", no templated openings. No em dashes in new copy.
- Astro scoping: DOM that JS builds needs `:global()` wrappers in component styles.
- Touch targets are at least 44px.

## Working with Meg

- Meg often works from an iPhone through the GitHub app and github.dev; the laptop is for heavier work.
- Settle requirements in discussion before building, then make targeted edits rather than rewrites.
- Plain, direct language. Say how sure you are; no filler openings.
- Commit after each finished batch, with plain messages.

## STATUS.md: keep it current

`STATUS.md` is the one-page "where things stand" for this project.
- Update it in the same commit as the work, every time you commit something that will be pushed. Never push work with a stale STATUS.md.
- Move finished items to "Recently done" with the date (newest first), and update "In progress", "Next up", "Waiting on Meg" and "Last updated".
- Keep it to about a screen. Trim "Recently done" to roughly the last month or ten entries. Detailed specs and decisions go in `docs/`, not STATUS.md.
