import { error, json, readJson } from '../lib/http.js';
import { uuid, randomToken, sha256Hex } from '../lib/id.js';
import { sqlNow } from '../lib/time.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { sendMagicLink } from '../lib/email.js';
import { MAGIC_LINK_TTL_MIN, appOrigin } from '../lib/constants.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Turnstile proves a human is submitting, not that they control this inbox —
// nothing else stopped repeatedly re-targeting the same address with sign-in
// emails. Same rolling-24h count pattern as REQUEST_DAILY_CAP/REPORT_DAILY_CAP
// (worker/api/lib/board.js) and CLAIM_DAILY_CAP/EMAIL_CHANGE_DAILY_CAP.
const REQUEST_LINK_DAILY_CAP = 5;

export async function onRequestPost(context) {
  const { request, env } = context;

  const body = await readJson(request);
  if (!body || typeof body.email !== 'string') return error(400, 'Email required');

  const email = body.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return error(400, 'Enter a valid email address');

  const ts = await verifyTurnstile(env, body.turnstileToken, request.headers.get('CF-Connecting-IP'));
  if (!ts.ok) return error(400, 'Bot check failed. Reload the page and try again.');

  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM magic_links
      WHERE email = ? AND created_at > datetime('now', '-1 day')`
  )
    .bind(email)
    .first();
  if ((recent.n || 0) >= REQUEST_LINK_DAILY_CAP) {
    return error(429, "You've requested a lot of sign-in links for this address today. Try again tomorrow.");
  }

  // If the caller still has a live anonymous session (cookie never expired or
  // cleared), thread it through as claim_user_id so callback.js merges this
  // sign-in into that account instead of leaving it behind as an orphan with
  // whatever handle/projects it already has — same as the explicit "save your
  // project" flow (claim.js), just reachable from the plain sign-in form too.
  const anon = context.data.user && !context.data.user.email ? context.data.user.id : null;

  const token = randomToken(32);
  await env.DB.prepare(
    'INSERT INTO magic_links (id, email, token_hash, expires_at, claim_user_id) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(uuid(), email, await sha256Hex(token), sqlNow(MAGIC_LINK_TTL_MIN * 60 * 1000), anon)
    .run();

  // Built from the configured origin, not request Host, so a spoofed/alternate
  // host can't redirect the emailed sign-in link to an attacker.
  const link = `${appOrigin(env)}/api/auth/callback?token=${token}`;
  const sent = await sendMagicLink(env, email, link);
  if (!sent.ok) return error(502, 'Could not send the email just now. Try again in a moment.');

  return json({ ok: true });
}
