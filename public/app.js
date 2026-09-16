/* Brambletally — client app.
 * Auth gate + the project / inbox / weekly-review screens. Rebuilt against the
 * API (not a line-for-line port of noodlr); noodlr's stylesheet supplies the
 * look. Focus-session timer and cross-project search come later. */

'use strict';

const TURNSTILE_SITE_KEY = '0x4AAAAAAEr4nA7ZBjWvB0Ai';
const APP_PATH = '/app';

const STATUSES = ['Active', 'Waiting For', 'Someday', 'Paused', 'Done'];
const STATUS_ICON = {
  Active: 'candle',
  'Waiting For': 'hourglass',
  Someday: 'leaf',
  Paused: 'pause',
  Done: 'check',
};
const UNCATEGORIZED = 'Uncategorized';

// Renders a status pill: a neutral (--text-sub) label with a coloured dot at
// its head, rather than the hue as the label's own colour — the old
// construction (hue-as-text on a 16%-tint-of-itself) structurally caps
// contrast below AA no matter which hue is chosen. The hue comes from
// data-status via the --tab-color plumbing in app.css (docs/design.md 3a-1).
function statusPill(status) {
  return `<span class="status-pill" data-status="${esc(status)}"><span class="status-dot"></span>${esc(status)}</span>`;
}

// ── The tally — replaces the progress bar everywhere (docs/design.md 3b-5a).
// A notched-stick tally mark: groups of 5, four uprights then a closing
// diagonal, hand-cut jitter, capped at 20 marks (4 groups) past which the
// numeral carries the true count. Every render draws the resting state;
// callers that want the group-closing "flourish" on a freshly-completed 5th
// mark pass `flourishFrom` (see the project-detail header tally).
const TALLY_JITTER = [0.5, -0.4, 0.6, -0.3, 0.2];
function tallySvg(done, total, heightPx, flourishFrom = done) {
  if (!total) return '';
  const capped = Math.min(total, 20);
  const drawnDone = Math.min(done, capped);
  const numFullGroups = Math.floor(capped / 5);
  const remainder = capped % 5;
  const totalGroups = numFullGroups + (remainder > 0 ? 1 : 0);
  const width = totalGroups * 40 - 14;

  let markIdx = 0;
  let uprightIdx = 0;
  const parts = [];
  for (let g = 0; g < totalGroups; g++) {
    const baseX = g * 40;
    const isFullGroup = g < numFullGroups;
    const marksInGroup = isFullGroup ? 4 : remainder;
    for (let i = 0; i < marksInGroup; i++) {
      const inked = markIdx < drawnDone;
      const jitter = TALLY_JITTER[uprightIdx % TALLY_JITTER.length];
      const x = (baseX + i * 7 + jitter).toFixed(2);
      parts.push(`<path d="M${x} 4L${x} 20" class="${inked ? 'is-inked' : 'is-ghost'}"/>`);
      markIdx++;
      uprightIdx++;
    }
    if (isFullGroup) {
      const inked = markIdx < drawnDone;
      const justInked = inked && markIdx >= flourishFrom;
      parts.push(
        `<path d="M${(baseX - 2).toFixed(2)} 20.5L${(baseX + 23).toFixed(2)} 3.5" class="${
          inked ? 'is-inked' : 'is-ghost'
        }${justInked ? ' is-flourish' : ''}"/>`
      );
      markIdx++;
    }
  }
  return `<svg class="bt-tally" data-done="${done}" width="${width}" height="${heightPx}" viewBox="0 0 ${width} 24" fill="none" stroke-linecap="round" stroke-width="2.2" aria-hidden="true">${parts.join(
    ''
  )}</svg>`;
}
// The "N/M" (+ optional suffix) label that runs alongside the tally. The
// numerator is always --accent-2 (the ink colour); the rest joins it once
// every drawn mark is inked (capped at 20, same rule as the drawing) rather
// than staying muted forever on a >20-step project.
function tallyLabel(done, total, suffix) {
  const capped = Math.min(total, 20);
  const drawnDone = Math.min(done, capped);
  const allInked = total > 0 && drawnDone >= capped;
  return `<span class="bt-tally-label${allInked ? ' is-complete' : ''}">${done}<span class="bt-tally-of">/${total}${
    suffix ? ' ' + esc(suffix) : ''
  }</span></span>`;
}

// First-project setup tally (docs/plan.md part F) — five items, 20% each,
// only while the account is anonymous (email IS NULL). Title is auto-checked
// so it never starts at 0%. Zero backend change: everything it tracks is
// already on the project bundle. Recomputed fresh wherever it's read (the
// topbar badge, the popover, the "first step" toast check) rather than cached
// in a closure, since step/category/description/deadline edits refresh the
// project bundle through more than one code path.
function computeSetupItems(b, canEdit) {
  if (!canEdit || state.me.user.email) return null;
  const p = b.project;
  const leaves = b.steps.filter((s) => !b.steps.some((o) => o.parent_step_id === s.id));
  return [
    { key: 'title', label: 'Title', done: true },
    { key: 'step', label: 'Add a step', done: leaves.length > 0 },
    { key: 'category', label: 'Choose a category', done: !!p.category },
    { key: 'description', label: 'Add a description', done: !!p.description },
    { key: 'deadline', label: 'Set a deadline', done: !!p.deadline },
  ];
}

// Stepped "time needed" slider. Index 0 = no estimate; 1..7 map to these
// minute values. Must match STEP_ESTIMATES in worker/api/lib/validate.js.
const STEP_ESTIMATES = [5, 15, 30, 60, 120, 240, 480];
const STEP_ESTIMATE_LABELS = [
  'No estimate', '5 min', '15 min', '30 min', '1 hour', '2 hours', '4 hours', 'A day or more',
];

function fmtDuration(mins) {
  if (!mins || mins <= 0) return '';
  if (mins === 480) return 'day+';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// Sub-step title with its parent prepended: "sew a caftan › cut out pieces".
// Returns the escaped title alone when there's no parent. `parentTitle` may be
// a string or undefined.
function crumb(title, parentTitle) {
  return parentTitle
    ? `<span class="bt-crumb">${esc(parentTitle)} ›</span> ${esc(title)}`
    : esc(title);
}

// Split a project's flat step list into top-level steps and their sub-steps.
// A step with sub-steps is a "container": its checkbox is derived server-side.
function stepTree(steps) {
  const byParent = new Map();
  const top = [];
  for (const s of steps) {
    if (s.parent_step_id) {
      if (!byParent.has(s.parent_step_id)) byParent.set(s.parent_step_id, []);
      byParent.get(s.parent_step_id).push(s);
    } else {
      top.push(s);
    }
  }
  const cmp = (a, b) =>
    (a.sort_order - b.sort_order) || (String(a.created_at) < String(b.created_at) ? -1 : 1);
  top.sort(cmp);
  for (const arr of byParent.values()) arr.sort(cmp);
  return { top, kidsOf: (id) => byParent.get(id) || [] };
}

// Drop container rows from a flat "open steps" list (used by the cross-project
// views, which only get incomplete rows). A row is a container if some other
// row in the same list names it as parent.
function withoutContainers(steps) {
  const parentIds = new Set(steps.filter((s) => s.parent_step_id).map((s) => s.parent_step_id));
  return steps.filter((s) => !parentIds.has(s.id));
}

// ── API ────────────────────────────────────────────────────────────────────
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* no body */
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data && data.code;
    throw err;
  }
  return data;
}

const API = {
  me: () => api('/api/auth/me'),
  logout: () => api('/api/auth/logout', { method: 'POST' }),
  requestLink: (email, turnstileToken) =>
    api('/api/auth/request-link', { method: 'POST', body: { email, turnstileToken } }),
  startAnonymous: (turnstileToken) =>
    api('/api/auth/anonymous', { method: 'POST', body: { turnstileToken, agreedTos: true } }),
  claim: (email) => api('/api/auth/claim', { method: 'POST', body: { email } }),

  listProjects: (opts = {}) => api('/api/projects' + (opts.archived ? '?archived=1' : '')),
  createProject: (b) => api('/api/projects', { method: 'POST', body: b }),
  getProject: (id) => api('/api/projects/' + id),
  updateProject: (id, b) => api('/api/projects/' + id, { method: 'PATCH', body: b }),
  deleteProject: (id) => api('/api/projects/' + id, { method: 'DELETE' }),
  duplicateProject: (id) => api('/api/projects/' + id + '/duplicate', { method: 'POST' }),
  getTasks: () => api('/api/tasks?scope=mine'),

  addStep: (pid, b) => api(`/api/projects/${pid}/steps`, { method: 'POST', body: b }),
  updateStep: (pid, sid, b) =>
    api(`/api/projects/${pid}/steps/${sid}`, { method: 'PATCH', body: b }),
  deleteStep: (pid, sid) => api(`/api/projects/${pid}/steps/${sid}`, { method: 'DELETE' }),
  bashStep: (pid, sid, titles) =>
    api(`/api/projects/${pid}/steps/${sid}/bash`, { method: 'POST', body: { titles } }),

  addSupply: (pid, b) => api(`/api/projects/${pid}/supplies`, { method: 'POST', body: b }),
  updateSupply: (pid, sid, b) =>
    api(`/api/projects/${pid}/supplies/${sid}`, { method: 'PATCH', body: b }),
  deleteSupply: (pid, sid) =>
    api(`/api/projects/${pid}/supplies/${sid}`, { method: 'DELETE' }),

  addLink: (pid, b) => api(`/api/projects/${pid}/links`, { method: 'POST', body: b }),
  updateLink: (pid, lid, b) =>
    api(`/api/projects/${pid}/links/${lid}`, { method: 'PATCH', body: b }),
  deleteLink: (pid, lid) => api(`/api/projects/${pid}/links/${lid}`, { method: 'DELETE' }),

  addJournal: (pid, text) =>
    api(`/api/projects/${pid}/journal`, { method: 'POST', body: { text } }),

  projectSessions: (pid) => api(`/api/projects/${pid}/sessions`),
  addSession: (pid, b) => api(`/api/projects/${pid}/sessions`, { method: 'POST', body: b }),
  updateSession: (pid, sid, b) =>
    api(`/api/projects/${pid}/sessions/${sid}`, { method: 'PATCH', body: b }),
  deleteSession: (pid, sid) =>
    api(`/api/projects/${pid}/sessions/${sid}`, { method: 'DELETE' }),
  mySessions: () => api('/api/sessions'),
  getSession: (sid) => api('/api/sessions/' + encodeURIComponent(sid)),
  getCalendarToken: () => api('/api/settings/calendar-token'),
  regenCalendarToken: () => api('/api/settings/calendar-token', { method: 'POST' }),

  collaborators: (pid) => api(`/api/projects/${pid}/collaborators`),
  addCollaborator: (pid, body) =>
    api(`/api/projects/${pid}/collaborators`, { method: 'POST', body }),
  setCollaboratorRole: (pid, userId, role) =>
    api(`/api/projects/${pid}/collaborators`, { method: 'PATCH', body: { userId, role } }),
  removeCollaborator: (pid, userId) =>
    api(`/api/projects/${pid}/collaborators`, { method: 'DELETE', body: { userId } }),
  transferProject: (pid, toUserId) =>
    api(`/api/projects/${pid}/transfer`, { method: 'POST', body: { toUserId } }),
  searchUsers: (q) => api('/api/users/search?q=' + encodeURIComponent(q)),

  setHandle: (handle) => api('/api/profile/handle', { method: 'PUT', body: { handle } }),
  updateProfile: (body) => api('/api/profile', { method: 'PATCH', body }),
  getProfile: (handle) => api('/api/profile/' + encodeURIComponent(handle)),
  putLinks: (links) => api('/api/profile/links', { method: 'PUT', body: { links } }),
  suggestInterests: (q) => api('/api/interests?q=' + encodeURIComponent(q)),
  putInterests: (labels) => api('/api/interests', { method: 'PUT', body: { labels } }),
  discover: (slug, cursor) =>
    api('/api/interests/' + encodeURIComponent(slug) + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')),
  notifications: (cursor) =>
    api('/api/notifications' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')),
  markNotificationsRead: (ids) =>
    api('/api/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),

  board: (cursor) => api('/api/board' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')),
  feed: (filter, cursor) =>
    api(
      '/api/feed?filter=' +
        (filter === 'following' ? 'following' : 'all') +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    ),
  listing: (id) => api('/api/board/' + encodeURIComponent(id)),
  createListing: (body) => api('/api/board', { method: 'POST', body }),
  updateListing: (id, body) =>
    api('/api/board/' + encodeURIComponent(id), { method: 'PATCH', body }),
  deleteListing: (id) => api('/api/board/' + encodeURIComponent(id), { method: 'DELETE' }),
  addListingComment: (id, body, parentCommentId) =>
    api(`/api/board/${encodeURIComponent(id)}/comments`, {
      method: 'POST',
      body: { body, parentCommentId },
    }),
  editListingComment: (id, cid, body) =>
    api(`/api/board/${encodeURIComponent(id)}/comments/${cid}`, { method: 'PATCH', body: { body } }),
  deleteListingComment: (id, cid) =>
    api(`/api/board/${encodeURIComponent(id)}/comments/${cid}`, { method: 'DELETE' }),
  requestContribute: (id, message, turnstileToken) =>
    api(`/api/board/${encodeURIComponent(id)}/requests`, {
      method: 'POST',
      body: { message, turnstileToken },
    }),
  decideRequest: (id, rid, status) =>
    api(`/api/board/${encodeURIComponent(id)}/requests/${rid}`, { method: 'PATCH', body: { status } }),
  withdrawRequest: (id, rid) =>
    api(`/api/board/${encodeURIComponent(id)}/requests/${rid}`, { method: 'DELETE' }),

  listFollowing: () => api('/api/follows'),
  follow: (handle) => api('/api/follows', { method: 'POST', body: { handle } }),
  unfollow: (handle) => api('/api/follows/' + encodeURIComponent(handle), { method: 'DELETE' }),
  followsList: (handle, rel, cursor) =>
    api(
      `/api/profile/${encodeURIComponent(handle)}/${rel}` +
        (cursor ? '?cursor=' + encodeURIComponent(cursor) : '')
    ),
  listBlocks: () => api('/api/blocks'),
  block: (handle) => api('/api/blocks', { method: 'POST', body: { handle } }),
  unblock: (handle) => api('/api/blocks/' + encodeURIComponent(handle), { method: 'DELETE' }),
  adminInterests: (cursor, q, unusedOnly) =>
    api(
      '/api/admin/interests?' +
        [
          cursor ? 'cursor=' + encodeURIComponent(cursor) : '',
          q ? 'q=' + encodeURIComponent(q) : '',
          unusedOnly ? 'unused=1' : '',
        ]
          .filter(Boolean)
          .join('&')
    ),
  adminRenameInterest: (slug, body) =>
    api('/api/admin/interests/' + encodeURIComponent(slug), { method: 'PATCH', body }),
  adminDeleteInterest: (slug) =>
    api('/api/admin/interests/' + encodeURIComponent(slug), { method: 'DELETE' }),
  adminMergeInterests: (fromSlug, toSlug) =>
    api('/api/admin/interests/merge', { method: 'POST', body: { fromSlug, toSlug } }),
  report: (body) => api('/api/reports', { method: 'POST', body }),
  adminReports: (status, cursor) =>
    api(
      '/api/admin/reports?status=' +
        encodeURIComponent(status || 'open') +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    ),
  resolveReport: (id, body) =>
    api('/api/admin/reports/' + encodeURIComponent(id), { method: 'PATCH', body }),
  adminListings: (cursor, status, q) =>
    api(
      '/api/admin/listings?' +
        [
          cursor ? 'cursor=' + encodeURIComponent(cursor) : '',
          status ? 'status=' + encodeURIComponent(status) : '',
          q ? 'q=' + encodeURIComponent(q) : '',
        ]
          .filter(Boolean)
          .join('&')
    ),
  adminStats: () => api('/api/admin/stats'),
  adminAudit: (cursor, group) =>
    api(
      '/api/admin/audit?' +
        [
          cursor ? 'cursor=' + encodeURIComponent(cursor) : '',
          group ? 'group=' + encodeURIComponent(group) : '',
        ]
          .filter(Boolean)
          .join('&')
    ),
  adminAnonymous: (cursor, q) =>
    api(
      '/api/admin/anonymous?' +
        [
          cursor ? 'cursor=' + encodeURIComponent(cursor) : '',
          q ? 'q=' + encodeURIComponent(q) : '',
        ]
          .filter(Boolean)
          .join('&')
    ),
  adminDeleteAnonymous: (id) => api('/api/admin/anonymous/' + encodeURIComponent(id), { method: 'DELETE' }),
  adminPurgeAnonymous: (olderThanDays) =>
    api('/api/admin/anonymous/purge', { method: 'POST', body: { olderThanDays } }),
  adminUsersList: (cursor, filter, q) =>
    api(
      '/api/admin/users?' +
        [
          cursor ? 'cursor=' + encodeURIComponent(cursor) : '',
          filter ? 'filter=' + encodeURIComponent(filter) : '',
          q ? 'q=' + encodeURIComponent(q) : '',
        ]
          .filter(Boolean)
          .join('&')
    ),
  adminUser: (handle) => api('/api/admin/users/' + encodeURIComponent(handle)),
  sanctionUser: (handle, body) =>
    api('/api/admin/users/' + encodeURIComponent(handle) + '/sanction', { method: 'POST', body }),
  setUserPlan: (handle, body) =>
    api('/api/admin/users/' + encodeURIComponent(handle) + '/plan', { method: 'POST', body }),
  saveNotifPrefs: (prefs) => api('/api/settings/notif-prefs', { method: 'PATCH', body: prefs }),
  changeEmail: (email) => api('/api/settings/email', { method: 'POST', body: { email } }),
  acceptTos: () => api('/api/legal/accept', { method: 'POST' }),
  setTimezone: (timezone) => api('/api/settings/timezone', { method: 'PATCH', body: { timezone } }),
  deleteAccount: () => api('/api/account', { method: 'DELETE' }),

  listInbox: () => api('/api/inbox'),
  addInbox: (text) => api('/api/inbox', { method: 'POST', body: { text } }),
  deleteInbox: (id) => api('/api/inbox/' + id, { method: 'DELETE' }),

  shuffleNext: () => api('/api/shuffle/next'),
  shuffleSkip: (boxKey) => api('/api/shuffle/skip', { method: 'POST', body: { box_key: boxKey } }),
  shuffleDismiss: (boxKey) =>
    api('/api/shuffle/dismiss', { method: 'POST', body: { box_key: boxKey } }),
  shufflePromoteStep: (projectId, stepId) =>
    api('/api/shuffle/promote-step', {
      method: 'POST',
      body: { project_id: projectId, step_id: stepId },
    }),

  review: () => api('/api/review'),
  search: (q) => api('/api/search?q=' + encodeURIComponent(q)),

  listCategories: () => api('/api/categories'),
  createCategory: (name) => api('/api/categories', { method: 'POST', body: { name } }),
  renameCategory: (id, name) => api('/api/categories/' + id, { method: 'PATCH', body: { name } }),
  deleteCategory: (id) => api('/api/categories/' + id, { method: 'DELETE' }),
};

// ── DOM helpers ────────────────────────────────────────────────────────────
const root = () => document.getElementById('bt-app');

function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Every `.modal-overlay` template already carries `open` in its class string
// (so a call site just writes `<div class="modal-overlay open">` and moves
// on) — but appending a node that's already in its final state gives the CSS
// open transition (app.css:781) nothing to animate from. Strip `open` off,
// mount it, force a reflow, then re-add it so the transition has an old
// value to move away from.
function mountModal(overlay) {
  overlay.classList.remove('open');
  document.body.appendChild(overlay);
  void overlay.offsetWidth;
  overlay.classList.add('open');
}

// Reverse of the above: plays the same transition backwards, then removes
// the node once it finishes (with a timeout fallback in case transitionend
// doesn't fire) instead of the overlay just vanishing.
function unmountModal(overlay) {
  overlay.classList.remove('open');
  overlay.addEventListener('transitionend', () => overlay.remove(), { once: true });
  setTimeout(() => overlay.remove(), 250);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ── Icons ───────────────────────────────────────────
// Line set, 24x24, currentColor. icon(name[, size]).
const ICONS = {
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  people: '<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5"/><path d="M16 7.2A3.2 3.2 0 0 1 19.5 12M15.5 14.4c2.7.2 4.7 2.2 4.7 4.9"/>',
  steps: '<path d="M4 6h16"/><path d="M9 12h11M9 18h11"/><path d="M4.5 12h.01M4.5 18h.01"/>',
  candle: '<path d="M12 3c1.6 1.2 1.6 3 0 4-1.6-1-1.6-2.8 0-4z" fill="currentColor" stroke="none"/><rect x="8.5" y="8" width="7" height="12" rx="1"/><path d="M6 20h12"/>',
  // Simplified 2026-09-12: dropped the extra vein-fork above the leaf pair —
  // it read as a busy three-tier sprout rather than a single leaf, especially
  // small. Stem + one two-lobe leaf is enough.
  leaf: '<path d="M12 20V9"/><path d="M12 9c-3 0-5-1.6-5.5-4.5C9.4 4 12 5.6 12 9zM12 12c3 0 5-1.6 5.5-4.5C14.6 7 12 8.6 12 12z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  back: '<path d="M14 5l-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8L6 18M18 6l1.8-1.8"/>',
  moon: '<path d="M19 13.5A7.5 7.5 0 1 1 10.5 5a6 6 0 0 0 8.5 8.5z"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  link: '<path d="M9.5 13.5a3.5 3.5 0 0 0 5 .3l3-3a3.5 3.5 0 0 0-5-5l-1.2 1.1"/><path d="M14.5 10.5a3.5 3.5 0 0 0-5-.3l-3 3a3.5 3.5 0 0 0 5 5l1.2-1.1"/>',
  settings: '<path d="M4 8h9M17 8h3"/><path d="M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2.3"/><circle cx="9" cy="16" r="2.3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.5 4 5.7 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.7-4-9s1.4-6.5 4-9z"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
  bell: '<path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6z"/><path d="M10 20a2 2 0 0 0 4 0"/>',

  // ── Batch 1 (docs/icon-spec.md, design/icons-batch1.js) ────────────
  more: '<circle cx="5.5" cy="12" r=".75"/><circle cx="12" cy="12" r=".75"/><circle cx="18.5" cy="12" r=".75"/>',
  grip: '<circle cx="9" cy="6.5" r=".75"/><circle cx="15" cy="6.5" r=".75"/><circle cx="9" cy="12" r=".75"/><circle cx="15" cy="12" r=".75"/><circle cx="9" cy="17.5" r=".75"/><circle cx="15" cy="17.5" r=".75"/>',
  play: '<path d="M7.5 5.2 19 12 7.5 18.8Z"/>',
  pause: '<path d="M9.5 5.5v13M14.5 5.5v13"/>',
  // Widened 2026-09-12 after the true-16px raster test showed the original
  // four uprights merging into a blob. Still dense at 16px by nature of
  // five strokes in one glyph — fine from the default 20px up.
  tally: '<path d="M3.2 4.7 2.9 19.5"/><path d="M9.7 4.4 10.1 19.6"/><path d="M14.6 4.8 14.3 19.3"/><path d="M20.1 4.5 19.8 19.6"/><path d="M2.3 19.8 21 4.3"/>',
  smoke: '<rect x="8.5" y="8" width="7" height="12" rx="1"/><path d="M6 20h12"/><path d="M12 8V6.6"/><path d="M11.9 6.6c2.6-1.2-.4-2.8 2.2-3.8"/>',
  tag: '<path d="M19.5 4.5h-6.2l-8.8 8.8 6.2 6.2 8.8-8.8z"/><circle cx="16.3" cy="7.7" r="1.2"/>',
  basket: '<path d="M3.5 10h17l-1.4 7.8a2 2 0 0 1-2 1.7H6.9a2 2 0 0 1-2-1.7z"/><path d="M8 10a4 4 0 0 1 8 0"/><path d="M4.6 14h14.8"/>',
  // 2026-09-12: dropped a stroke that retraced the silhouette's own right
  // edge almost exactly — it was doubling the ink right on that boundary,
  // which is what merged into a blob at 16px. The nib line is enough.
  quill: '<path d="M7.8 16.4c-.6-4.6 2.6-9 8-11.4 1.8 5-.4 9.6-5.2 11.6z"/><path d="M4 20.2 8.6 15.6"/>',
  calendar: '<rect x="3.5" y="5.5" width="17" height="14.5" rx="1.5"/><path d="M3.5 10.2h17"/><path d="M8 3.5v4M16 3.5v4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2V12l3.4 2.4"/>',
  hourglass: '<path d="M6.5 3.5h11M6.5 20.5h11"/><path d="M8 3.5c0 5 4 5.5 4 8.5s-4 3.5-4 8.5"/><path d="M16 3.5c0 5-4 5.5-4 8.5s4 3.5 4 8.5"/>',
  trash: '<path d="M4.5 6.5h15"/><path d="M9.5 6.5V4.6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.9"/><path d="M6.5 6.5l1 12.4a1.6 1.6 0 0 0 1.6 1.5h5.8a1.6 1.6 0 0 0 1.6-1.5l1-12.4"/><path d="M10.3 10.5v6M13.7 10.5v6"/>',
  warning: '<path d="M12 4.3 21 19.6H3z"/><path d="M12 10v4"/><path d="M12 17.2h.01"/>',

};
function icon(name, size = 20) {
  return `<svg class="bt-ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// Same bramble-and-berry divider used on the landing page (src/pages/index.astro
// ".vine"). Reused here rather than drawing a new empty-state mark, so a genuine
// blank slate (not a filtered/error empty message) gets the same quiet flourish.
function emptyVine() {
  return `<svg class="empty-vine" viewBox="0 0 200 28" aria-hidden="true">
    <path d="M 0 14 Q 50 6, 100 14 T 200 14" fill="none" stroke="var(--border-strong)" stroke-width="0.75" opacity="0.5"/>
    <circle cx="100" cy="10" r="3.2" fill="var(--accent)" opacity="0.65"/>
    <circle cx="93" cy="14" r="2.5" fill="var(--accent)" opacity="0.45"/>
    <circle cx="107" cy="14" r="2.5" fill="var(--accent)" opacity="0.45"/>
  </svg>`;
}

function on(el, sel, evt, fn) {
  el.querySelectorAll(sel).forEach((n) => n.addEventListener(evt, fn));
}

const parseTs = (s) => new Date(String(s).replace(' ', 'T') + 'Z');

function timeAgo(s) {
  const diff = (Date.now() - parseTs(s).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return parseTs(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00');
  if (isNaN(dt)) return d;
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Bare hostname for a link with no title — "www." stripped, path dropped.
function linkHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function toast(msg) {
  const t = h(`<div class="bt-toast">${esc(msg)}</div>`);
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 2600);
}

// In-app confirm / prompt (replace the browser dialogs).
function btConfirm(message, { danger = false, ok = 'Confirm' } = {}) {
  return new Promise((resolve) => {
    const overlay = h(`
      <div class="modal-overlay open bt-ask">
        <div class="modal">
          <p class="bt-ask-msg">${esc(message)}</p>
          <div class="bt-ask-actions">
            <button class="btn-sm ${danger ? 'btn-danger' : 'btn-sm-sage'}" data-yes>${esc(ok)}</button>
            <button class="btn-sm btn-sm-ghost" data-no>Cancel</button>
          </div>
        </div>
      </div>
    `);
    const done = (v) => {
      unmountModal(overlay);
      resolve(v);
    };
    on(overlay, '[data-yes]', 'click', () => done(true));
    on(overlay, '[data-no]', 'click', () => done(false));
    overlay.addEventListener('click', (e) => e.target === overlay && done(false));
    mountModal(overlay);
    overlay.querySelector('[data-yes]').focus();
  });
}

// Resolves the trimmed input text on OK/Enter (possibly '' if left blank —
// callers for whom a blank submit is meaningful, e.g. an optional note,
// should treat '' as "proceed with no value"), or null on Cancel/Escape/
// backdrop click — null means "the user backed out," distinct from "the
// user submitted nothing." A caller that only wants to short-circuit on a
// real cancel must check `=== null`, not just falsiness.
function btPrompt(message, value = '') {
  return new Promise((resolve) => {
    const overlay = h(`
      <div class="modal-overlay open bt-ask">
        <div class="modal">
          <p class="bt-ask-msg">${esc(message)}</p>
          <input class="sp-input" id="bt-ask-in" value="${esc(value)}" />
          <div class="bt-ask-actions">
            <button class="btn-sm btn-sm-sage" data-ok>OK</button>
            <button class="btn-sm btn-sm-ghost" data-no>Cancel</button>
          </div>
        </div>
      </div>
    `);
    const input = overlay.querySelector('#bt-ask-in');
    const done = (v) => {
      unmountModal(overlay);
      resolve(v);
    };
    on(overlay, '[data-ok]', 'click', () => done(input.value.trim()));
    on(overlay, '[data-no]', 'click', () => done(null));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(input.value.trim());
      if (e.key === 'Escape') done(null);
    });
    overlay.addEventListener('click', (e) => e.target === overlay && done(null));
    mountModal(overlay);
    input.focus();
    input.select();
  });
}

// "Save your project" (docs/plan.md part C) — the claim-email prompt an
// anonymous account reaches from the setup tally. Mails a sign-in link that
// either turns this account into a real one at that address, or folds this
// session's project into an existing account at that address.
function openClaimForm({ message } = {}) {
  const overlay = h(`
    <div class="modal-overlay open bt-ask">
      <div class="modal">
        <p class="bt-ask-msg">${esc(
          message || "Save your project — we'll email you a link to sign back in any time."
        )}</p>
        <div class="msg err" id="bt-claim-err" hidden></div>
        <input class="sp-input" type="email" id="bt-claim-in" placeholder="you@example.com" />
        <div class="bt-ask-actions">
          <button class="btn-sm btn-sm-sage" data-ok>Send link</button>
          <button class="btn-sm btn-sm-ghost" data-no>Cancel</button>
        </div>
      </div>
    </div>
  `);
  const input = overlay.querySelector('#bt-claim-in');
  const err = overlay.querySelector('#bt-claim-err');
  const okBtn = overlay.querySelector('[data-ok]');
  const close = () => unmountModal(overlay);
  const submit = async () => {
    const email = input.value.trim();
    if (!email) return;
    err.hidden = true;
    okBtn.disabled = true;
    okBtn.textContent = 'Sending…';
    try {
      await API.claim(email);
      close();
      toast(`Check ${email} for a sign-in link.`);
    } catch (ex) {
      err.textContent = ex.message || 'Could not send that just now.';
      err.hidden = false;
      okBtn.disabled = false;
      okBtn.textContent = 'Send link';
    }
  };
  on(overlay, '[data-ok]', 'click', submit);
  on(overlay, '[data-no]', 'click', close);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
    if (e.key === 'Escape') close();
  });
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  mountModal(overlay);
  input.focus();
}

async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.status === 401) {
      state.user = null;
      render();
    } else if (e.code === 'save_required') {
      openClaimForm({ message: e.message });
    } else {
      toast(e.message || 'Something went wrong');
    }
    throw e;
  }
}

// ── Inline edit ────────────────────────────────────────────────────────────
// Swap a display node for a field sized to sit in its place. Enter (single
// line) or blur commits; Esc cancels. Unchanged or invalid reverts.
// Optimistic: the display updates right away and rolls back if onSave
// rejects. `onSave` is responsible for any rerender(). Without `placeholder`
// an empty value reverts (the field is not clearable); with one, an empty
// value commits and the node shows the placeholder with an `is-empty` class.
function inlineEdit(displayEl, { value, multiline = false, validate, onSave, placeholder } = {}) {
  if (displayEl.dataset.editing === '1') return;
  const orig = value != null ? String(value) : displayEl.textContent;
  const field = h(
    multiline
      ? '<textarea class="bt-inline editing" rows="2"></textarea>'
      : '<input class="bt-inline editing" type="text" />'
  );
  field.value = orig;
  const cs = getComputedStyle(displayEl);
  ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'color'].forEach(
    (k) => (field.style[k] = cs[k])
  );
  displayEl.dataset.editing = '1';
  displayEl.replaceWith(field);
  field.focus();
  field.select();

  const paint = (text) => {
    displayEl.textContent = text || placeholder || '';
    if (placeholder !== undefined) displayEl.classList.toggle('is-empty', !text);
  };
  let settled = false;
  const restore = (text) => {
    if (settled) return;
    settled = true;
    paint(text);
    delete displayEl.dataset.editing;
    field.replaceWith(displayEl);
  };
  const commit = async () => {
    if (settled) return;
    const next = field.value.trim();
    const unchanged = next === orig.trim();
    const blocked = (!next && placeholder === undefined) || (validate && next && !validate(next));
    if (unchanged || blocked) return restore(orig);
    restore(next); // optimistic
    try {
      await guard(() => onSave(next));
    } catch {
      paint(orig); // roll back
    }
  };
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      restore(orig);
    } else if (e.key === 'Enter' && !multiline) {
      e.preventDefault();
      commit();
    }
  });
  field.addEventListener('blur', commit);
}

// ── Popover ────────────────────────────────────────────────────────────────
// A small panel anchored under `anchorEl`. Outside-tap or Esc dismiss.
// Returns { close }. Only one is open at a time.
function popover(anchorEl, contentEl, { align = 'right' } = {}) {
  document.querySelector('.bt-popover')?.remove();
  const pop = h('<div class="bt-popover"></div>');
  pop.appendChild(contentEl);
  document.body.appendChild(pop);

  const r = anchorEl.getBoundingClientRect();
  pop.style.top = window.scrollY + r.bottom + 4 + 'px';
  const w = pop.offsetWidth;
  const vw = document.documentElement.clientWidth;
  let left = align === 'left' ? window.scrollX + r.left : window.scrollX + r.right - w;
  left = Math.max(8, Math.min(left, window.scrollX + vw - w - 8));
  pop.style.left = left + 'px';

  const close = () => {
    pop.remove();
    document.removeEventListener('mousedown', onDoc, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onDoc = (e) => {
    if (!pop.contains(e.target) && e.target !== anchorEl && !anchorEl.contains(e.target)) close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  setTimeout(() => {
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  return { close };
}

// ── Theme ──────────────────────────────────────────────────────────────────
// Two choices: bt-mode (light | dark | system) and bt-palette. They resolve to
// data-theme="<palette>-<mode>". The full palette picker lands with the
// Settings Appearance section; the header button just flips light/dark for
// now. Damson/Vellum/Raven are Supporter-gated (PALETTE_CARDS below) but still
// listed here — a stored choice always renders; the picker is what enforces
// the gate, same as everywhere else Supporter-only cosmetics live client-side.
const PALETTES = ['bramble', 'hearth', 'fen', 'damson', 'vellum', 'raven'];
function lsGet(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function lsSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}
function currentPalette() {
  const p = lsGet('bt-palette');
  return PALETTES.includes(p) ? p : 'bramble';
}
function currentMode() {
  // one-time migration of the old light/dark-only key
  const legacy = lsGet('bt-theme');
  if (legacy === 'light' || legacy === 'dark') {
    lsSet('bt-mode', legacy);
    try {
      localStorage.removeItem('bt-theme');
    } catch {
      /* ignore */
    }
    return legacy;
  }
  const m = lsGet('bt-mode');
  return m === 'light' || m === 'dark' ? m : 'system';
}
function effectiveTheme() {
  const m = currentMode();
  if (m === 'light' || m === 'dark') return m;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function applyTheme() {
  document.documentElement.setAttribute('data-theme', currentPalette() + '-' + effectiveTheme());
}
function toggleTheme() {
  lsSet('bt-mode', effectiveTheme() === 'dark' ? 'light' : 'dark');
  applyTheme();
  render();
}
// react to system changes only while the user is on 'system'
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (currentMode() === 'system') applyTheme();
});

// Appearance controls — the Mode segmented control + palette swatches. Lives in
// the Settings screen (renderSettings); live-applies on tap.
const MODES = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'System'],
];
// light-variant swatch colours (bg, accent, accent-2) — a preview chip can't
// read :root[data-theme] tokens, so mirror them here. Source: docs/design.md.
const PALETTE_CARDS = [
  { id: 'bramble', name: 'Bramble', note: 'blackberry & hedgerow', c: ['#f3ecdc', '#6b3457', '#4b6b3a'] },
  { id: 'hearth', name: 'Hearth', note: 'tavern warmth', c: ['#f6eede', '#a8482b', '#8a6a1f'] },
  { id: 'fen', name: 'Fen', note: 'misty marsh', c: ['#e9ece4', '#2f6b6b', '#54763a'] },
  { id: 'damson', name: 'Damson', note: 'moorland purple', c: ['#ece8f0', '#6a3d8f', '#8e4370'], supporter: true },
  { id: 'vellum', name: 'Vellum', note: 'cool stationery', c: ['#e6e4dd', '#22305a', '#5a6270'], supporter: true },
  { id: 'raven', name: 'Raven', note: 'obsidian & oxblood', c: ['#e8e4de', '#8a1c28', '#6b665c'], supporter: true },
];
function isLockedPalette(p) {
  return !!p.supporter && !(state.me && state.me.supporter);
}

function appearanceControls() {
  const wrap = h(`
    <div class="bt-appr">
      <div class="bt-appr-label">Mode</div>
      <div class="bt-seg" role="group" aria-label="Mode">
        ${MODES.map(
          ([v, label]) =>
            `<button type="button" data-mode="${v}" class="bt-seg-btn${
              currentMode() === v ? ' is-sel' : ''
            }">${label}</button>`
        ).join('')}
      </div>
      <div class="bt-appr-label">Theme</div>
      <div class="bt-swatches">
        ${PALETTE_CARDS.map((p) => {
          const locked = isLockedPalette(p);
          return `
          <button type="button" data-palette="${p.id}" class="bt-swatch${
            currentPalette() === p.id ? ' is-sel' : ''
          }${locked ? ' is-locked' : ''}" aria-pressed="${currentPalette() === p.id}">
            <span class="bt-swatch-chip" style="background:${p.c[0]}">
              <i style="background:${p.c[1]}"></i><i style="background:${p.c[2]}"></i>
            </span>
            <span class="bt-swatch-name">${p.name}${
              locked ? ' <span class="bt-supporter">Supporter</span>' : ''
            }</span>
            <span class="bt-swatch-note">${p.note}</span>
          </button>`;
        }).join('')}
      </div>
    </div>
  `);
  on(wrap, '[data-mode]', 'click', (e) => {
    lsSet('bt-mode', e.currentTarget.dataset.mode);
    applyTheme();
    wrap
      .querySelectorAll('[data-mode]')
      .forEach((b) => b.classList.toggle('is-sel', b.dataset.mode === currentMode()));
  });
  on(wrap, '[data-palette]', 'click', (e) => {
    const id = e.currentTarget.dataset.palette;
    const card = PALETTE_CARDS.find((p) => p.id === id);
    if (isLockedPalette(card)) {
      toast(`${card.name} is a Supporter theme.`);
      return;
    }
    lsSet('bt-palette', id);
    applyTheme();
    wrap.querySelectorAll('[data-palette]').forEach((b) => {
      const sel = b.dataset.palette === currentPalette();
      b.classList.toggle('is-sel', sel);
      b.setAttribute('aria-pressed', String(sel));
    });
  });
  return wrap;
}

// ── State ──────────────────────────────────────────────────────────────────
const state = {
  user: null,
  me: null, // the full /api/auth/me payload: { user, needs_handle, supporter }
  view: 'home', // home | next | project | inbox | review | settings | search | profile | profile-edit | discover | follows | blocked | admin | board | listing
  viewBeforeProfile: 'home', // where a Back from a profile / discover screen returns
  profileHandle: null, // handle shown by renderProfile
  discoverSlug: null, // interest slug shown by renderDiscover
  projects: [],
  categories: [], // [{id, name, sort_order}]
  filterCategory: 'all', // 'all' | 'none' | a category name
  nextMode: 'due', // 'due' | 'quick' | 'mine' — which view Next shows
  quickCap: 30, // minutes ceiling for the Quick tasks list; Infinity = all
  boardMode: 'listings', // 'listings' | 'activity'
  feedFilter: 'all', // 'all' | 'following'
  project: null, // full bundle when view === 'project'
  detailTab: 'steps',
  stepFilterAssignee: 'all', // 'all' | 'me' | a collaborator user_id (project detail, multi-person)
  doneThisSession: 0,
};

async function loadCategories() {
  try {
    state.categories = (await API.listCategories()).categories || [];
  } catch {
    state.categories = [];
  }
}

const EMAIL_RESULT_MSG = {
  changed: 'Your email address has been updated.',
  invalid: 'That email-change link has expired or was already used.',
  taken: 'That address was taken before you confirmed it. Nothing changed.',
};

async function boot() {
  applyTheme();
  try {
    const me = await API.me();
    state.me = me;
    state.user = me.user;
  } catch {
    state.me = null;
    state.user = null;
  }
  render();

  const params = new URLSearchParams(location.search);
  const emailResult = params.get('email');
  if (emailResult && EMAIL_RESULT_MSG[emailResult]) {
    toast(EMAIL_RESULT_MSG[emailResult]);
    params.delete('email');
  }

  // Deep link from a calendar event: open the project and, if it's about now,
  // drop straight into the focus screen preset to that step.
  const focusId = params.get('focus');
  if (focusId) {
    params.delete('focus');
    if (state.user) {
      try {
        const { session } = await API.getSession(focusId);
        await openProject(session.project_id);
        if (state.project && sessionIsSoon(session)) {
          openFocusSession(state.project, {
            stepId: session.step_id,
            planSessionId: session.status === 'planned' ? session.id : null,
          });
        }
      } catch {
        toast('That planned focus time is no longer available.');
      }
    }
  }

  const qs = params.toString();
  if (location.search.slice(1) !== qs) {
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }
}

function render() {
  if (!state.user) return renderAuth();
  if (state.user.disabled_at) return renderSuspended();
  // Terms first: the handle-set endpoint (and everything else) is behind the
  // acceptance gate, so a new user must clear this before picking a handle.
  if (state.me && state.me.needs_tos) return renderTos();
  if (state.me && state.me.needs_handle) return renderHandlePrompt();
  renderApp();
}

// ── Handle / suspended screens ─────────────────────────────────────────────
// Mirrors worker/api/lib/handle.js — inline feedback only, the server decides.
function handleReason(raw) {
  const h = String(raw || '').trim().toLowerCase();
  if (h.length < 3) return 'At least 3 characters.';
  if (h.length > 20) return '20 characters or fewer.';
  if (!/^[a-z0-9_]+$/.test(h)) return 'Letters, numbers and underscores only.';
  if (h.startsWith('_') || h.endsWith('_')) return "Can't start or end with an underscore.";
  return null;
}

function renderHandlePrompt() {
  const el = h(`
    <div class="bt-auth">
      <div class="wordmark">brambletally<span>.</span></div>
      <div class="tagline">a keeping-book for makers</div>
      <h1>Pick a handle</h1>
      <p class="sub">This is how other people find you when they share a project. Letters, numbers and underscores, 3&ndash;20 characters. You can change it later.</p>
      <div class="msg err" id="bt-h-err" hidden></div>
      <form id="bt-h-form">
        <label for="bt-h-input">Handle</label>
        <div class="bt-handle-field">
          <span aria-hidden="true">@</span>
          <input id="bt-h-input" autocomplete="off" autocapitalize="off" spellcheck="false"
            inputmode="text" required placeholder="yourname" />
        </div>
        <button type="submit" class="btn-primary" id="bt-h-submit">Continue</button>
      </form>
      <a class="back" id="bt-h-signout" href="#">Sign out</a>
    </div>
  `);
  const input = el.querySelector('#bt-h-input');
  const err = el.querySelector('#bt-h-err');
  const submit = el.querySelector('#bt-h-submit');
  const showErr = (m) => {
    err.textContent = m;
    err.hidden = !m;
  };
  input.addEventListener('input', () => {
    input.value = input.value.replace(/[^A-Za-z0-9_]/g, '').toLowerCase();
    showErr('');
  });
  el.querySelector('#bt-h-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = handleReason(input.value);
    if (reason) return showErr(reason);
    submit.disabled = true;
    submit.textContent = 'Saving…';
    try {
      await API.setHandle(input.value.trim().toLowerCase());
      await boot();
    } catch (ex) {
      showErr(ex.message || 'Could not save that handle.');
      submit.disabled = false;
      submit.textContent = 'Continue';
    }
  });
  el.querySelector('#bt-h-signout').addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      await API.logout();
    } catch {
      /* ignore */
    }
    location.href = APP_PATH;
  });
  root().replaceChildren(el);
  input.focus();
}

function renderTos() {
  const returning = !!(state.me && state.me.user && state.me.user.tos_accepted_at);
  const invite = state.me && state.me.invite;
  const el = h(`
    <div class="bt-auth">
      <div class="wordmark">brambletally<span>.</span></div>
      <div class="tagline">a keeping-book for makers</div>
      <h1>${invite ? "You're invited" : returning ? 'Updated terms' : 'Before you start'}</h1>
      <p class="sub">${
        invite
          ? `${esc(invite.inviter_name)} invited you to collaborate on “${esc(
              invite.project_title
            )}”. Accept the Terms to continue.`
          : returning
            ? 'The Terms and Acceptable Use policy have changed. Have a look and accept them to keep going.'
            : 'Brambletally has a short set of rules — mostly "be decent on the board." Please read and accept them.'
      }</p>
      <div class="msg err" id="bt-tos-err" hidden></div>
      <p class="bt-tos-links">
        <a href="/legal#terms" target="_blank" rel="noopener">Terms of Use</a>
        <span aria-hidden="true">·</span>
        <a href="/legal#acceptable-use" target="_blank" rel="noopener">Acceptable Use</a>
      </p>
      <label class="bt-tos-check">
        <input type="checkbox" id="bt-tos-agree" />
        <span>I've read and agree to the Terms of Use and the Acceptable Use policy.</span>
      </label>
      <button class="btn-primary" id="bt-tos-submit" disabled>Accept and continue</button>
      <a class="back" id="bt-tos-signout" href="#">Sign out</a>
    </div>
  `);
  const agree = el.querySelector('#bt-tos-agree');
  const submit = el.querySelector('#bt-tos-submit');
  const err = el.querySelector('#bt-tos-err');
  agree.addEventListener('change', () => {
    submit.disabled = !agree.checked;
    err.hidden = true;
  });
  submit.addEventListener('click', async () => {
    if (!agree.checked) return;
    submit.disabled = true;
    submit.textContent = 'Saving…';
    try {
      const r = await API.acceptTos();
      if (state.me) {
        state.me.needs_tos = false;
        if (state.me.user) {
          state.me.user.tos_accepted_at = new Date().toISOString();
          state.me.user.tos_version = r.tos_version;
        }
      }
      render();
    } catch (ex) {
      err.textContent = ex.message || 'Could not save that just now.';
      err.hidden = false;
      submit.disabled = false;
      submit.textContent = 'Accept and continue';
    }
  });
  el.querySelector('#bt-tos-signout').addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      await API.logout();
    } catch {
      /* ignore */
    }
    location.href = APP_PATH;
  });
  root().replaceChildren(el);
}

function renderSuspended() {
  const el = h(`
    <div class="bt-auth">
      <div class="wordmark">brambletally<span>.</span></div>
      <h1>Account suspended</h1>
      <p class="sub">This account can't be used right now. If you think this is a mistake, reply to your sign-in email.</p>
      <a class="back" id="bt-sus-signout" href="#">Sign out</a>
    </div>
  `);
  el.querySelector('#bt-sus-signout').addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      await API.logout();
    } catch {
      /* ignore */
    }
    location.href = APP_PATH;
  });
  root().replaceChildren(el);
}

// ── Settings ──────────────────────────────────────────────────────────────
const NOTIF_TYPE_LABELS = [
  ['follow', 'New follower'],
  ['contributor_request', 'Contributor request on your listing'],
  ['contributor_decided', 'Your request is accepted or declined'],
  ['board_comment', 'Comment on your board listing'],
  ['board_reply', 'Reply to your comment'],
  ['step_assigned', 'A step is assigned to you'],
  ['step_due', 'Reminders for steps due soon'],
];

function renderSettings(app) {
  app.replaceChildren();
  const me = state.me;
  const u = me.user;
  me.notif_prefs = me.notif_prefs || { mode: 'weekly', types: {} };
  me.notif_prefs.types = me.notif_prefs.types || {};
  const prefs = me.notif_prefs;
  const saveNotif = () => guard(() => API.saveNotifPrefs(prefs));

  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-set-back">${icon('back', 16)} Back</button></div>
        <h1 class="detail-title">Settings</h1>

        <div class="sp-section">
          <div class="sp-label">Appearance</div>
          <div id="bt-appr-slot" style="padding:4px 20px 8px"></div>
        </div>

        <div class="sp-section">
          <div class="sp-label">Account</div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Email<div class="sp-row-sub">${esc(u.email) || 'None yet'}</div></div></div>
            <button class="btn-sm btn-sm-ghost" id="bt-set-email">${u.email ? 'Change' : 'Add'}</button>
          </div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Handle<div class="sp-row-sub">${
              u.email ? '@' + esc(u.handle || '') : 'Add an email above to choose a handle'
            }</div></div></div>
            ${u.email ? '<button class="btn-sm btn-sm-ghost" id="bt-set-handle">Change</button>' : ''}
          </div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Profile<div class="sp-row-sub">Bio, pronouns, interests, and links.</div></div></div>
            <button class="btn-sm btn-sm-ghost" id="bt-set-profile">Edit</button>
          </div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Blocked accounts<div class="sp-row-sub">People you’ve blocked.</div></div></div>
            <button class="btn-sm btn-sm-ghost" id="bt-set-blocked">Manage</button>
          </div>
          <div class="sp-field">
            <div class="sp-field-label">Display name</div>
            <div style="display:flex;gap:8px">
              <input class="sp-input" id="bt-set-dname" maxlength="50"
                value="${esc(u.display_name || '')}" placeholder="Optional — shown instead of your handle" />
              <button class="btn-sm btn-sm-sage" id="bt-set-dname-save">Save</button>
            </div>
          </div>
          <div class="sp-field">
            <div class="sp-field-label">Time zone</div>
            <div style="display:flex;gap:8px">
              <select class="sp-select" id="bt-set-tz"></select>
              <button type="button" class="btn-sm btn-sm-ghost" id="bt-set-tz-detect">Detect</button>
            </div>
            <div class="sp-row-sub" style="padding:6px 0 0">Used for due-date reminders and daily summaries. Defaults to US&nbsp;Pacific.</div>
          </div>
        </div>

        <div class="sp-section">
          <div class="sp-label">Notifications</div>
          <div class="sp-field">
            <div class="sp-field-label">How often should we email you?</div>
            <div class="bt-seg" id="bt-notif-mode">
              ${[['immediate', 'Right away'], ['weekly', 'Weekly digest'], ['off', 'Never']]
                .map(
                  ([v, l]) =>
                    `<button type="button" data-nmode="${v}" class="bt-seg-btn${
                      prefs.mode === v ? ' is-sel' : ''
                    }">${l}</button>`
                )
                .join('')}
            </div>
          </div>
          ${NOTIF_TYPE_LABELS.map(
            ([k, l]) => `
            <div class="sp-row">
              <div class="sp-row-left"><div>${l}</div></div>
              <button class="profile-toggle${prefs.types[k] ? ' on' : ''}" data-ntype="${k}"
                role="switch" aria-checked="${!!prefs.types[k]}" aria-label="${l}"></button>
            </div>`
          ).join('')}
          <div class="sp-row-sub" style="padding:8px 20px 0">In-app notifications always show. “Weekly digest” (the default) sends one summary each Sunday; “Right away” emails as things happen; “Never” turns email off. The toggles choose what counts as a notification at all.</div>
        </div>

        <div class="sp-section">
          <div class="sp-label">Your data</div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Export everything<div class="sp-row-sub">Your projects, notes, and account as a JSON file.</div></div></div>
            <button class="btn-sm btn-sm-ghost" id="bt-export">Export</button>
          </div>
          <div class="sp-row">
            <div class="sp-row-left"><div style="color:var(--danger)">Delete account<div class="sp-row-sub">Permanent. Removes your projects and everything in them.</div></div></div>
            <button class="btn-sm btn-danger" id="bt-delete-acct">Delete</button>
          </div>
        </div>

        <div class="sp-section">
          <div class="sp-label">Calendar</div>
          <div class="sp-row-sub" style="padding:0 20px 10px">Subscribe a calendar app to your planned focus time. Add the link in Google Calendar on the web (Other calendars → From URL), or open it on iOS to subscribe.</div>
          <div class="sp-field">
            <div style="display:flex;gap:8px">
              <input class="sp-input" id="bt-cal-url" readonly placeholder="Loading…" style="font-size:13px" />
              <button class="btn-sm btn-sm-sage" id="bt-cal-copy">Copy</button>
            </div>
            <button class="btn-sm btn-sm-ghost" id="bt-cal-regen" style="margin-top:8px">Regenerate link</button>
          </div>
        </div>

        <div class="sp-section">
          <div class="sp-label">Plan</div>
          <div class="sp-row"><div class="sp-row-left"><div>${
            me.supporter ? 'Supporter' : 'Free'
          }<div class="sp-row-sub">${
            me.supporter
              ? 'Thank you for supporting Brambletally.'
              : 'Brambletally is free. Supporter adds three more themes, a profile badge, and more later.'
          }</div></div></div></div>
        </div>
        ${
          u.is_admin
            ? `<div class="sp-section">
          <div class="sp-label">Admin</div>
          <div class="sp-row">
            <div class="sp-row-left"><div>Admin panel<div class="sp-row-sub">Overview, reports, users, listings, tags, and the audit log.</div></div></div>
            <button class="btn-sm btn-sm-ghost" id="bt-set-admin">Open</button>
          </div>
        </div>`
            : ''
        }
      </div>
    </div>
  `);

  el.querySelector('#bt-appr-slot').appendChild(appearanceControls());

  on(el, '#bt-set-back', 'click', () => {
    state.view = 'home';
    render();
  });
  on(el, '#bt-set-handle', 'click', openHandleChange);
  on(el, '#bt-set-email', 'click', async () => {
    const next = await btPrompt('New email address', '');
    if (!next) return;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(next)) {
      toast('Enter a valid email address');
      return;
    }
    try {
      await API.changeEmail(next);
      toast(`Check ${next} for a link to confirm the change.`);
    } catch (ex) {
      toast(ex.message || 'Could not start the email change');
    }
  });
  on(el, '#bt-set-profile', 'click', () => {
    state.viewBeforeProfile = 'settings';
    state.view = 'profile-edit';
    render();
  });
  on(el, '#bt-set-blocked', 'click', () => {
    state.view = 'blocked';
    render();
  });
  on(el, '#bt-set-admin', 'click', () => {
    state.view = 'admin';
    render();
  });
  on(el, '#bt-set-dname-save', 'click', async () => {
    const v = el.querySelector('#bt-set-dname').value.trim();
    await guard(() => API.updateProfile({ display_name: v || null }));
    state.me.user.display_name = v || null;
    toast('Display name saved');
  });

  // Time zone — a native <select> of IANA zones, plus a Detect button.
  const tzSel = el.querySelector('#bt-set-tz');
  const tzList =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const cur = u.timezone || '';
  tzSel.innerHTML =
    '<option value="">Default (US Pacific)</option>' +
    (cur && !tzList.includes(cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : '') +
    tzList
      .map(
        (z) =>
          `<option value="${esc(z)}"${z === cur ? ' selected' : ''}>${esc(z.replace(/_/g, ' '))}</option>`
      )
      .join('');
  on(el, '#bt-set-tz', 'change', async () => {
    const v = tzSel.value || null;
    try {
      await guard(() => API.setTimezone(v));
      state.me.user.timezone = v;
      toast('Time zone saved');
    } catch {
      /* toast already shown */
    }
  });
  on(el, '#bt-set-tz-detect', 'click', () => {
    let z;
    try {
      z = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      z = null;
    }
    if (!z) return toast("Couldn't detect your time zone");
    if (![...tzSel.options].some((o) => o.value === z)) {
      tzSel.add(new Option(z.replace(/_/g, ' '), z));
    }
    if (tzSel.value === z) return toast(`Already set to ${z.replace(/_/g, ' ')}`);
    tzSel.value = z;
    tzSel.dispatchEvent(new Event('change'));
  });
  on(el, '#bt-notif-mode [data-nmode]', 'click', (e) => {
    prefs.mode = e.currentTarget.dataset.nmode;
    el.querySelectorAll('#bt-notif-mode [data-nmode]').forEach((b) =>
      b.classList.toggle('is-sel', b.dataset.nmode === prefs.mode)
    );
    saveNotif();
  });
  on(el, '[data-ntype]', 'click', (e) => {
    const k = e.currentTarget.dataset.ntype;
    const next = !e.currentTarget.classList.contains('on');
    e.currentTarget.classList.toggle('on', next);
    e.currentTarget.setAttribute('aria-checked', String(next));
    prefs.types[k] = next;
    saveNotif();
  });
  const calUrl = el.querySelector('#bt-cal-url');
  API.getCalendarToken()
    .then((r) => {
      calUrl.value = r.url;
    })
    .catch(() => {
      calUrl.placeholder = 'Could not load the calendar link.';
    });
  on(el, '#bt-cal-copy', 'click', async () => {
    if (!calUrl.value) return;
    try {
      await navigator.clipboard.writeText(calUrl.value);
      toast('Calendar link copied');
    } catch {
      calUrl.select();
      toast('Select and copy the link');
    }
  });
  on(el, '#bt-cal-regen', 'click', async () => {
    const ok = await btConfirm(
      'Regenerate the calendar link? Any calendar already subscribed to the old link stops updating.',
      { ok: 'Regenerate' }
    );
    if (!ok) return;
    try {
      const r = await API.regenCalendarToken();
      calUrl.value = r.url;
      toast('New calendar link ready');
    } catch (ex) {
      toast(ex.message || 'Could not regenerate the link');
    }
  });
  on(el, '#bt-export', 'click', async () => {
    try {
      const res = await fetch('/api/settings/export', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Export failed');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'brambletally-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (ex) {
      toast(ex.message || 'Export failed');
    }
  });
  on(el, '#bt-delete-acct', 'click', async () => {
    const ok = await btConfirm(
      'Delete your account? This removes your projects and everything in them. It cannot be undone.',
      { danger: true, ok: 'Delete account' }
    );
    if (!ok) return;
    try {
      await API.deleteAccount();
      location.href = APP_PATH;
    } catch (ex) {
      toast(ex.message);
    }
  });

  app.appendChild(el);
}

function openHandleChange() {
  const overlay = h(`
    <div class="modal-overlay open bt-ask">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">Change handle</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <div class="msg err" id="bt-hc-err" hidden></div>
        <form id="bt-hc-form">
          <label class="sp-label" style="padding-left:0">New handle</label>
          <div class="bt-handle-field"><span aria-hidden="true">@</span>
            <input id="bt-hc-input" class="sp-input" autocomplete="off" autocapitalize="off"
              spellcheck="false" value="${esc(state.me.user.handle || '')}" />
          </div>
          <p class="sp-row-sub" style="margin:0 0 14px">Letters, numbers and underscores, 3&ndash;20 characters. You can change it again after 30 days.</p>
          <div style="display:flex;gap:8px">
            <button type="submit" class="btn-sm btn-sm-sage">Save</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  const err = overlay.querySelector('#bt-hc-err');
  const input = overlay.querySelector('#bt-hc-input');
  input.addEventListener('input', () => {
    input.value = input.value.replace(/[^A-Za-z0-9_]/g, '').toLowerCase();
    err.hidden = true;
  });
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '#bt-hc-form', 'submit', async (e) => {
    e.preventDefault();
    const reason = handleReason(input.value);
    if (reason) {
      err.textContent = reason;
      err.hidden = false;
      return;
    }
    try {
      const r = await API.setHandle(input.value.trim().toLowerCase());
      state.me.user.handle = r.handle;
      close();
      render();
      toast('Handle changed');
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
  mountModal(overlay);
  input.focus();
}

// ── Profile ───────────────────────────────────────────────────────────────
// platform -> [value, label, icon]. Mirrors LINK_PLATFORMS in
// worker/api/lib/profile.js; the server folds anything unknown to 'other'.
const LINK_PLATFORMS = [
  ['website', 'Website', 'globe'],
  ['instagram', 'Instagram', 'link'],
  ['bluesky', 'Bluesky', 'at'],
  ['mastodon', 'Mastodon', 'at'],
  ['github', 'GitHub', 'link'],
  ['etsy', 'Etsy', 'link'],
  ['ravelry', 'Ravelry', 'link'],
  ['youtube', 'YouTube', 'link'],
  ['other', 'Other', 'link'],
];
const MAX_LINKS = 8;
const MAX_INTERESTS = 15;
const MAX_INTEREST_LABEL = 30;

const platformMeta = (p) => LINK_PLATFORMS.find((x) => x[0] === p) || ['other', 'Link', 'link'];

// Client-side mirror of the server slugify — used only for the local cap /
// dedupe while editing. The server re-slugs authoritatively on save.
function slugifyInterest(label) {
  return String(label || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
const avatarEl = (nameForInitials, extra = '') =>
  `<span class="bt-avatar ${extra}">${esc(initials(nameForInitials))}</span>`;

// Resolve a user id to a display name from a project bundle's collaborator list.
function collabName(b, userId) {
  const c = (b.collaborators || []).find((x) => x.user_id === userId);
  if (!c) return null;
  return c.name || (c.email ? c.email.split('@')[0] : '@?');
}

// A small floating menu of the project's collaborators, anchored under `anchor`.
// Picking one assigns the step; "Unassign" clears it.
function openAssigneeMenu(anchor, b, s, rerender) {
  document.querySelector('.bt-assignee-menu')?.remove();
  const menu = h('<div class="bt-assignee-menu"></div>');
  const pick = async (uid) => {
    menu.remove();
    document.removeEventListener('click', onDoc, true);
    try {
      await guard(() => API.updateStep(b.project.id, s.id, { assignee_id: uid }));
    } catch {
      return;
    }
    rerender();
  };
  (b.collaborators || []).forEach((c) => {
    const name = c.name || (c.email ? c.email.split('@')[0] : '@?');
    const item = h(
      `<button class="bt-assignee-item${s.assignee_id === c.user_id ? ' is-sel' : ''}">${avatarEl(
        name
      )}<span>${esc(name)}</span></button>`
    );
    item.addEventListener('click', () => pick(c.user_id));
    menu.appendChild(item);
  });
  if (s.assignee_id) {
    const un = h('<button class="bt-assignee-item bt-assignee-clear">Unassign</button>');
    un.addEventListener('click', () => pick(null));
    menu.appendChild(un);
  }
  const r = anchor.getBoundingClientRect();
  menu.style.top = window.scrollY + r.bottom + 4 + 'px';
  menu.style.left = Math.max(8, window.scrollX + r.right - 190) + 'px';
  document.body.appendChild(menu);
  const onDoc = (e) => {
    if (!menu.contains(e.target) && e.target !== anchor) {
      menu.remove();
      document.removeEventListener('click', onDoc, true);
    }
  };
  setTimeout(() => document.addEventListener('click', onDoc, true), 0);
}

function openProfile(handle) {
  if (!handle) return;
  if (!['profile', 'profile-edit', 'discover'].includes(state.view))
    state.viewBeforeProfile = state.view;
  state.view = 'profile';
  state.profileHandle = handle;
  state.project = null;
  render();
}
function openDiscover(slug) {
  if (!['profile', 'discover'].includes(state.view)) state.viewBeforeProfile = state.view;
  state.view = 'discover';
  state.discoverSlug = slug;
  render();
}
function openFollowList(handle, rel) {
  if (!['profile', 'follows', 'discover'].includes(state.view))
    state.viewBeforeProfile = state.view;
  state.view = 'follows';
  state.followListHandle = handle;
  state.followListRel = rel; // 'followers' | 'following'
  render();
}

const myHandle = () => (state.me && state.me.user && state.me.user.handle) || null;

// A self-managing Follow / Following toggle button.
function followToggleBtn(handle, following) {
  const btn = h(
    `<button class="btn-sm bt-follow-btn${
      following ? ' is-following' : ''
    }">${following ? 'Following' : 'Follow'}</button>`
  );
  let busy = false;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (busy) return;
    busy = true;
    const next = !btn.classList.contains('is-following');
    try {
      await (next ? API.follow(handle) : API.unfollow(handle));
    } catch (ex) {
      toast(ex.message || 'Could not update follow');
      busy = false;
      return;
    }
    btn.classList.toggle('is-following', next);
    btn.textContent = next ? 'Following' : 'Follow';
    btn.dispatchEvent(new CustomEvent('followchange', { detail: { following: next }, bubbles: true }));
    busy = false;
  });
  return btn;
}

// Tappable person row — discovery, People search, follower/following lists.
// opts.follow adds a Follow toggle (skipped for the caller's own row).
function personRow(u, opts = {}) {
  const name = u.display_name || u.name || '@' + u.handle;
  const tap = h(`
    <button class="bt-person">
      ${avatarEl(u.display_name || u.name || u.handle)}
      <span class="bt-person-main">
        <span class="bt-person-name">${esc(name)}${
          u.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
        }</span>
        <span class="bt-person-sub">@${esc(u.handle)}</span>
      </span>
    </button>
  `);
  tap.addEventListener('click', () => openProfile(u.handle));
  if (opts.follow && u.handle !== myHandle()) {
    const wrap = h('<div class="bt-person-wrap"></div>');
    wrap.append(tap, followToggleBtn(u.handle, !!u.is_following));
    return wrap;
  }
  return tap;
}

async function renderProfile(app) {
  app.replaceChildren();
  const back = state.viewBeforeProfile || 'home';
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-prof-back">${icon('back', 16)} Back</button></div>
        <div id="bt-prof-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-prof-back', 'click', () => {
    state.view = back;
    render();
  });
  app.appendChild(el);

  let data;
  try {
    data = await guard(() => API.getProfile(state.profileHandle));
  } catch {
    el.querySelector('#bt-prof-body').replaceChildren(
      h('<div class="empty">Profile not found.</div>')
    );
    return;
  }
  const p = data.profile;
  const name = p.display_name || '@' + p.handle;
  const body = el.querySelector('#bt-prof-body');
  body.replaceChildren();

  body.appendChild(
    h(`
    <div class="bt-prof-head">
      ${avatarEl(p.display_name || p.name || p.handle, 'bt-avatar-lg')}
      <div class="bt-prof-id">
        <h1 class="detail-title">${esc(name)}</h1>
        <div class="bt-prof-handle">@${esc(p.handle)}${
          p.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
        }${p.is_admin ? ' <span class="bt-admin-tag">Admin</span>' : ''}${
          p.follows_you && !p.is_self ? ' <span class="bt-follows-you">Follows you</span>' : ''
        }</div>
        ${p.pronouns ? `<div class="bt-prof-pronouns">${esc(p.pronouns)}</div>` : ''}
      </div>
    </div>
  `)
  );

  const counts = h(`
    <div class="bt-prof-counts">
      <button data-rel="followers"><b>${p.follower_count || 0}</b> ${
        (p.follower_count || 0) === 1 ? 'follower' : 'followers'
      }</button>
      <button data-rel="following"><b>${p.following_count || 0}</b> following</button>
    </div>
  `);
  on(counts, '[data-rel]', 'click', (e) =>
    openFollowList(p.handle, e.currentTarget.dataset.rel)
  );
  body.appendChild(counts);

  const actions = h('<div class="bt-prof-actions"></div>');
  if (p.is_self) {
    const editBtn = h(
      `<button class="btn-sm btn-sm-ghost" id="bt-prof-edit">${icon('edit', 16)} Edit profile</button>`
    );
    editBtn.addEventListener('click', () => {
      state.view = 'profile-edit';
      render();
    });
    actions.appendChild(editBtn);
  } else {
    const followBtn = followToggleBtn(p.handle, p.is_following);
    followBtn.addEventListener('followchange', (e) => {
      const n = counts.querySelector('[data-rel="followers"] b');
      n.textContent = String(
        Math.max(0, parseInt(n.textContent, 10) + (e.detail.following ? 1 : -1))
      );
    });
    actions.appendChild(followBtn);

    const blockBtn = h(`<button class="btn-sm btn-sm-ghost bt-prof-block">Block</button>`);
    blockBtn.addEventListener('click', async () => {
      const ok = await btConfirm(
        `Block @${p.handle}? You won't see each other in search, discovery, or profiles, and any follow between you is removed. You can undo this in Settings.`,
        { danger: true, ok: 'Block' }
      );
      if (!ok) return;
      try {
        await API.block(p.handle);
      } catch (ex) {
        toast(ex.message || 'Could not block');
        return;
      }
      toast(`Blocked @${p.handle}`);
      state.view = back;
      render();
    });
    actions.appendChild(blockBtn);

    const repBtn = h('<button class="btn-sm btn-sm-ghost">Report</button>');
    repBtn.addEventListener('click', () => openReportModal('profile', p.handle));
    actions.appendChild(repBtn);
  }
  body.appendChild(actions);

  if (p.bio) {
    const sec = h(
      '<div class="sp-section"><div class="sp-label">About</div><div class="bt-prof-bio"></div></div>'
    );
    sec.querySelector('.bt-prof-bio').textContent = p.bio;
    body.appendChild(sec);
  }

  if (p.interests && p.interests.length) {
    const sec = h(
      '<div class="sp-section"><div class="sp-label">Interests</div><div class="bt-chips"></div></div>'
    );
    const chips = sec.querySelector('.bt-chips');
    p.interests.forEach((t) => {
      const c = h(`<button class="bt-chip">${esc(t.label)}</button>`);
      c.addEventListener('click', () => openDiscover(t.slug));
      chips.appendChild(c);
    });
    body.appendChild(sec);
  }

  if (p.links && p.links.length) {
    const sec = h(
      '<div class="sp-section"><div class="sp-label">Links</div><div class="bt-prof-links"></div></div>'
    );
    const wrap = sec.querySelector('.bt-prof-links');
    p.links.forEach((l) => {
      const [, label, ic] = platformMeta(l.platform);
      const text = l.platform === 'other' || l.platform === 'website' ? linkHost(l.value) : label;
      wrap.appendChild(
        h(`
        <a class="bt-prof-link" href="${esc(l.value)}" target="_blank" rel="me nofollow noopener">
          ${icon(ic, 18)}<span>${esc(text)}</span>
        </a>
      `)
      );
    });
    body.appendChild(sec);
  }

  if (!p.bio && !(p.interests || []).length && !(p.links || []).length) {
    body.appendChild(
      h(
        `<div class="empty">${
          p.is_self ? 'Your profile is empty. Add a bio, interests, or links.' : 'Nothing here yet.'
        }</div>`
      )
    );
  }
}

async function renderProfileEdit(app) {
  app.replaceChildren();
  const myHandle = state.me.user.handle;
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-pe-back">${icon('back', 16)} Back</button></div>
        <h1 class="detail-title">Edit profile</h1>
        <div id="bt-pe-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-pe-back', 'click', () => openProfile(myHandle));
  app.appendChild(el);

  let data;
  try {
    data = await guard(() => API.getProfile(myHandle));
  } catch {
    el.querySelector('#bt-pe-body').replaceChildren(
      h('<div class="empty">Could not load your profile.</div>')
    );
    return;
  }
  const p = data.profile;
  const bodyEl = el.querySelector('#bt-pe-body');
  bodyEl.replaceChildren();

  const form = h(`
    <div>
      <div class="sp-field">
        <div class="sp-field-label">Display name</div>
        <input class="sp-input" id="bt-pe-dname" maxlength="50" value="${esc(p.display_name || '')}"
          placeholder="Shown instead of your handle" />
      </div>
      <div class="sp-field">
        <div class="sp-field-label">Pronouns</div>
        <input class="sp-input" id="bt-pe-pronouns" maxlength="40" value="${esc(p.pronouns || '')}"
          placeholder="e.g. she/her" />
      </div>
      <div class="sp-field">
        <div class="sp-field-label">About <span class="bt-count" id="bt-pe-biocount"></span></div>
        <textarea class="sp-input bt-textarea" id="bt-pe-bio" maxlength="500" rows="4"
          placeholder="A few lines about you and what you make.">${esc(p.bio || '')}</textarea>
      </div>
      <div class="sp-field">
        <div class="sp-field-label">Interests</div>
        <div id="bt-pe-interests"></div>
      </div>
      <div class="sp-field">
        <div class="sp-field-label">Links</div>
        <div id="bt-pe-links"></div>
      </div>
      <div class="bt-pe-actions">
        <button class="btn-sm btn-sm-sage" id="bt-pe-save">Save</button>
        <button class="btn-sm btn-sm-ghost" id="bt-pe-cancel">Cancel</button>
      </div>
    </div>
  `);
  bodyEl.appendChild(form);

  const bio = form.querySelector('#bt-pe-bio');
  const bioCount = form.querySelector('#bt-pe-biocount');
  const updCount = () => (bioCount.textContent = `${bio.value.length}/500`);
  bio.addEventListener('input', updCount);
  updCount();

  const interests = interestEditor(p.interests || []);
  form.querySelector('#bt-pe-interests').appendChild(interests.el);
  const links = linksEditor(p.links || []);
  form.querySelector('#bt-pe-links').appendChild(links.el);

  on(form, '#bt-pe-cancel', 'click', () => openProfile(myHandle));
  on(form, '#bt-pe-save', 'click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const dn = form.querySelector('#bt-pe-dname').value.trim();
      await guard(() =>
        API.updateProfile({
          display_name: dn || null,
          bio: bio.value.trim() || null,
          pronouns: form.querySelector('#bt-pe-pronouns').value.trim() || null,
        })
      );
      await guard(() => API.putInterests(interests.values()));
      await guard(() => API.putLinks(links.values()));
      state.me.user.display_name = dn || null;
      toast('Profile saved');
      openProfile(myHandle);
    } catch {
      btn.disabled = false;
    }
  });
}

// Removable-chip interest editor with server-backed autocomplete.
// Returns { el, values() -> [label] }.
function interestEditor(initial) {
  const values = (initial || []).map((t) => t.label);
  const el = h(`
    <div class="bt-tag-editor">
      <div class="bt-chips" id="bt-tag-chips"></div>
      <div class="bt-tag-inputwrap">
        <input class="sp-input" id="bt-tag-input" maxlength="${MAX_INTEREST_LABEL}" autocomplete="off"
          placeholder="Add an interest, press Enter" />
        <div class="bt-tag-suggest" id="bt-tag-suggest" hidden></div>
      </div>
      <div class="sp-row-sub" id="bt-tag-hint"></div>
    </div>
  `);
  const chipsEl = el.querySelector('#bt-tag-chips');
  const input = el.querySelector('#bt-tag-input');
  const suggest = el.querySelector('#bt-tag-suggest');
  const hint = el.querySelector('#bt-tag-hint');

  const hideSuggest = () => {
    suggest.hidden = true;
    suggest.replaceChildren();
  };
  const renderChips = () => {
    chipsEl.replaceChildren();
    values.forEach((label, i) => {
      const c = h(
        `<span class="bt-chip bt-chip-rm">${esc(label)}<button aria-label="Remove">${icon(
          'close',
          14
        )}</button></span>`
      );
      c.querySelector('button').addEventListener('click', () => {
        values.splice(i, 1);
        renderChips();
      });
      chipsEl.appendChild(c);
    });
    hint.textContent = `${values.length}/${MAX_INTERESTS}`;
    input.disabled = values.length >= MAX_INTERESTS;
  };
  const add = (label) => {
    const clean = String(label || '').trim().slice(0, MAX_INTEREST_LABEL);
    const slug = slugifyInterest(clean);
    input.value = '';
    hideSuggest();
    if (!clean || !slug || values.length >= MAX_INTERESTS) return;
    if (values.some((v) => slugifyInterest(v) === slug)) return;
    values.push(clean);
    renderChips();
  };

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 1) return hideSuggest();
    timer = setTimeout(async () => {
      let r;
      try {
        r = await API.suggestInterests(q);
      } catch {
        return;
      }
      const tags = (r.tags || []).filter(
        (t) => !values.some((v) => slugifyInterest(v) === t.slug)
      );
      if (!tags.length) return hideSuggest();
      suggest.replaceChildren();
      tags.forEach((t) => {
        const b = h(
          `<button class="bt-tag-suggest-item">${esc(t.label)} <span>${t.usage_count}</span></button>`
        );
        b.addEventListener('click', () => {
          add(t.label);
          input.focus();
        });
        suggest.appendChild(b);
      });
      suggest.hidden = false;
    }, 200);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add(input.value);
    } else if (e.key === 'Backspace' && !input.value && values.length) {
      values.pop();
      renderChips();
    }
  });
  input.addEventListener('blur', () => setTimeout(hideSuggest, 150));

  renderChips();
  return { el, values: () => values.slice() };
}

// Platform-select + URL rows. Returns { el, values() -> [{platform, value}] }.
function linksEditor(initial) {
  const rows = (initial || []).map((l) => ({
    platform: l.platform || 'website',
    value: l.value || '',
  }));
  if (!rows.length) rows.push({ platform: 'website', value: '' });
  const el = h('<div class="bt-links-editor"></div>');
  const list = h('<div></div>');
  const addBtn = h(
    `<button class="btn-sm btn-sm-ghost bt-links-add" id="bt-links-add">${icon('plus', 14)} Add link</button>`
  );
  el.append(list, addBtn);

  const renderRows = () => {
    list.replaceChildren();
    rows.forEach((r, i) => {
      const row = h(`
        <div class="bt-link-row">
          <select class="sp-input bt-link-platform">
            ${LINK_PLATFORMS.map(
              ([v, label]) =>
                `<option value="${v}"${r.platform === v ? ' selected' : ''}>${label}</option>`
            ).join('')}
          </select>
          <input class="sp-input bt-link-url" type="url" inputmode="url" placeholder="https://…"
            value="${esc(r.value)}" />
          <button class="bt-link-rm" aria-label="Remove link">${icon('close', 16)}</button>
        </div>
      `);
      row.querySelector('.bt-link-platform').addEventListener('change', (e) => {
        r.platform = e.target.value;
      });
      row.querySelector('.bt-link-url').addEventListener('input', (e) => {
        r.value = e.target.value;
      });
      row.querySelector('.bt-link-rm').addEventListener('click', () => {
        rows.splice(i, 1);
        if (!rows.length) rows.push({ platform: 'website', value: '' });
        renderRows();
      });
      list.appendChild(row);
    });
    addBtn.disabled = rows.length >= MAX_LINKS;
  };
  addBtn.addEventListener('click', () => {
    if (rows.length >= MAX_LINKS) return;
    rows.push({ platform: 'website', value: '' });
    renderRows();
  });

  renderRows();
  return {
    el,
    values: () =>
      rows.map((r) => ({ platform: r.platform, value: r.value.trim() })).filter((r) => r.value),
  };
}

async function renderDiscover(app) {
  app.replaceChildren();
  const back = state.viewBeforeProfile || 'home';
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-disc-back">${icon('back', 16)} Back</button></div>
        <div id="bt-disc-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-disc-back', 'click', () => {
    state.view = back;
    render();
  });
  app.appendChild(el);

  const body = el.querySelector('#bt-disc-body');
  let cursor = null;
  let first = true;
  let listWrap;

  const loadMore = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    let r;
    try {
      r = await guard(() => API.discover(state.discoverSlug, cursor));
    } catch {
      if (first) body.replaceChildren(h('<div class="empty">Interest not found.</div>'));
      else if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      body.replaceChildren();
      body.appendChild(h(`<h1 class="detail-title">${esc(r.tag.label)}</h1>`));
      body.appendChild(
        h(
          `<div class="sp-row-sub" style="padding:0 0 10px">${r.tag.usage_count} ${
            r.tag.usage_count === 1 ? 'person' : 'people'
          }</div>`
        )
      );
      listWrap = h('<div class="bt-person-list"></div>');
      body.appendChild(listWrap);
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    (r.users || []).forEach((u) => listWrap.appendChild(personRow(u)));
    if (!listWrap.children.length) {
      listWrap.appendChild(h('<div class="empty">No one else yet.</div>'));
    }
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadMore(b));
      body.appendChild(b);
    }
  };

  loadMore(null);
}

// ── Follower / following list ────────────────────────────────────────────
async function renderFollowList(app) {
  app.replaceChildren();
  const handle = state.followListHandle;
  const rel = state.followListRel === 'followers' ? 'followers' : 'following';
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-fl-back">${icon('back', 16)} Back</button></div>
        <div id="bt-fl-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-fl-back', 'click', () => openProfile(handle));
  app.appendChild(el);

  const body = el.querySelector('#bt-fl-body');
  let cursor = null;
  let first = true;
  let listWrap;

  const loadMore = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    let r;
    try {
      r = await guard(() => API.followsList(handle, rel, cursor));
    } catch {
      if (first) body.replaceChildren(h('<div class="empty">Not found.</div>'));
      else if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      body.replaceChildren();
      body.appendChild(
        h(
          `<h1 class="detail-title">${rel === 'followers' ? 'Followers' : 'Following'}</h1>`
        )
      );
      body.appendChild(
        h(
          `<div class="sp-row-sub" style="padding:0 0 10px">@${esc(
            (r.profile && r.profile.handle) || handle
          )}</div>`
        )
      );
      listWrap = h('<div class="bt-person-list"></div>');
      body.appendChild(listWrap);
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    (r.users || []).forEach((u) => listWrap.appendChild(personRow(u, { follow: true })));
    if (!listWrap.children.length) {
      listWrap.appendChild(
        h(
          `<div class="empty">${
            rel === 'followers' ? 'No followers yet.' : 'Not following anyone yet.'
          }</div>`
        )
      );
    }
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadMore(b));
      body.appendChild(b);
    }
  };

  loadMore(null);
}

// ── Blocked accounts (Settings) ──────────────────────────────────────────
async function renderBlocked(app) {
  app.replaceChildren();
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-bl-back">${icon('back', 16)} Back</button></div>
        <h1 class="detail-title">Blocked accounts</h1>
        <div id="bt-bl-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-bl-back', 'click', () => {
    state.view = 'settings';
    render();
  });
  app.appendChild(el);

  const body = el.querySelector('#bt-bl-body');
  let data;
  try {
    data = await guard(() => API.listBlocks());
  } catch {
    body.replaceChildren(h('<div class="empty">Could not load your block list.</div>'));
    return;
  }
  const fill = (blocks) => {
    body.replaceChildren();
    if (!blocks.length) {
      body.appendChild(h('<div class="empty">You haven’t blocked anyone.</div>'));
      return;
    }
    blocks.forEach((u) => {
      const row = h(`
        <div class="sp-row">
          <div class="sp-row-left">
            ${avatarEl(u.display_name || u.name || u.handle)}
            <div>${esc(u.display_name || u.name || '@' + u.handle)}<div class="sp-row-sub">@${esc(
              u.handle
            )}</div></div>
          </div>
          <button class="btn-sm btn-sm-ghost" data-unblock>Unblock</button>
        </div>
      `);
      row.querySelector('[data-unblock]').addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await API.unblock(u.handle);
        } catch (ex) {
          toast(ex.message || 'Could not unblock');
          e.currentTarget.disabled = false;
          return;
        }
        data.blocks = data.blocks.filter((b) => b.handle !== u.handle);
        fill(data.blocks);
        toast(`Unblocked @${u.handle}`);
      });
      body.appendChild(row);
    });
  };
  fill(data.blocks || []);
}

// ── Admin panel ─────────────────────────────────────────────────────────
const ADMIN_TABS = [
  ['overview', 'Overview'],
  ['reports', 'Reports'],
  ['users', 'Users'],
  ['listings', 'Listings'],
  ['tags', 'Tags'],
  ['anonymous', 'Anonymous'],
  ['audit', 'Audit'],
];

async function renderAdmin(app) {
  app.replaceChildren();
  if (!(state.me && state.me.user && state.me.user.is_admin)) {
    state.view = 'settings';
    render();
    return;
  }
  if (!ADMIN_TABS.some(([t]) => t === state.adminTab)) state.adminTab = 'overview';
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-adm-back">${icon('back', 16)} Back</button></div>
        <h1 class="detail-title">Admin</h1>
        <div class="bt-seg" id="bt-adm-tabs" style="margin:4px 20px 12px">
          ${ADMIN_TABS.map(
            ([t, l]) =>
              `<button type="button" data-atab="${t}" class="bt-seg-btn${
                state.adminTab === t ? ' is-sel' : ''
              }">${l}</button>`
          ).join('')}
        </div>
        <div id="bt-adm-panel"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-adm-back', 'click', () => {
    state.view = 'settings';
    render();
  });
  on(el, '#bt-adm-tabs [data-atab]', 'click', (e) => {
    state.adminTab = e.currentTarget.dataset.atab;
    render();
  });
  app.appendChild(el);

  const host = el.querySelector('#bt-adm-panel');
  if (state.adminTab === 'overview') adminOverviewSection(host);
  else if (state.adminTab === 'reports') adminReportsSection(host);
  else if (state.adminTab === 'users') adminUsersSection(host);
  else if (state.adminTab === 'listings') adminListingsSection(host);
  else if (state.adminTab === 'anonymous') adminAnonymousSection(host);
  else if (state.adminTab === 'audit') adminAuditSection(host);
  else adminTagsSection(host);
}

// ── Admin: overview ──────────────────────────────────────────────────────
async function adminOverviewSection(host) {
  host.replaceChildren(h('<div class="empty">Loading…</div>'));
  let r;
  try {
    r = await guard(() => API.adminStats());
  } catch {
    return;
  }
  const s = r.stats;
  // Each tile is a shortcut into the tab/filter that explains its number.
  const TILES = [
    [s.reports_open, 'Open reports', 'reports', { repFilter: 'open' }],
    [s.signups_7d, 'Signups, 7d', 'users', { adminUserFilter: '', adminUserQ: '' }],
    [s.mod_actions_7d, 'Mod actions, 7d', 'audit', { adminAuditGroup: '' }],
    [s.users_total, 'Total users', 'users', { adminUserFilter: '', adminUserQ: '' }],
    [s.users_anonymous, 'Unclaimed accounts', 'anonymous', { adminAnonQ: '' }],
    [s.users_supporter, 'Supporters', 'users', { adminUserFilter: 'supporter', adminUserQ: '' }],
    [s.listings_open, 'Listings open', 'listings', { adminListingStatus: 'open', adminListingQ: '' }],
    [
      s.listings_closed,
      'Listings closed',
      'listings',
      { adminListingStatus: 'closed', adminListingQ: '' },
    ],
    [
      s.listings_archived,
      'Listings archived',
      'listings',
      { adminListingStatus: 'archived', adminListingQ: '' },
    ],
    [
      s.users_board_blocked,
      'Board-blocked',
      'users',
      { adminUserFilter: 'board_blocked', adminUserQ: '' },
    ],
    [s.users_disabled, 'Disabled accounts', 'users', { adminUserFilter: 'disabled', adminUserQ: '' }],
    [s.users_admin, 'Admins', 'users', { adminUserFilter: 'admin', adminUserQ: '' }],
  ];
  const el = h(`
    <div>
      <div class="bt-adm-stats">
        ${TILES.map(
          ([n, label], i) => `
          <div class="bt-adm-stat bt-adm-stat-link" data-tile="${i}">
            <div class="bt-adm-stat-n">${n}</div>
            <div class="bt-adm-stat-l">${esc(label)}</div>
          </div>`
        ).join('')}
      </div>
    </div>
  `);
  on(el, '[data-tile]', 'click', (e) => {
    const [, , tab, patch] = TILES[Number(e.currentTarget.dataset.tile)];
    Object.assign(state, patch);
    state.adminTab = tab;
    render();
  });
  host.replaceChildren(el);
}

// ── Admin: anonymous (unclaimed) accounts ───────────────────────────────
function adminAnonymousSection(host) {
  host.replaceChildren(
    h(`
    <div>
      <div class="sp-row-sub" style="padding:0 20px 10px">
        Never claimed an email. Purging removes their account and any solo
        project with it — this cannot be undone.
      </div>
      <div class="bt-adm-actions" style="padding:0 20px 12px">
        <input class="sp-input" id="bt-an-days" type="number" min="1" value="30" style="width:70px" />
        <button class="btn-sm btn-sm-ghost" id="bt-an-purge">Purge older than N days</button>
      </div>
      <div class="sp-field">
        <input class="sp-input" id="bt-an-q" autocomplete="off" placeholder="Search project title…" value="${esc(
          state.adminAnonQ || ''
        )}" />
      </div>
      <div id="bt-an-list"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const listEl = host.querySelector('#bt-an-list');
  const qInput = host.querySelector('#bt-an-q');
  let cursor = null;
  let first = true;

  const load = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      listEl.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() => API.adminAnonymous(cursor, state.adminAnonQ));
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      listEl.replaceChildren();
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!r.users.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">No unclaimed accounts match.</div>'));
    }
    r.users.forEach((u) => {
      const row = h(`
        <div class="sp-row">
          <div class="sp-row-left"><div>${esc(u.project_titles || '(no project)')}<div class="sp-row-sub">started ${esc(
            timeAgo(u.created_at)
          )}</div></div></div>
          <div class="bt-adm-actions">
            <button class="btn-sm btn-danger" data-del>Delete</button>
          </div>
        </div>
      `);
      row.querySelector('[data-del]').addEventListener('click', async () => {
        if (
          !(await btConfirm(
            `Delete this unclaimed account${u.project_titles ? ` and “${u.project_titles}”` : ''}?`,
            { danger: true, ok: 'Delete' }
          ))
        )
          return;
        try {
          await API.adminDeleteAnonymous(u.id);
        } catch (ex) {
          toast(ex.message || 'Could not delete');
          return;
        }
        toast('Deleted');
        load();
      });
      listEl.appendChild(row);
    });
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => load(b));
      listEl.appendChild(b);
    }
  };

  host.querySelector('#bt-an-purge').addEventListener('click', async () => {
    const days = Number(host.querySelector('#bt-an-days').value);
    if (!Number.isFinite(days) || days < 1) {
      toast('Enter a number of days');
      return;
    }
    if (
      !(await btConfirm(`Purge every unclaimed account older than ${days} days?`, {
        danger: true,
        ok: 'Purge',
      }))
    )
      return;
    let r;
    try {
      r = await guard(() => API.adminPurgeAnonymous(days));
    } catch {
      return;
    }
    toast(
      `Purged ${r.purged}${r.skipped ? `, skipped ${r.skipped}` : ''}${
        r.remaining ? ' — more remain, run again' : ''
      }`
    );
    load();
  });
  let timer;
  qInput.addEventListener('input', () => {
    state.adminAnonQ = qInput.value.trim();
    clearTimeout(timer);
    timer = setTimeout(() => load(), 250);
  });

  load();
}

// ── Admin: reports queue ────────────────────────────────────────────────
async function adminReportsSection(host) {
  host.replaceChildren(
    h(`
    <div>
      <div class="bt-seg" id="bt-rep-filter" style="margin-bottom:12px">
        ${[['open', 'Open'], ['actioned', 'Actioned'], ['dismissed', 'Dismissed'], ['all', 'All']]
          .map(
            ([v, l]) =>
              `<button type="button" data-rf="${v}" class="bt-seg-btn${
                (state.repFilter || 'open') === v ? ' is-sel' : ''
              }">${l}</button>`
          )
          .join('')}
      </div>
      <div id="bt-rep-list"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const listEl = host.querySelector('#bt-rep-list');
  let cursor = null;
  let first = true;

  const load = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      listEl.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() => API.adminReports(state.repFilter || 'open', cursor));
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      listEl.replaceChildren();
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!r.reports.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">Nothing here.</div>'));
    }
    r.reports.forEach((rep) => listEl.appendChild(reportCard(rep, () => load())));
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => load(b));
      listEl.appendChild(b);
    }
  };
  on(host, '#bt-rep-filter [data-rf]', 'click', (e) => {
    state.repFilter = e.currentTarget.dataset.rf;
    host
      .querySelectorAll('#bt-rep-filter [data-rf]')
      .forEach((b) => b.classList.toggle('is-sel', b.dataset.rf === state.repFilter));
    load();
  });
  load();
}

function reportCard(rep, reload) {
  const t = rep.target || {};
  const authorName = t.author ? ownerName(t.author) : null;
  const card = h(`
    <div class="bt-rep-card">
      <div class="bt-rep-top">
        <span class="bt-rep-cat">${esc(rep.category)}</span>
        <span class="bt-rep-time">${esc(timeAgo(rep.created_at))}</span>
      </div>
      <div class="bt-rep-target">
        <b>${esc(rep.target_type)}</b>${
          t.exists ? ` — ${esc((t.preview || '').slice(0, 120))}` : ' — <i>already removed</i>'
        }${authorName ? ` · by ${esc(authorName)}` : ''}
      </div>
      ${rep.detail ? `<div class="bt-rep-detail"></div>` : ''}
      <div class="bt-rep-meta">reported by ${
        rep.reporter ? esc(ownerName(rep.reporter)) : '<i>deleted user</i>'
      }${
        rep.status !== 'open'
          ? ` · <b>${esc(rep.status)}</b>${
              rep.resolved_by ? ' by ' + esc(ownerName(rep.resolved_by)) : ''
            }${rep.resolution_note ? ' — ' + esc(rep.resolution_note) : ''}`
          : ''
      }</div>
      <div class="bt-rep-actions"></div>
    </div>
  `);
  if (rep.detail) card.querySelector('.bt-rep-detail').textContent = rep.detail;
  const actions = card.querySelector('.bt-rep-actions');

  const openTarget = () => {
    if (rep.target_type === 'profile' && t.author) openProfile(t.author.handle);
    else if (rep.target_type === 'listing') openListing(rep.target_id);
    else if (rep.target_type === 'comment' && t.listing_id) openListing(t.listing_id);
  };
  if (t.exists) {
    const view = h('<button class="btn-sm btn-sm-ghost">Open target</button>');
    view.addEventListener('click', openTarget);
    actions.appendChild(view);
  }

  if (rep.status === 'open') {
    if (t.exists && (rep.target_type === 'listing' || rep.target_type === 'comment')) {
      const rm = h('<button class="btn-sm btn-danger">Remove content</button>');
      rm.addEventListener('click', async () => {
        if (!(await btConfirm('Remove the reported content and mark this report actioned?', { danger: true, ok: 'Remove' })))
          return;
        const note = await btPrompt('Resolution note (optional)', '');
        if (note === null) return;
        try {
          if (rep.target_type === 'listing') await API.deleteListing(rep.target_id);
          else await API.deleteListingComment(t.listing_id, rep.target_id);
          await API.resolveReport(rep.id, { status: 'actioned', note, removed: true });
        } catch (ex) {
          toast(ex.message || 'Could not remove');
          return;
        }
        toast('Content removed');
        reload();
      });
      actions.appendChild(rm);
    }
    if (authorName && t.author) {
      const blk = h(
        `<button class="btn-sm btn-sm-ghost">${t.board_blocked ? 'Unblock board' : 'Board block'} author</button>`
      );
      blk.addEventListener('click', () =>
        sanctionFromReport(t.author.handle, t.board_blocked ? 'board_unblock' : 'board_block', rep.id, reload)
      );
      const dis = h(
        `<button class="btn-sm btn-sm-ghost">${t.disabled ? 'Enable' : 'Disable'} author</button>`
      );
      dis.addEventListener('click', () =>
        sanctionFromReport(t.author.handle, t.disabled ? 'enable' : 'disable', rep.id, reload)
      );
      actions.append(blk, dis);
    }
    const dismiss = h('<button class="btn-sm btn-sm-ghost">Dismiss</button>');
    dismiss.addEventListener('click', async () => {
      const note = await btPrompt('Why dismiss? (optional)', '');
      if (note === null) return;
      try {
        await API.resolveReport(rep.id, { status: 'dismissed', note });
      } catch (ex) {
        toast(ex.message || 'Could not dismiss');
        return;
      }
      toast('Dismissed');
      reload();
    });
    actions.appendChild(dismiss);
  }
  return card;
}

async function sanctionFromReport(handle, action, reportId, reload) {
  const verb = { board_block: 'Board block', board_unblock: 'Lift board block', disable: 'Disable', enable: 'Enable' }[action];
  if (!(await btConfirm(`${verb} @${handle}?`, { danger: action === 'disable' || action === 'board_block' })))
    return;
  const note = await btPrompt('Note (optional)', '');
  if (note === null) return;
  try {
    await API.sanctionUser(handle, { action, note, reportId });
  } catch (ex) {
    toast(ex.message || 'Could not apply');
    return;
  }
  toast(`${verb} — done`);
  reload();
}

// Manual Supporter grant/revoke — the stand-in for billing until a payment
// processor is wired up (docs/social-plan.md "Supporter tier").
async function setPlanFromAdmin(handle, plan, reload) {
  const verb = plan === 'supporter' ? 'Grant Supporter' : 'Revoke Supporter';
  if (!(await btConfirm(`${verb} for @${handle}?`))) return;
  const note = await btPrompt('Note (optional)', '');
  if (note === null) return;
  try {
    await API.setUserPlan(handle, { plan, note });
  } catch (ex) {
    toast(ex.message || 'Could not apply');
    return;
  }
  toast(`${verb} — done`);
  reload();
}

// ── Admin: users ───────────────────────────────────────────────────────
const ADMIN_USER_FILTERS = [
  ['', 'All'],
  ['admin', 'Admins'],
  ['supporter', 'Supporters'],
  ['board_blocked', 'Board-blocked'],
  ['disabled', 'Disabled'],
];

function adminUserListRow(u, onOpen) {
  const name = u.display_name || u.name || (u.handle ? '@' + u.handle : '(no handle)');
  const tags = [];
  if (u.is_admin) tags.push(['Admin', 'bt-admin-tag']);
  if (u.plan === 'supporter') tags.push(['Supporter', 'bt-au-tag']);
  if (u.board_blocked_at) tags.push(['Board-blocked', 'bt-au-tag is-warn']);
  if (u.disabled_at) tags.push(['Disabled', 'bt-au-tag is-danger']);
  const row = h(`
    <div class="sp-row${u.handle ? ' bt-au-row-clickable' : ''}">
      <div class="sp-row-left">
        <div>${esc(name)}${tags.map(([t, cls]) => ` <span class="${cls}">${esc(t)}</span>`).join('')}
          <div class="sp-row-sub">${u.handle ? '@' + esc(u.handle) + ' · ' : ''}${esc(
            u.email || 'no email'
          )} · joined ${esc(fmtDate((u.created_at || '').slice(0, 10)))}</div>
        </div>
      </div>
    </div>
  `);
  if (u.handle) row.addEventListener('click', () => onOpen(u.handle));
  return row;
}

function adminUsersSection(host) {
  host.replaceChildren(
    h(`
    <div>
      <div class="bt-seg" id="bt-au-filter" style="margin-bottom:12px">
        ${ADMIN_USER_FILTERS.map(
          ([v, l]) =>
            `<button type="button" data-auf="${v}" class="bt-seg-btn${
              (state.adminUserFilter || '') === v ? ' is-sel' : ''
            }">${l}</button>`
        ).join('')}
      </div>
      <div class="sp-field">
        <input class="sp-input" id="bt-au-q" autocomplete="off" placeholder="Search handle, name, or email…" value="${esc(
          state.adminUserQ || ''
        )}" />
      </div>
      <div id="bt-au-body"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const body = host.querySelector('#bt-au-body');
  const qInput = host.querySelector('#bt-au-q');
  let cursor = null;
  let first = true;
  let listEl;

  const showDetail = async (handle) => {
    body.replaceChildren(h('<div class="empty">Loading…</div>'));
    let d;
    try {
      d = await guard(() => API.adminUser(handle));
    } catch (ex) {
      body.replaceChildren(h(`<div class="empty">${esc(ex.message || 'Not found')}</div>`));
      return;
    }
    body.replaceChildren();
    const back = h(
      `<button class="btn-sm btn-sm-ghost" style="margin-bottom:12px">${icon('back', 16)} Back to list</button>`
    );
    back.addEventListener('click', () => loadList());
    body.appendChild(back);
    body.appendChild(adminUserCard(d, () => showDetail(handle)));
  };

  const loadList = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      body.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() =>
        API.adminUsersList(cursor, state.adminUserFilter, state.adminUserQ)
      );
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      body.replaceChildren(h('<div id="bt-au-list"></div>'));
      listEl = body.querySelector('#bt-au-list');
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!r.users.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">No users match.</div>'));
    }
    r.users.forEach((u) => listEl.appendChild(adminUserListRow(u, showDetail)));
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadList(b));
      listEl.appendChild(b);
    }
  };

  on(host, '#bt-au-filter [data-auf]', 'click', (e) => {
    state.adminUserFilter = e.currentTarget.dataset.auf;
    host
      .querySelectorAll('#bt-au-filter [data-auf]')
      .forEach((b) => b.classList.toggle('is-sel', b.dataset.auf === state.adminUserFilter));
    loadList();
  });
  let timer;
  qInput.addEventListener('input', () => {
    state.adminUserQ = qInput.value.trim();
    clearTimeout(timer);
    timer = setTimeout(() => loadList(), 250);
  });

  if (state.adminUsersOpenHandle) {
    const handle = state.adminUsersOpenHandle;
    state.adminUsersOpenHandle = null;
    showDetail(handle);
  } else {
    loadList();
  }
}

function adminUserCard(d, reload) {
  const u = d.user;
  const c = d.counts || {};
  const card = h(`
    <div class="bt-au-card">
      <div class="bt-au-head">
        ${avatarEl(u.display_name || u.name || u.handle, 'bt-avatar-lg')}
        <div>
          <div class="bt-au-name">${esc(u.display_name || '@' + u.handle)}${
            u.is_admin ? ' <span class="bt-admin-tag">Admin</span>' : ''
          }</div>
          <div class="sp-row-sub">@${esc(u.handle)} · ${esc(u.email)} · ${esc(u.plan)} · joined ${esc(
            fmtDate((u.created_at || '').slice(0, 10))
          )}</div>
          <div class="sp-row-sub">${c.listings || 0} listings · ${c.comments || 0} comments · ${
            c.requests || 0
          } requests · ${c.reports_filed || 0} reports filed</div>
        </div>
      </div>
      <div class="bt-au-state">
        Board: <b>${u.board_blocked_at ? 'blocked' : 'ok'}</b> ·
        Account: <b>${u.disabled_at ? 'disabled' : 'active'}</b>
      </div>
      <div class="bt-au-actions"></div>
      <div class="sp-label" style="padding-left:0;margin-top:10px">Moderation history</div>
      <div class="bt-au-history"></div>
    </div>
  `);
  const acts = card.querySelector('.bt-au-actions');
  const planBtn = h(
    `<button class="btn-sm ${u.plan === 'supporter' ? 'btn-sm-ghost' : ''}">${
      u.plan === 'supporter' ? 'Revoke Supporter' : 'Grant Supporter'
    }</button>`
  );
  planBtn.addEventListener('click', () =>
    setPlanFromAdmin(u.handle, u.plan === 'supporter' ? 'free' : 'supporter', reload)
  );
  acts.appendChild(planBtn);
  if (!u.is_admin) {
    const mk = (action, label, danger) => {
      const b = h(`<button class="btn-sm ${danger ? 'btn-danger' : 'btn-sm-ghost'}">${label}</button>`);
      b.addEventListener('click', () => sanctionFromReport(u.handle, action, null, reload));
      return b;
    };
    acts.append(
      u.board_blocked_at ? mk('board_unblock', 'Lift board block') : mk('board_block', 'Board block', true),
      u.disabled_at ? mk('enable', 'Re-enable account') : mk('disable', 'Disable account', true)
    );
  } else {
    acts.appendChild(h('<div class="sp-row-sub">Admins can’t be sanctioned here.</div>'));
  }

  const hist = card.querySelector('.bt-au-history');
  if (!d.history.length) hist.appendChild(h('<div class="empty-section">None.</div>'));
  d.history.forEach((m) => {
    const row = h(
      `<div class="bt-au-hrow"><b>${esc(m.action)}</b> · ${esc(timeAgo(m.created_at))} · ${
        m.admin ? esc(ownerName(m.admin)) : 'system'
      }${m.note ? ' — <span></span>' : ''}</div>`
    );
    if (m.note) row.querySelector('span').textContent = m.note;
    hist.appendChild(row);
  });
  return card;
}

// ── Admin: listings ────────────────────────────────────────────────────
const LISTING_STATUS_FILTERS = [
  ['', 'All'],
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['archived', 'Archived'],
];

function adminListingsSection(host) {
  host.replaceChildren(
    h(`
    <div>
      <div class="bt-seg" id="bt-al-status" style="margin-bottom:12px">
        ${LISTING_STATUS_FILTERS.map(
          ([v, l]) =>
            `<button type="button" data-als="${v}" class="bt-seg-btn${
              (state.adminListingStatus || '') === v ? ' is-sel' : ''
            }">${l}</button>`
        ).join('')}
      </div>
      <div class="sp-field">
        <input class="sp-input" id="bt-al-q" autocomplete="off" placeholder="Search headline, project, or owner…" value="${esc(
          state.adminListingQ || ''
        )}" />
      </div>
      <div id="bt-al-list"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const listEl = host.querySelector('#bt-al-list');
  const qInput = host.querySelector('#bt-al-q');
  let cursor = null;
  let first = true;

  const listingRow = (l) => {
    const row = h(`
      <div class="sp-row">
        <div class="sp-row-left"><div>${esc(l.headline)}<div class="sp-row-sub">${esc(
          l.status
        )} · ${esc(ownerName(l.owner))} · ${l.comment_count} comments · ${
          l.pending_requests
        } pending</div></div></div>
        <div class="bt-adm-actions">
          <button class="btn-sm btn-sm-ghost" data-open>Open</button>
          <button class="btn-sm btn-danger" data-del>Delete</button>
        </div>
      </div>
    `);
    row.querySelector('[data-open]').addEventListener('click', () => openListing(l.id));
    row.querySelector('[data-del]').addEventListener('click', async () => {
      if (!(await btConfirm(`Delete “${l.headline}”? Comments and requests go with it.`, { danger: true, ok: 'Delete' })))
        return;
      try {
        await API.deleteListing(l.id);
      } catch (ex) {
        toast(ex.message || 'Could not delete');
        return;
      }
      toast('Listing deleted');
      load();
    });
    return row;
  };

  const load = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      listEl.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() =>
        API.adminListings(cursor, state.adminListingStatus, state.adminListingQ)
      );
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      listEl.replaceChildren();
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!r.listings.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">No listings match.</div>'));
    }
    r.listings.forEach((l) => listEl.appendChild(listingRow(l)));
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => load(b));
      listEl.appendChild(b);
    }
  };

  on(host, '#bt-al-status [data-als]', 'click', (e) => {
    state.adminListingStatus = e.currentTarget.dataset.als;
    host
      .querySelectorAll('#bt-al-status [data-als]')
      .forEach((b) => b.classList.toggle('is-sel', b.dataset.als === state.adminListingStatus));
    load();
  });
  let timer;
  qInput.addEventListener('input', () => {
    state.adminListingQ = qInput.value.trim();
    clearTimeout(timer);
    timer = setTimeout(() => load(), 250);
  });

  load();
}

// ── Admin: interest-tag tool ─────────────────────────────────────────────
function adminTagsSection(app) {
  app.replaceChildren(
    h(`
    <div>
      <div class="sp-field">
        <input class="sp-input" id="bt-adm-q" autocomplete="off" placeholder="Filter tags…" value="${esc(
          state.adminTagQ || ''
        )}" />
      </div>
      <label class="sp-row-sub" style="display:flex;align-items:center;gap:6px;padding:0 20px 10px;cursor:pointer">
        <input type="checkbox" class="bt-checkbox" id="bt-adm-unused"${
          state.adminTagUnused ? ' checked' : ''
        } /> Unused only
      </label>
      <div class="sp-row-sub" id="bt-adm-merge-state" style="padding:0 20px" hidden></div>
      <div id="bt-adm-list"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const el = app;

  const listEl = el.querySelector('#bt-adm-list');
  const qInput = el.querySelector('#bt-adm-q');
  const unusedInput = el.querySelector('#bt-adm-unused');
  const mergeState = el.querySelector('#bt-adm-merge-state');
  let mergeFrom = null; // { slug, label } armed for merge
  let cursor = null;
  let first = true;

  const setMerge = (tag) => {
    mergeFrom = tag;
    if (tag) {
      mergeState.hidden = false;
      mergeState.textContent = `Merging “${tag.label}” — pick the tag to merge it into.`;
    } else {
      mergeState.hidden = true;
    }
    listEl.querySelectorAll('.bt-adm-row').forEach((r) => {
      r.classList.toggle('is-merge-from', !!tag && r.dataset.slug === tag.slug);
    });
  };

  const tagRow = (t) => {
    const row = h(`
      <div class="sp-row bt-adm-row" data-slug="${esc(t.slug)}">
        <div class="sp-row-left">
          <div>${esc(t.label)}<div class="sp-row-sub">@${esc(t.slug)} · ${t.usage_count} ${
            t.usage_count === 1 ? 'profile' : 'profiles'
          }</div></div>
        </div>
        <div class="bt-adm-actions">
          <button class="btn-sm btn-sm-ghost" data-rename>Rename</button>
          <button class="btn-sm btn-sm-ghost" data-merge>Merge</button>
          <button class="btn-sm btn-danger" data-del>Delete</button>
        </div>
      </div>
    `);
    row.querySelector('[data-rename]').addEventListener('click', async () => {
      const next = await btPrompt('New label', t.label);
      if (next == null) return;
      const label = next.trim();
      if (!label || label === t.label) return;
      try {
        await API.adminRenameInterest(t.slug, { label });
      } catch (ex) {
        toast(ex.message || 'Rename failed');
        return;
      }
      toast('Renamed');
      load();
    });
    row.querySelector('[data-del]').addEventListener('click', async () => {
      const ok = await btConfirm(
        `Delete “${t.label}”? It’s removed from ${t.usage_count} ${
          t.usage_count === 1 ? 'profile' : 'profiles'
        }.`,
        { danger: true, ok: 'Delete' }
      );
      if (!ok) return;
      try {
        await API.adminDeleteInterest(t.slug);
      } catch (ex) {
        toast(ex.message || 'Delete failed');
        return;
      }
      if (mergeFrom && mergeFrom.slug === t.slug) setMerge(null);
      toast('Deleted');
      load();
    });
    row.querySelector('[data-merge]').addEventListener('click', async () => {
      if (!mergeFrom) {
        setMerge({ slug: t.slug, label: t.label });
        return;
      }
      if (mergeFrom.slug === t.slug) {
        setMerge(null);
        return;
      }
      const from = mergeFrom;
      const ok = await btConfirm(
        `Merge “${from.label}” into “${t.label}”? “${from.label}” is removed and everyone tagged with it becomes tagged “${t.label}”.`,
        { danger: true, ok: 'Merge' }
      );
      if (!ok) return;
      try {
        await API.adminMergeInterests(from.slug, t.slug);
      } catch (ex) {
        toast(ex.message || 'Merge failed');
        return;
      }
      setMerge(null);
      toast('Merged');
      load();
    });
    return row;
  };

  const load = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      listEl.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() => API.adminInterests(cursor, qInput.value.trim(), unusedInput.checked));
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    const tags = r.tags || [];
    if (first) {
      listEl.replaceChildren();
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!tags.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">No tags.</div>'));
    }
    tags.forEach((t) => listEl.appendChild(tagRow(t)));
    if (mergeFrom) setMerge(mergeFrom);
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => load(b));
      listEl.appendChild(b);
    }
  };

  let timer;
  qInput.addEventListener('input', () => {
    state.adminTagQ = qInput.value.trim();
    clearTimeout(timer);
    timer = setTimeout(() => load(), 200);
  });
  unusedInput.addEventListener('change', () => {
    state.adminTagUnused = unusedInput.checked;
    load();
  });
  load();
}

// ── Admin: audit log ─────────────────────────────────────────────────────
const AUDIT_VERBS = {
  board_block: 'board-blocked',
  board_unblock: 'lifted the board block on',
  disable: 'disabled',
  enable: 're-enabled',
  content_removed: 'removed content from',
  grant_supporter: 'granted Supporter to',
  revoke_supporter: 'revoked Supporter from',
};

const AUDIT_GROUPS = [
  ['', 'All'],
  ['board', 'Board'],
  ['account', 'Account'],
  ['content', 'Content'],
  ['supporter', 'Supporter'],
];

function adminAuditSection(host) {
  host.replaceChildren(
    h(`
    <div>
      <div class="bt-seg" id="bt-aud-group" style="margin-bottom:12px">
        ${AUDIT_GROUPS.map(
          ([v, l]) =>
            `<button type="button" data-audg="${v}" class="bt-seg-btn${
              (state.adminAuditGroup || '') === v ? ' is-sel' : ''
            }">${l}</button>`
        ).join('')}
      </div>
      <div id="bt-audit-list"><div class="empty">Loading…</div></div>
    </div>
  `)
  );
  const listEl = host.querySelector('#bt-audit-list');
  let cursor = null;
  let first = true;

  const openTarget = (target) => {
    if (!target.handle) return;
    state.adminUsersOpenHandle = target.handle;
    state.adminTab = 'users';
    render();
  };
  const openReport = () => {
    state.adminTab = 'reports';
    state.repFilter = 'all';
    render();
  };

  const loadMore = async (moreBtn) => {
    if (moreBtn) moreBtn.disabled = true;
    if (!moreBtn) {
      cursor = null;
      first = true;
      listEl.replaceChildren(h('<div class="empty">Loading…</div>'));
    }
    let r;
    try {
      r = await guard(() => API.adminAudit(cursor, state.adminAuditGroup));
    } catch {
      if (moreBtn) moreBtn.disabled = false;
      return;
    }
    if (first) {
      listEl.replaceChildren();
      first = false;
    }
    if (moreBtn) moreBtn.remove();
    if (!r.entries.length && !listEl.children.length) {
      listEl.appendChild(h('<div class="empty">No moderation actions match.</div>'));
    }
    r.entries.forEach((m) => {
      const row = h(`
        <div class="sp-row">
          <div class="sp-row-left">
            <div>${esc(ownerName(m.admin))} ${esc(AUDIT_VERBS[m.action] || m.action)}
              <span${m.target.handle ? ' class="bt-au-inline-link" data-target' : ''}>${esc(
                ownerName(m.target)
              )}</span>
              <div class="sp-row-sub">${esc(timeAgo(m.created_at))}${
                m.note ? ' — ' + esc(m.note) : ''
              }${m.report_id ? ' — <span class="bt-au-inline-link" data-report>from a report</span>' : ''}</div>
            </div>
          </div>
        </div>
      `);
      const t = row.querySelector('[data-target]');
      if (t) t.addEventListener('click', () => openTarget(m.target));
      const rep = row.querySelector('[data-report]');
      if (rep) rep.addEventListener('click', openReport);
      listEl.appendChild(row);
    });
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadMore(b));
      listEl.appendChild(b);
    }
  };

  on(host, '#bt-aud-group [data-audg]', 'click', (e) => {
    state.adminAuditGroup = e.currentTarget.dataset.audg;
    host
      .querySelectorAll('#bt-aud-group [data-audg]')
      .forEach((b) => b.classList.toggle('is-sel', b.dataset.audg === state.adminAuditGroup));
    loadMore();
  });

  loadMore(null);
}

// ── Board ───────────────────────────────────────────────────────────────
function openListing(id) {
  state.view = 'listing';
  state.listingId = id;
  state.project = null;
  render();
}

const ownerName = (o) => (o && (o.display_name || o.name || '@' + o.handle)) || 'someone';

function taskSummaryText(l) {
  const n = l.step_count || 0;
  if (!n) return 'No tasks yet';
  return `${n} task${n === 1 ? '' : 's'} · ${l.step_done || 0} done`;
}

function upcomingStepsEl(steps) {
  if (!steps || !steps.length) return null;
  const wrap = h('<ul class="bt-listing-steps"></ul>');
  steps.forEach((s) => {
    wrap.appendChild(
      h(
        `<li>${esc(s.title)}${
          s.due_date ? ` <span class="bt-step-due">due ${esc(fmtDate(s.due_date))}</span>` : ''
        }</li>`
      )
    );
  });
  return wrap;
}

function listingCard(l) {
  const card = h(`
    <button class="bt-listing-card">
      <div class="bt-listing-head">${esc(l.headline)}</div>
      <div class="bt-listing-meta">
        ${avatarEl(ownerName(l.owner))}
        <span>${esc(ownerName(l.owner))}${
          l.owner && l.owner.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
        } · ${esc(l.project_title)}</span>
      </div>
      <div class="bt-listing-sub">${esc(taskSummaryText(l))} · listed ${esc(
        fmtDate((l.listed_at || '').slice(0, 10))
      )}</div>
    </button>
  `);
  const steps = upcomingStepsEl(l.upcoming_steps);
  if (steps) card.appendChild(steps);
  card.addEventListener('click', () => openListing(l.id));
  return card;
}

function renderBoard(main) {
  main.replaceChildren();
  const modeBar = h(`
    <div class="bt-mode-tabs">
      <button class="bt-mode-tab${state.boardMode !== 'activity' ? ' active' : ''}" data-bmode="listings">Listings</button>
      <button class="bt-mode-tab${state.boardMode === 'activity' ? ' active' : ''}" data-bmode="activity">Activity</button>
    </div>
  `);
  const body = h('<div class="bt-board-body"></div>');
  on(modeBar, '[data-bmode]', 'click', (e) => {
    state.boardMode = e.currentTarget.dataset.bmode;
    renderBoard(main);
  });
  main.appendChild(modeBar);
  main.appendChild(body);
  if (state.boardMode === 'activity') renderBoardActivity(body);
  else renderBoardListings(body);
}

async function renderBoardListings(main) {
  main.replaceChildren(h('<div class="empty">Loading…</div>'));
  let cursor = null;
  let first = true;
  let wrap;

  const loadMore = async (btn) => {
    if (btn) btn.disabled = true;
    let r;
    try {
      r = await guard(() => API.board(cursor));
    } catch {
      if (first) main.replaceChildren(h('<div class="empty">Could not load the board.</div>'));
      else if (btn) btn.disabled = false;
      return;
    }
    if (first) {
      main.replaceChildren();
      main.appendChild(
        h(
          '<div class="bt-board-intro">Projects looking for a hand. Comment, or ask to contribute — an accepted request adds you as a viewer.</div>'
        )
      );
      wrap = h('<div class="bt-listing-list"></div>');
      main.appendChild(wrap);
      first = false;
    }
    if (btn) btn.remove();
    (r.listings || []).forEach((l) => wrap.appendChild(listingCard(l)));
    if (!wrap.children.length) {
      wrap.appendChild(h('<div class="empty">No open listings right now.</div>'));
    }
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadMore(b));
      main.appendChild(b);
    }
  };

  loadMore(null);
}

const FEED_VERB = { listing: 'listed a project', comment: 'commented on a listing' };

function feedEventEl(ev) {
  const who = ownerName(ev.actor);
  const el = h(`
    <button class="bt-feed-row${ev.from_followed ? ' is-followed' : ''}">
      <div class="bt-feed-head">
        ${avatarEl(who)}
        <span class="bt-feed-who">${esc(who)}${
          ev.actor && ev.actor.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
        }</span>
        ${ev.from_followed ? '<span class="bt-feed-tag">you follow</span>' : ''}
        <span class="bt-feed-time">${esc(timeAgo(ev.created_at))}</span>
      </div>
      <div class="bt-feed-line">${esc(FEED_VERB[ev.kind] || 'posted')} · <b>${esc(ev.project_title)}</b></div>
      ${ev.preview ? '<div class="bt-feed-preview"></div>' : ''}
    </button>
  `);
  if (ev.preview) el.querySelector('.bt-feed-preview').textContent = ev.preview;
  el.addEventListener('click', () => openListing(ev.listing_id));
  return el;
}

async function renderBoardActivity(main) {
  main.replaceChildren();
  const filterBar = h(`
    <div class="bt-feed-filter">
      <button class="bt-quick-cap${state.feedFilter !== 'following' ? ' active' : ''}" data-ffilter="all">All activity</button>
      <button class="bt-quick-cap${state.feedFilter === 'following' ? ' active' : ''}" data-ffilter="following">Following</button>
    </div>
  `);
  const list = h('<div class="bt-feed-list"><div class="empty">Loading…</div></div>');
  main.appendChild(filterBar);
  main.appendChild(list);

  let cursor = null;
  let first = true;

  const loadMore = async (btn) => {
    if (btn) btn.disabled = true;
    let r;
    try {
      r = await guard(() => API.feed(state.feedFilter, cursor));
    } catch {
      if (first) list.replaceChildren(h('<div class="empty">Could not load activity.</div>'));
      else if (btn) btn.disabled = false;
      return;
    }
    if (first) {
      list.replaceChildren();
      first = false;
    }
    if (btn) btn.remove();
    (r.events || []).forEach((ev) => list.appendChild(feedEventEl(ev)));
    if (!list.children.length) {
      list.appendChild(
        h(
          `<div class="empty">${
            state.feedFilter === 'following'
              ? 'No recent activity from people you follow.'
              : 'No board activity yet.'
          }</div>`
        )
      );
    }
    cursor = r.next_cursor;
    if (cursor) {
      const b = h('<button class="btn-sm btn-sm-ghost bt-loadmore">Load more</button>');
      b.addEventListener('click', () => loadMore(b));
      main.appendChild(b);
    }
  };

  on(filterBar, '[data-ffilter]', 'click', (e) => {
    state.feedFilter = e.currentTarget.dataset.ffilter;
    renderBoardActivity(main);
  });

  loadMore(null);
}

// headline + body editor for a listing. `existing` is a listing object for edit,
// or null to create for `projectId`.
function openListingForm(projectId, existing, onDone) {
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${
          existing ? 'Edit listing' : 'List on the board'
        }</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-lf">
          <label class="sp-label">Headline</label>
          <input class="sp-input" name="headline" maxlength="120" required
            value="${esc(existing ? existing.headline : '')}" placeholder="One line — what you're after" />
          <label class="sp-label">What do you need help with?</label>
          <textarea class="sp-input bt-textarea" name="help_wanted" maxlength="2000" rows="5"
            required placeholder="Tasks, skills, time commitment — whatever helps someone decide.">${esc(
              existing ? existing.help_wanted : ''
            )}</textarea>
          <div style="display:flex;gap:8px;margin-top:10px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Post listing'}</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '#bt-lf', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const payload = {
      headline: f.get('headline').trim(),
      help_wanted: f.get('help_wanted').trim(),
    };
    try {
      if (existing) {
        await API.updateListing(existing.id, payload);
        toast('Listing updated');
        close();
        onDone && onDone(existing.id);
      } else {
        const r = await API.createListing({ ...payload, projectId });
        close();
        onDone && onDone(r.listing.id);
      }
    } catch (ex) {
      toast(ex.message || 'Could not save the listing');
    }
  });
  mountModal(overlay);
  overlay.querySelector('input[name=headline]').focus();
}

function openRequestModal(listingId, onDone) {
  const needsTs = !!(state.me && state.me.board_new);
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">Ask to contribute</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-rq">
          <label class="sp-label">Message to the owner <span class="bt-count">optional</span></label>
          <textarea class="sp-input bt-textarea" name="message" maxlength="1000" rows="4"
            placeholder="How you'd like to help, relevant experience…"></textarea>
          ${needsTs ? '<div id="bt-rq-ts" style="margin:8px 0"></div>' : ''}
          <div style="display:flex;gap:8px;margin-top:10px">
            <button type="submit" class="btn-sm btn-sm-sage">Send request</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  const getToken = needsTs ? mountTurnstileWidget(overlay.querySelector('#bt-rq-ts')) : () => '';
  on(overlay, '#bt-rq', 'submit', async (e) => {
    e.preventDefault();
    const msg = new FormData(e.target).get('message').trim();
    try {
      await API.requestContribute(listingId, msg || null, getToken());
      close();
      toast('Request sent');
      onDone && onDone();
    } catch (ex) {
      toast(ex.message || 'Could not send the request');
    }
  });
  mountModal(overlay);
  overlay.querySelector('textarea').focus();
}

function listingCommentEl(c, listingId, rerender) {
  const who = c.author ? ownerName(c.author) : 'removed';
  const el = h(`
    <div class="bt-cmt${c.parent_comment_id ? ' bt-cmt-reply' : ''}">
      <div class="bt-cmt-head">
        ${c.author ? avatarEl(who) : ''}
        <span class="bt-cmt-who">${c.deleted ? '<i>comment removed</i>' : esc(who)}</span>
        <span class="bt-cmt-time">${esc(timeAgo(c.created_at))}${c.edited_at ? ' · edited' : ''}</span>
      </div>
      ${c.deleted ? '' : `<div class="bt-cmt-body"></div>`}
      <div class="bt-cmt-actions"></div>
    </div>
  `);
  if (!c.deleted) el.querySelector('.bt-cmt-body').textContent = c.body;
  const actions = el.querySelector('.bt-cmt-actions');

  if (!c.deleted && !c.parent_comment_id) {
    const reply = h('<button class="bt-linkbtn">Reply</button>');
    reply.addEventListener('click', () => {
      if (el.querySelector('.bt-cmt-replybox')) return;
      const box = h(`
        <div class="bt-cmt-replybox">
          <textarea class="sp-input bt-textarea" rows="2" maxlength="2000" placeholder="Reply…"></textarea>
          <div style="display:flex;gap:8px;margin-top:6px">
            <button class="btn-sm btn-sm-sage" data-send>Reply</button>
            <button class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </div>
      `);
      on(box, '[data-cancel]', 'click', () => box.remove());
      on(box, '[data-send]', 'click', async () => {
        const v = box.querySelector('textarea').value.trim();
        if (!v) return;
        try {
          await API.addListingComment(listingId, v, c.id);
        } catch (ex) {
          toast(ex.message || 'Could not reply');
          return;
        }
        rerender();
      });
      el.appendChild(box);
      box.querySelector('textarea').focus();
    });
    actions.appendChild(reply);
  }
  if (!c.deleted && c.is_mine) {
    const edit = h('<button class="bt-linkbtn">Edit</button>');
    edit.addEventListener('click', async () => {
      const next = await btPrompt('Edit comment', c.body);
      if (next == null || !next.trim() || next.trim() === c.body) return;
      try {
        await API.editListingComment(listingId, c.id, next.trim());
      } catch (ex) {
        toast(ex.message || 'Could not edit');
        return;
      }
      rerender();
    });
    actions.appendChild(edit);
  }
  if (!c.deleted && c.can_delete) {
    const del = h('<button class="bt-linkbtn bt-linkbtn-danger">Delete</button>');
    del.addEventListener('click', async () => {
      if (!(await btConfirm('Delete this comment?', { danger: true, ok: 'Delete' }))) return;
      try {
        await API.deleteListingComment(listingId, c.id);
      } catch (ex) {
        toast(ex.message || 'Could not delete');
        return;
      }
      rerender();
    });
    actions.appendChild(del);
  }
  if (!c.deleted && !c.is_mine) {
    const rep = h('<button class="bt-linkbtn">Report</button>');
    rep.addEventListener('click', () => openReportModal('comment', c.id));
    actions.appendChild(rep);
  }

  (c.replies || []).forEach((r) => el.appendChild(listingCommentEl(r, listingId, rerender)));
  return el;
}

async function renderListing(app) {
  app.replaceChildren();
  const el = h(`
    <div class="settings-screen">
      <div class="settings-body">
        <div class="detail-topbar"><button class="detail-back" id="bt-lst-back">${icon('back', 16)} Board</button></div>
        <div id="bt-lst-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  on(el, '#bt-lst-back', 'click', () => {
    state.view = 'board';
    render();
  });
  app.appendChild(el);

  const rerender = () => renderListing(app);
  let d;
  try {
    d = await guard(() => API.listing(state.listingId));
  } catch {
    el.querySelector('#bt-lst-body').replaceChildren(h('<div class="empty">Listing not found.</div>'));
    return;
  }
  const l = d.listing;
  const body = el.querySelector('#bt-lst-body');
  body.replaceChildren();

  const head = h(`
    <div>
      <h1 class="detail-title">${esc(l.headline)}${
        l.status !== 'open' ? ` <span class="bt-listing-status">${esc(l.status)}</span>` : ''
      }</h1>
      <div class="bt-listing-meta">
        ${avatarEl(ownerName(l.owner))}
        <span>${esc(ownerName(l.owner))}${
          l.owner.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
        } · ${esc(l.project_title)} · started ${esc(
          fmtDate((l.project_created_at || '').slice(0, 10))
        )}</span>
      </div>
      <div class="bt-listing-sub">${esc(taskSummaryText(l))}</div>
    </div>
  `);
  const steps = upcomingStepsEl(l.upcoming_steps);
  if (steps) head.appendChild(steps);
  body.appendChild(head);

  const bodyText = h('<div class="sp-section"><div class="sp-label">Help wanted</div><div class="bt-prof-bio"></div></div>');
  bodyText.querySelector('.bt-prof-bio').textContent = l.help_wanted;
  body.appendChild(bodyText);

  // action area
  const act = h('<div class="bt-prof-actions"></div>');
  if (d.is_owner) {
    const edit = h(`<button class="btn-sm btn-sm-ghost">${icon('edit', 16)} Edit</button>`);
    edit.addEventListener('click', () => openListingForm(l.project_id, l, rerender));
    const statusSel = h(`
      <select class="sp-select" style="width:auto;margin:0">
        ${['open', 'closed', 'archived']
          .map((s) => `<option value="${s}"${l.status === s ? ' selected' : ''}>${s}</option>`)
          .join('')}
      </select>
    `);
    statusSel.addEventListener('change', async (e) => {
      try {
        await API.updateListing(l.id, { status: e.target.value });
        toast('Status updated');
        rerender();
      } catch (ex) {
        toast(ex.message || 'Could not update');
      }
    });
    const del = h('<button class="btn-sm btn-danger">Delete</button>');
    del.addEventListener('click', async () => {
      if (
        !(await btConfirm('Delete this listing? Comments and requests go with it.', {
          danger: true,
          ok: 'Delete',
        }))
      )
        return;
      try {
        await API.deleteListing(l.id);
      } catch (ex) {
        toast(ex.message || 'Could not delete');
        return;
      }
      state.view = 'board';
      render();
    });
    act.append(edit, statusSel, del);
  } else if (d.my_role) {
    act.appendChild(
      h(`<div class="sp-row-sub">You have ${esc(d.my_role)} access to this project.</div>`)
    );
    const open = h('<button class="btn-sm btn-sm-ghost">Open project</button>');
    open.addEventListener('click', () => openProject(l.project_id));
    act.appendChild(open);
  } else if (d.my_request && d.my_request.status === 'pending') {
    act.appendChild(h('<div class="sp-row-sub">Your request is pending.</div>'));
    const wd = h('<button class="btn-sm btn-sm-ghost">Withdraw request</button>');
    wd.addEventListener('click', async () => {
      try {
        await API.withdrawRequest(l.id, d.my_request.id);
        toast('Request withdrawn');
        rerender();
      } catch (ex) {
        toast(ex.message || 'Could not withdraw');
      }
    });
    act.appendChild(wd);
  } else {
    if (d.my_request && (d.my_request.status === 'declined' || d.my_request.status === 'withdrawn')) {
      act.appendChild(
        h(
          `<div class="sp-row-sub">Your earlier request was ${esc(d.my_request.status)}.</div>`
        )
      );
    }
    if (l.status === 'open') {
      const req = h('<button class="btn-sm btn-sm-sage">Ask to contribute</button>');
      req.addEventListener('click', () => openRequestModal(l.id, rerender));
      act.appendChild(req);
    } else {
      act.appendChild(h('<div class="sp-row-sub">This listing isn’t taking requests.</div>'));
    }
  }
  if (!d.is_owner) {
    const rep = h('<button class="bt-linkbtn" style="margin:2px 20px 0">Report this listing</button>');
    rep.addEventListener('click', () => openReportModal('listing', l.id));
    act.appendChild(rep);
  }
  body.appendChild(act);

  // pending requests (owner)
  if (d.is_owner && d.requests) {
    const sec = h(
      `<div class="sp-section"><div class="sp-label">Requests${
        d.requests.length ? ` (${d.requests.length})` : ''
      }</div><div id="bt-lst-reqs"></div></div>`
    );
    const rl = sec.querySelector('#bt-lst-reqs');
    if (!d.requests.length) rl.appendChild(h('<div class="empty-section">No pending requests.</div>'));
    d.requests.forEach((rq) => {
      const row = h(`
        <div class="bt-req-row">
          <div class="bt-req-main">
            ${avatarEl(ownerName(rq.requester))}
            <div>
              <div class="bt-req-who">${esc(ownerName(rq.requester))}${
                rq.requester.supporter ? ' <span class="bt-supporter">Supporter</span>' : ''
              }</div>
              ${rq.message ? `<div class="bt-req-msg"></div>` : ''}
            </div>
          </div>
          <div class="bt-req-actions">
            <button class="btn-sm btn-sm-sage" data-accept>Accept</button>
            <button class="btn-sm btn-sm-ghost" data-decline>Decline</button>
          </div>
        </div>
      `);
      if (rq.message) row.querySelector('.bt-req-msg').textContent = rq.message;
      const decide = async (status) => {
        try {
          await API.decideRequest(l.id, rq.id, status);
          toast(status === 'accepted' ? 'Added as a viewer' : 'Request declined');
          rerender();
        } catch (ex) {
          toast(ex.message || 'Could not update the request');
        }
      };
      row.querySelector('[data-accept]').addEventListener('click', () => decide('accepted'));
      row.querySelector('[data-decline]').addEventListener('click', () => decide('declined'));
      rl.appendChild(row);
    });
    body.appendChild(sec);
  }

  // comments
  const cSec = h(
    '<div class="sp-section"><div class="sp-label">Comments</div><div id="bt-lst-comments"></div></div>'
  );
  const cList = cSec.querySelector('#bt-lst-comments');
  const composer = h(`
    <div class="bt-cmt-composer">
      <textarea class="sp-input bt-textarea" rows="3" maxlength="2000" placeholder="Add a comment…"></textarea>
      <button class="btn-sm btn-sm-sage" data-send style="margin-top:6px">Comment</button>
    </div>
  `);
  on(composer, '[data-send]', 'click', async () => {
    const v = composer.querySelector('textarea').value.trim();
    if (!v) return;
    try {
      await API.addListingComment(l.id, v);
    } catch (ex) {
      toast(ex.message || 'Could not comment');
      return;
    }
    rerender();
  });
  cList.appendChild(composer);
  if (!d.comments.length) {
    cList.appendChild(h('<div class="empty-section">No comments yet.</div>'));
  } else {
    d.comments.forEach((c) => cList.appendChild(listingCommentEl(c, l.id, rerender)));
  }
  body.appendChild(cSec);
}

// ── Reporting ──────────────────────────────────────────────────────────
// Renders a Turnstile widget into `box`. Returns () => token|''.
function mountTurnstileWidget(box) {
  let id = null;
  let tries = 0;
  const tick = () => {
    if (window.turnstile) id = window.turnstile.render(box, { sitekey: TURNSTILE_SITE_KEY });
    else if (tries++ < 60) setTimeout(tick, 200);
  };
  tick();
  return () => (window.turnstile && id != null ? window.turnstile.getResponse(id) : '');
}

const REPORT_CATEGORIES = [
  ['spam', 'Spam or advertising'],
  ['harassment', 'Harassment or abuse'],
  ['illegal', 'Illegal or infringing'],
  ['other', 'Something else'],
];

function openReportModal(targetType, targetId, onDone) {
  const needsTs = !!(state.me && state.me.board_new);
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">Report this ${esc(targetType)}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <div class="msg err" id="bt-rp-err" hidden></div>
        <form id="bt-rp-form">
          <label class="sp-label">Reason</label>
          ${REPORT_CATEGORIES.map(
            ([v, l], i) =>
              `<label class="bt-radio"><input type="radio" name="category" value="${v}"${
                i === 0 ? ' checked' : ''
              }> ${l}</label>`
          ).join('')}
          <label class="sp-label">Details <span class="bt-count">optional</span></label>
          <textarea class="sp-input bt-textarea" name="detail" rows="3" maxlength="1000"
            placeholder="Anything that helps a moderator."></textarea>
          ${needsTs ? '<div id="bt-rp-ts" style="margin:8px 0"></div>' : ''}
          <div style="display:flex;gap:8px;margin-top:8px">
            <button type="submit" class="btn-sm btn-sm-sage">Send report</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  const err = overlay.querySelector('#bt-rp-err');
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  const getToken = needsTs ? mountTurnstileWidget(overlay.querySelector('#bt-rp-ts')) : () => '';

  on(overlay, '#bt-rp-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    err.hidden = true;
    try {
      await API.report({
        targetType,
        targetId,
        category: f.get('category'),
        detail: (f.get('detail') || '').trim() || null,
        turnstileToken: getToken(),
      });
      close();
      toast('Report sent — thank you');
      onDone && onDone();
    } catch (ex) {
      err.textContent = ex.message || 'Could not send the report';
      err.hidden = false;
    }
  });
  mountModal(overlay);
}

// ── Notifications ───────────────────────────────────────────────────────
function notifLine(n) {
  const who = n.actor ? (n.actor.display_name || n.actor.name || '@' + n.actor.handle) : 'Someone';
  const p = n.preview ? ` “${n.preview}”` : '';
  switch (n.type) {
    case 'follow':
      return `${who} started following you`;
    case 'contributor_request':
      return `${who} asked to contribute${p}`;
    case 'contributor_decided':
      return `Your contributor request was ${n.preview || 'decided'}`;
    case 'board_comment':
      return `${who} commented on your listing${p}`;
    case 'board_reply':
      return `${who} replied to your comment${p}`;
    case 'step_assigned':
      return `${who} assigned you a step${p}`;
    case 'step_due':
      return `Due soon${p}`;
    default:
      return 'New activity';
  }
}
function notifNav(n) {
  if (n.type === 'follow' && n.actor) return () => openProfile(n.actor.handle);
  if (n.subject_type === 'listing' && n.subject_id) return () => openListing(n.subject_id);
  if (n.subject_type === 'step') {
    return () => {
      state.view = 'next';
      state.nextMode = 'mine';
      renderApp();
    };
  }
  return null;
}

function openNotifPanel(anchorBtn) {
  const existing = document.querySelector('.bt-notif-pop');
  if (existing) {
    existing.remove();
    return;
  }
  const pop = h(`
    <div class="bt-notif-pop">
      <div class="bt-notif-head">Notifications</div>
      <div class="bt-notif-list"><div class="empty-section">Loading…</div></div>
    </div>
  `);
  document.body.appendChild(pop);
  const listEl = pop.querySelector('.bt-notif-list');

  const closeOnOutside = (e) => {
    if (!pop.contains(e.target) && e.target !== anchorBtn && !anchorBtn.contains(e.target)) {
      pop.remove();
      document.removeEventListener('mousedown', closeOnOutside);
    }
  };
  setTimeout(() => document.addEventListener('mousedown', closeOnOutside), 0);

  (async () => {
    let r;
    try {
      r = await API.notifications();
    } catch {
      listEl.replaceChildren(h('<div class="empty-section">Could not load notifications.</div>'));
      return;
    }
    listEl.replaceChildren();
    if (!r.notifications.length) {
      listEl.appendChild(h('<div class="empty-section">Nothing yet.</div>'));
    } else {
      r.notifications.forEach((n) => {
        const row = h(`
          <button class="bt-notif-row${n.read_at ? '' : ' is-unread'}">
            ${n.actor ? avatarEl(n.actor.display_name || n.actor.name || n.actor.handle) : ''}
            <span class="bt-notif-main">
              <span class="bt-notif-text"></span>
              <span class="bt-notif-time">${esc(timeAgo(n.created_at))}</span>
            </span>
          </button>
        `);
        row.querySelector('.bt-notif-text').textContent = notifLine(n);
        const nav = notifNav(n);
        row.addEventListener('click', () => {
          pop.remove();
          document.removeEventListener('mousedown', closeOnOutside);
          if (nav) nav();
        });
        listEl.appendChild(row);
      });
    }
    // Opening the panel clears the unread state — only once the server
    // actually confirms it; otherwise the badge would disappear locally
    // while the server still has those notifications marked unread.
    if (state.me && state.me.unread_count) {
      try {
        await API.markNotificationsRead();
        state.me.unread_count = 0;
        const dot = anchorBtn.querySelector('.bt-bell-dot');
        if (dot) dot.remove();
      } catch {
        /* leave the badge; it'll clear next load */
      }
    }
  })();
}

// ── Sign-in ────────────────────────────────────────────────────────────────
let tsWidgetId = null;
// Set by Turnstile's own error-callback (e.g. an extension or network policy
// blocking challenges.cloudflare.com). Only used to pick a better error
// message after the server rejects a request — never to block submission
// client-side, since local dev has no secret key configured and accepts an
// empty token regardless of whether the widget itself loaded.
let tsLoadFailed = false;

// The server can't tell "no token because Turnstile failed to load" apart
// from "no token because the check genuinely failed" — both come back as the
// same generic message. Swap in a more specific one when we know why.
function explainTurnstileError(message) {
  if (tsLoadFailed && message === 'Bot check failed. Reload the page and try again.') {
    return 'Verification could not load — if you have an ad or script blocker, allow challenges.cloudflare.com and try again.';
  }
  return message;
}

function renderAuth() {
  const invalid = new URLSearchParams(location.search).get('auth') === 'invalid';
  root().replaceChildren(
    h(`
    <div class="bt-auth">
      <div class="wordmark">brambletally<span>.</span></div>
      <div class="tagline">a keeping-book for makers</div>
      <p class="sub">A place to track sewing, research, event prep, and the rest of what takes a while. Steps, supplies, a timeline, a focus timer, and projects you share with others.</p>

      <div id="bt-ts"></div>
      <div class="msg err" id="bt-anon-err" hidden></div>
      <label class="bt-tos-check">
        <input type="checkbox" id="bt-anon-agree" />
        <span>I agree to the <a href="/legal#terms" target="_blank" rel="noopener">Terms</a></span>
      </label>
      <button class="btn-primary" id="bt-anon-start" disabled>Start your first project</button>

      <p class="bt-auth-divider">or</p>

      <h1>Sign in</h1>
      <p class="sub">Already have a project going? Enter your email and we'll send a one-time link. No password.</p>
      ${invalid ? '<div class="msg err">That link was invalid or expired. Request a new one.</div>' : ''}
      <div class="msg ok" id="bt-auth-ok" hidden></div>
      <div class="msg err" id="bt-auth-err" hidden></div>
      <form id="bt-auth-form">
        <label for="bt-email">Email</label>
        <input type="email" id="bt-email" autocomplete="email" required placeholder="you@example.com" />
        <button type="submit" class="btn-primary" id="bt-auth-submit">Send link</button>
      </form>
      <a class="back" href="/">← brambletally.com</a>
    </div>
  `)
  );
  mountTurnstile();
  document.getElementById('bt-auth-form').addEventListener('submit', onRequestLink);
  document.getElementById('bt-anon-agree').addEventListener('change', (e) => {
    document.getElementById('bt-anon-start').disabled = !e.target.checked;
  });
  document.getElementById('bt-anon-start').addEventListener('click', onStartAnonymous);
}

async function onStartAnonymous() {
  const btn = document.getElementById('bt-anon-start');
  const err = document.getElementById('bt-anon-err');
  err.hidden = true;
  const token = window.turnstile && tsWidgetId != null ? window.turnstile.getResponse(tsWidgetId) : '';
  btn.disabled = true;
  btn.textContent = 'Starting…';
  try {
    await API.startAnonymous(token);
  } catch (ex) {
    err.textContent = explainTurnstileError(ex.message) || 'Could not start your project just now.';
    err.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Start your first project';
    if (window.turnstile && tsWidgetId != null) window.turnstile.reset(tsWidgetId);
    return;
  }
  // The session cookie is set; boot() re-renders the whole page (replacing
  // this button), so any further failure reports via toast, not the (now
  // detached) err element above.
  await boot();
  if (state.user) openProjectForm(null);
  else toast('Could not start your project just now.');
}

function mountTurnstile() {
  const box = document.getElementById('bt-ts');
  if (!box) return;
  let tries = 0;
  const tick = () => {
    if (window.turnstile) {
      tsLoadFailed = false;
      tsWidgetId = window.turnstile.render(box, {
        sitekey: TURNSTILE_SITE_KEY,
        'error-callback': () => {
          tsLoadFailed = true;
        },
      });
    } else if (tries++ < 60) setTimeout(tick, 200);
  };
  tick();
}

async function onRequestLink(e) {
  e.preventDefault();
  const email = document.getElementById('bt-email').value.trim();
  const btn = document.getElementById('bt-auth-submit');
  const ok = document.getElementById('bt-auth-ok');
  const err = document.getElementById('bt-auth-err');
  ok.hidden = true;
  err.hidden = true;
  const token = window.turnstile && tsWidgetId != null ? window.turnstile.getResponse(tsWidgetId) : '';
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    await API.requestLink(email, token);
    ok.textContent = `Check ${email} for a sign-in link. It expires in 15 minutes.`;
    ok.hidden = false;
    document.getElementById('bt-auth-form').reset();
  } catch (ex) {
    err.textContent = explainTurnstileError(ex.message);
    err.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send link';
    if (window.turnstile && tsWidgetId != null) window.turnstile.reset(tsWidgetId);
  }
}

// ── App shell ──────────────────────────────────────────────────────────────
function header() {
  const nav = [
    ['home', 'Projects'],
    ['inbox', 'Shuffle'],
    ['next', 'Next'],
    ['review', 'Review'],
    ['board', 'Board'],
  ];
  const el = h(`
    <div class="header">
      <div class="header-row">
        <div>
          <div class="wordmark">brambletally<span>.</span>${
            state.me && state.me.supporter ? '<span class="bt-supporter">Supporter</span>' : ''
          }</div>
          <div class="tagline">a keeping-book for makers</div>
        </div>
        <div class="header-actions">
          <button class="btn-icon" id="bt-theme" title="Light / dark" aria-label="Toggle light or dark">${
            effectiveTheme() === 'dark' ? icon('sun') : icon('moon')
          }</button>
          <button class="btn-icon bt-bell" id="bt-notif" title="Notifications" aria-label="Notifications">${icon(
            'bell'
          )}${
            state.me && state.me.unread_count
              ? `<span class="bt-bell-dot">${state.me.unread_count > 9 ? '9+' : state.me.unread_count}</span>`
              : ''
          }</button>
          <button class="btn-icon" id="bt-search" title="Search" aria-label="Search">${icon('search')}</button>
          <button class="btn-icon" id="bt-settings" title="Settings" aria-label="Settings">${icon('settings')}</button>
          <button class="btn-sm btn-sm-ghost" id="bt-signout">Sign out</button>
        </div>
      </div>
      <nav class="topnav" id="bt-nav">
        ${nav
          .map(
            ([v, label]) =>
              `<button class="topnav-item${state.view === v ? ' active' : ''}" data-view="${v}">${label}</button>`
          )
          .join('')}
      </nav>
    </div>
  `);
  on(el, '#bt-signout', 'click', async () => {
    try {
      await API.logout();
    } catch {
      /* ignore */
    }
    location.href = APP_PATH;
  });
  on(el, '#bt-theme', 'click', toggleTheme);
  on(el, '#bt-notif', 'click', (e) => openNotifPanel(e.currentTarget));
  on(el, '#bt-settings', 'click', () => {
    state.view = 'settings';
    state.project = null;
    render();
  });
  on(el, '#bt-search', 'click', () => {
    state.viewBeforeSearch = state.view;
    state.view = 'search';
    render();
  });
  on(el, '[data-view]', 'click', (e) => {
    state.view = e.currentTarget.dataset.view;
    state.project = null;
    render();
  });
  return el;
}

function renderApp() {
  const app = root();
  app.replaceChildren();
  if (state.view === 'project') {
    renderProject(app);
    return;
  }
  if (state.view === 'search') {
    renderSearch(app);
    return;
  }
  if (state.view === 'settings') {
    renderSettings(app);
    return;
  }
  if (state.view === 'profile') {
    renderProfile(app);
    return;
  }
  if (state.view === 'profile-edit') {
    renderProfileEdit(app);
    return;
  }
  if (state.view === 'discover') {
    renderDiscover(app);
    return;
  }
  if (state.view === 'follows') {
    renderFollowList(app);
    return;
  }
  if (state.view === 'blocked') {
    renderBlocked(app);
    return;
  }
  if (state.view === 'admin') {
    renderAdmin(app);
    return;
  }
  if (state.view === 'listing') {
    renderListing(app);
    return;
  }
  app.appendChild(header());
  const main = h(`<div class="project-list${state.view === 'home' ? ' is-home' : ''}"></div>`);
  app.appendChild(main);
  if (state.view === 'home') renderHome(main);
  else if (state.view === 'archived') renderArchived(main);
  else if (state.view === 'next') renderNext(main);
  else if (state.view === 'inbox') renderInbox(main);
  else if (state.view === 'review') renderReview(main);
  else if (state.view === 'board') renderBoard(main);
}

// ── Archived projects ─────────────────────────────────────────────────────
async function renderArchived(main) {
  main.replaceChildren(h('<div class="empty">Loading…</div>'));
  let projects;
  try {
    ({ projects } = await guard(() => API.listProjects({ archived: true })));
  } catch {
    return;
  }

  const wrap = h('<div></div>');
  const bar = h(
    `<div class="detail-topbar"><button class="detail-back" id="bt-arch-back">${icon('back', 16)} Back</button></div>`
  );
  on(bar, '#bt-arch-back', 'click', () => {
    state.view = 'home';
    renderApp();
  });
  wrap.appendChild(bar);
  wrap.appendChild(h('<h1 class="detail-title">Archived</h1>'));

  if (!projects.length) {
    wrap.appendChild(h('<div class="empty">No archived projects.</div>'));
  } else {
    const grid = h('<div class="cards-grid"></div>');
    projects.forEach((p) => {
      const card = projectCard(p);
      const un = h(
        '<button class="btn-sm btn-sm-ghost" style="margin-top:8px">Unarchive</button>'
      );
      un.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await guard(() => API.updateProject(p.id, { archived: false }));
        } catch {
          return;
        }
        toast('Unarchived');
        renderArchived(main);
      });
      card.appendChild(un);
      grid.appendChild(card);
    });
    wrap.appendChild(grid);
  }
  main.replaceChildren(wrap);
}

// ── Home / project list ────────────────────────────────────────────────────
async function renderHome(main) {
  main.replaceChildren(h('<div class="empty">Loading…</div>'));
  let projects, review, sessionData;
  try {
    [{ projects }, , review, sessionData] = await Promise.all([
      guard(() => API.listProjects()),
      loadCategories(),
      API.review().catch(() => ({ active: [], waiting: [] })),
      API.mySessions().catch(() => ({ sessions: [] })),
    ]);
  } catch {
    return;
  }
  state.projects = projects;

  const wrap = h('<div></div>');

  // Overdue / due-today steps across Active + Waiting For projects.
  const today = new Date().toISOString().slice(0, 10);
  const dueItems = [];
  [...(review.active || []), ...(review.waiting || [])].forEach((pr) => {
    const titleById = new Map((pr.open_steps || []).map((st) => [st.id, st.title]));
    withoutContainers(pr.open_steps || []).forEach((st) => {
      if (st.due_date && st.due_date <= today) {
        dueItems.push({
          ...st,
          projectId: pr.id,
          projectTitle: pr.title,
          parentTitle: st.parent_step_id ? titleById.get(st.parent_step_id) : undefined,
          overdue: st.due_date < today,
        });
      }
    });
  });
  dueItems.sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
  if (dueItems.length) {
    const band = h(`<div class="due-band"><div class="due-band-head">Due now &middot; ${dueItems.length}</div></div>`);
    dueItems.slice(0, 6).forEach((it) => {
      const row = h(`
        <button class="due-band-row">
          <span class="due-band-title">${crumb(it.title, it.parentTitle)}</span>
          <span class="due-band-sub">${esc(it.projectTitle)} · <span class="${
            it.overdue ? 'due-over' : 'due-today'
          }">${it.overdue ? 'overdue' : 'today'}</span></span>
        </button>
      `);
      row.addEventListener('click', () => openProject(it.projectId));
      band.appendChild(row);
    });
    wrap.appendChild(band);
  }

  const nextFocus = (sessionData.sessions || []).find((s) => s.status === 'planned');
  if (nextFocus) {
    const soon = sessionIsSoon(nextFocus);
    const line = h(`
      <button class="bt-nextfocus${soon ? ' is-soon' : ''}">
        <span class="bt-nextfocus-label">${soon ? 'Focus time now' : 'Next focus'}</span>
        <span class="bt-nextfocus-body">${esc(nextFocus.project_title)} · ${esc(
          fmtSessionWhen(nextFocus.starts_at, nextFocus.ends_at)
        )}</span>
        <span class="bt-nextfocus-go">${soon ? 'Start now' : 'Open'}</span>
      </button>
    `);
    line.addEventListener('click', async () => {
      await openProject(nextFocus.project_id);
      if (soon && state.project) {
        openFocusSession(state.project, {
          stepId: nextFocus.step_id,
          planSessionId: nextFocus.id,
        });
      }
    });
    wrap.appendChild(line);
  }

  const catFilters = [['all', 'All']];
  state.categories.forEach((c) => catFilters.push([c.name, c.name]));
  if (projects.some((p) => !p.category)) catFilters.push(['none', UNCATEGORIZED]);

  if (catFilters.length > 1) {
    const catRow = h(`<div class="tabs" style="margin-bottom:14px"></div>`);
    catFilters.forEach(([v, label]) => {
      const b = h(
        `<button class="tab${state.filterCategory === v ? ' active' : ''}" style="--tab-color:var(--accent-2)">${esc(
          label
        )}</button>`
      );
      b.addEventListener('click', () => {
        state.filterCategory = v;
        renderApp();
      });
      catRow.appendChild(b);
    });
    wrap.appendChild(catRow);
  }

  const bar = h(`
    <div class="newbar">
      <button class="btn-sm btn-sm-sage" id="bt-new">${icon('plus', 14)} New project</button>
      <button class="btn-sm btn-sm-ghost" id="bt-archived-link">Archived</button>
    </div>
  `);
  on(bar, '#bt-new', 'click', () => openProjectForm(null));
  on(bar, '#bt-archived-link', 'click', () => {
    state.view = 'archived';
    renderApp();
  });
  wrap.appendChild(bar);

  let list = projects;
  if (state.filterCategory === 'none') list = list.filter((p) => !p.category);
  else if (state.filterCategory !== 'all') list = list.filter((p) => p.category === state.filterCategory);

  if (!list.length) {
    const msg = !projects.length
      ? 'No projects yet. Start one, or capture a thought in Shuffle first.'
      : `Nothing ${
          state.filterCategory !== 'all' && state.filterCategory !== 'none'
            ? 'in ' + esc(state.filterCategory)
            : 'here'
        }.`;
    const empty = h(`<div class="empty">${!projects.length ? emptyVine() : ''}${msg}</div>`);
    if (!projects.length) {
      const b = h(`<button class="btn-empty">${icon('plus', 14)} New project</button>`);
      b.addEventListener('click', () => openProjectForm(null));
      empty.appendChild(h('<div style="margin-top:12px"></div>')).appendChild(b);
    }
    wrap.appendChild(empty);
  } else {
    // Hero — "In hand": the most recently updated Active project. The list is
    // already ORDER BY updated_at DESC from the API, so the first Active
    // project in filter order is exactly that (docs/design.md 3b-5b).
    const hero = list.find((p) => p.status === 'Active') || null;
    const heroReview = hero ? (review.active || []).find((pr) => pr.id === hero.id) : null;
    const heroNextStep = heroReview ? withoutContainers(heroReview.open_steps || [])[0] : null;
    if (hero) wrap.appendChild(heroCard(hero, heroNextStep));

    const rest = list.filter((p) => p !== hero);
    [
      ['Active', 'ALSO ACTIVE'],
      ['Waiting For', 'WAITING FOR'],
      ['Someday', 'SOMEDAY'],
      ['Paused', 'PAUSED'],
      ['Done', 'DONE'],
    ].forEach(([status, label]) => {
      const inGroup = rest.filter((p) => p.status === status);
      if (!inGroup.length) return;
      const section = h(
        `<div class="home-rubric-section"><div class="home-rubric">${label} <span class="home-rubric-count">${inGroup.length}</span></div></div>`
      );
      const rows = h('<div class="proj-rows"></div>');
      inGroup.forEach((p) => rows.appendChild(compactRow(p)));
      section.appendChild(rows);
      wrap.appendChild(section);
    });
  }

  main.replaceChildren(wrap);
}

// The home screen's hero card — "In hand" (docs/design.md 3b-5b). No cover
// hue/emblem yet (3b-5c is blocked on a schema migration + the icon
// commission), so the band and tile fall back to a flat --accent-2, which
// has to read as deliberate rather than broken until covers land for real.
function heroCard(p, nextStep) {
  const total = p.step_count || 0;
  const done = p.step_done || 0;
  const estLeft = p.open_estimate_minutes || 0;
  const bandMeta = [p.deadline ? 'due ' + fmtDate(p.deadline) : '', estLeft ? '~' + fmtDuration(estLeft) + ' left' : '']
    .filter(Boolean)
    .join(' · ');
  const card = h(`
    <div class="hero-section">
      <div class="hero-rubric">IN HAND</div>
      <div class="hero-card">
        <div class="hero-cover">
          <div class="hero-tile"></div>
          <div class="hero-cover-meta">
            <div class="hero-cover-cat">${esc((p.category || UNCATEGORIZED).toUpperCase())}</div>
            ${bandMeta ? `<div class="hero-cover-line">${esc(bandMeta)}</div>` : ''}
          </div>
        </div>
        <div class="hero-body">
          <h2 class="hero-title">${esc(p.title)}</h2>
          ${
            total
              ? `<div class="bt-tally-wrap">${tallySvg(done, total, 32)}${tallyLabel(done, total, 'notched')}</div>`
              : ''
          }
          ${p.pickup_note ? `<div class="hero-note">${esc(p.pickup_note)}</div>` : ''}
          ${
            nextStep
              ? `<div class="hero-next">
                  <button class="checkbox" aria-label="Mark done"></button>
                  <div class="hero-next-title">${esc(nextStep.title)}</div>
                  <button class="btn-sm hero-next-focus">${icon('candle', 14)} Focus 25m</button>
                </div>`
              : ''
          }
        </div>
      </div>
    </div>
  `);
  card.addEventListener('click', (e) => {
    if (e.target.closest('button, a, input, select, textarea, label')) return;
    openProject(p.id);
  });
  if (nextStep) {
    card.querySelector('.hero-next .checkbox').addEventListener('click', async () => {
      try {
        await API.updateStep(p.id, nextStep.id, { completed: true });
      } catch {
        toast('Could not update');
        return;
      }
      renderApp();
    });
    card.querySelector('.hero-next-focus').addEventListener('click', async () => {
      await openProject(p.id);
      if (state.project) openFocusSession(state.project, { stepId: nextStep.id });
    });
  }
  return card;
}

// A compact row in the home list's rubric-grouped "rest" (docs/design.md
// 3b-5b). Waiting For draws differently — a dashed border and the waiting
// reason in italic instead of a tally, since how long it's been stuck matters
// more than how far along it is.
function compactRow(p) {
  const total = p.step_count || 0;
  const done = p.step_done || 0;
  const estLeft = p.open_estimate_minutes || 0;
  const isWaiting = p.status === 'Waiting For';
  const metaLine = p.deadline ? 'due ' + fmtDate(p.deadline) : estLeft ? '~' + fmtDuration(estLeft) + ' left' : '';
  const row = h(`
    <div class="proj-row${isWaiting ? ' is-waiting' : ''}" role="button" tabindex="0">
      <div class="proj-row-tile"></div>
      <div class="proj-row-main">
        <div class="proj-row-title">${esc(p.title)}</div>
        ${
          isWaiting
            ? `<div class="proj-row-waiting-note">${
                p.pickup_note ? esc(p.pickup_note) : 'Waiting'
              }</div>`
            : `<div class="proj-row-tally-line">${total ? tallySvg(done, total, 20) : ''}<span class="proj-row-meta">${[
                esc((p.category || UNCATEGORIZED).toUpperCase()),
                esc(metaLine),
              ]
                .filter(Boolean)
                .join(' · ')}</span></div>`
        }
      </div>
    </div>
  `);
  row.addEventListener('click', () => openProject(p.id));
  return row;
}

function projectCard(p) {
  const total = p.step_count || 0;
  const done = p.step_done || 0;
  const estLeft = p.open_estimate_minutes || 0;
  const card = h(`
    <div class="card" role="button" tabindex="0">
      <div class="card-top">
        <h3 class="card-title">${esc(p.title)}</h3>
        ${statusPill(p.status)}
      </div>
      <div class="card-meta">
        ${esc(p.category || UNCATEGORIZED)}
        ${total ? ` · ${done}/${total} steps` : ''}
        ${estLeft ? ` · ~${esc(fmtDuration(estLeft))} left` : ''}
        ${p.deadline ? ` · due ${esc(fmtDate(p.deadline))}` : ''}
        ${p.role !== 'owner' ? ` · ${esc(p.role)}` : ''}
      </div>
      ${
        total
          ? `<div class="bt-tally-wrap">${tallySvg(done, total, 20)}${tallyLabel(done, total)}</div>`
          : ''
      }
      ${p.pickup_note ? `<div class="card-footer">${esc(p.pickup_note)}</div>` : ''}
    </div>
  `);
  const open = () => openProject(p.id);
  card.addEventListener('click', (e) => {
    // Let a nested control (e.g. the Unarchive button on the Archived view)
    // handle its own activation instead of opening the project.
    if (e.target.closest('button, a, input, select, textarea, label')) return;
    open();
  });
  card.addEventListener('keydown', (e) => {
    // Only the card itself Enter/Space-activates — not a focused child button.
    if (e.target !== card) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  });
  return card;
}

// ── New / edit project form ────────────────────────────────────────────────
// opts: { prefillTitle, onCreate(project) } — onCreate runs after a successful
// create, before navigating to the new project.
async function openProjectForm(existing, opts = {}) {
  const p = existing || (opts.prefillTitle ? { title: opts.prefillTitle } : {});
  await loadCategories();
  const cats = state.categories.map((c) => c.name);
  if (p.category && !cats.includes(p.category)) cats.unshift(p.category);
  let selectedCategory = p.category || null;

  const editFields = `
          <label class="sp-label">Category <button type="button" class="sp-inline-link" id="bt-managecats">manage</button></label>
          <select class="sp-select" name="category">
            <option value="" ${!p.category ? 'selected' : ''}>(none)</option>
            ${cats
              .map((c) => `<option ${p.category === c ? 'selected' : ''}>${esc(c)}</option>`)
              .join('')}
            <option value="__new">＋ New category…</option>
          </select>
          <input class="sp-input" name="newcat" placeholder="New category name" hidden />
          <label class="sp-label">Status</label>
          <select class="sp-select" name="status">
            ${STATUSES.map(
              (s) => `<option ${(p.status || 'Active') === s ? 'selected' : ''}>${s}</option>`
            ).join('')}
          </select>
          <label class="sp-label">Deadline</label>
          <input class="sp-input" type="date" name="deadline" value="${esc(p.deadline || '')}" />
          <label class="sp-label">Description</label>
          <textarea class="sp-input" name="description" rows="2">${esc(p.description || '')}</textarea>
          <label class="sp-label">Project notes</label>
          <textarea class="sp-input" name="pickup_note" rows="3" placeholder="Where you left off, links, reminders…">${esc(
            p.pickup_note || ''
          )}</textarea>`;

  const createFields = `
          <label class="sp-label">Category</label>
          <div class="bt-cat-chips">
            ${cats
              .map(
                (c) =>
                  `<button type="button" class="bt-chip${
                    selectedCategory === c ? ' is-sel' : ''
                  }" data-cat="${esc(c)}">${esc(c)}</button>`
              )
              .join('')}
          </div>`;

  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${existing ? 'Edit project' : 'New project'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-pform">
          <label class="sp-label">Title</label>
          <input class="sp-input" name="title" required value="${esc(p.title || '')}" />
          ${existing ? editFields : createFields}
          <div style="display:flex;gap:8px;margin-top:14px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Create'}</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
          ${
            existing && existing.role === 'owner'
              ? `<div style="display:flex;gap:8px;margin-top:18px">
            <button type="button" class="btn-sm btn-sm-ghost" data-archive>${
              existing.archived_at ? 'Unarchive' : 'Archive'
            }</button>
            <button type="button" class="btn-sm btn-danger" data-delete>Delete project</button>
          </div>`
              : ''
          }
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '[data-delete]', 'click', async () => {
    const ok = await btConfirm(
      `Delete “${existing.title}”? This removes its steps, supplies and timeline. It can't be undone.`,
      { danger: true, ok: 'Delete' }
    );
    if (!ok) return;
    try {
      await guard(() => API.deleteProject(existing.id));
    } catch {
      return;
    }
    close();
    state.view = 'home';
    state.project = null;
    renderApp();
  });
  on(overlay, '[data-archive]', 'click', async () => {
    const archiving = !existing.archived_at;
    if (archiving) {
      const ok = await btConfirm(
        `Archive “${existing.title}”? It leaves your project lists and any board listing is closed. You can bring it back any time.`,
        { ok: 'Archive' }
      );
      if (!ok) return;
    }
    try {
      await guard(() => API.updateProject(existing.id, { archived: archiving }));
    } catch {
      return;
    }
    close();
    if (archiving) {
      state.view = 'home';
      state.project = null;
      renderApp();
    } else {
      openProject(existing.id);
    }
  });
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  if (existing) {
    const catSel = overlay.querySelector('select[name=category]');
    const newCat = overlay.querySelector('input[name=newcat]');
    catSel.addEventListener('change', () => {
      newCat.hidden = catSel.value !== '__new';
      if (!newCat.hidden) newCat.focus();
    });
    on(overlay, '#bt-managecats', 'click', () =>
      openManageCategories(() => {
        const keep = catSel.value;
        catSel.innerHTML =
          `<option value="">(none)</option>` +
          state.categories.map((c) => `<option>${esc(c.name)}</option>`).join('') +
          `<option value="__new">＋ New category…</option>`;
        catSel.value = state.categories.some((c) => c.name === keep) ? keep : '';
      })
    );
  } else {
    on(overlay, '.bt-cat-chips [data-cat]', 'click', (e) => {
      const val = e.currentTarget.dataset.cat;
      selectedCategory = selectedCategory === val ? null : val;
      overlay
        .querySelectorAll('.bt-cat-chips [data-cat]')
        .forEach((b) => b.classList.toggle('is-sel', b.dataset.cat === selectedCategory));
    });
  }

  on(overlay, '#bt-pform', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);

    try {
      if (existing) {
        let category = f.get('category') || null;
        if (category === '__new') {
          const name = (f.get('newcat') || '').trim();
          if (!name) return toast('Name the new category');
          try {
            category = (await guard(() => API.createCategory(name))).category.name;
          } catch {
            return;
          }
        }
        const body = {
          title: f.get('title').trim(),
          category,
          status: f.get('status'),
          deadline: f.get('deadline') || null,
          description: f.get('description').trim() || null,
          pickup_note: f.get('pickup_note').trim() || null,
        };
        await guard(() => API.updateProject(existing.id, body));
        close();
        if (opts.onSaved) opts.onSaved();
        else openProject(existing.id);
      } else {
        const body = { title: f.get('title').trim(), category: selectedCategory };
        const { project } = await guard(() => API.createProject(body));
        if (opts.onCreate) {
          try {
            await opts.onCreate(project);
          } catch {
            /* non-fatal */
          }
        }
        close();
        openProject(project.id, { fresh: true });
      }
    } catch {
      /* toast already shown */
    }
  });
  mountModal(overlay);
  overlay.querySelector('input[name=title]').focus();
}

// ── Manage categories ─────────────────────────────────────────────────────
function openManageCategories(onDone) {
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">Categories</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <div id="bt-cat-list"></div>
        <div class="person-add">
          <label class="sp-label">Add a category</label>
          <div style="display:flex;gap:8px">
            <input class="sp-input" id="bt-cat-new" placeholder="Name" style="flex:1" />
            <button class="btn-sm btn-sm-sage" id="bt-cat-add">Add</button>
          </div>
        </div>
      </div>
    </div>
  `);
  const close = () => {
    unmountModal(overlay);
    if (onDone) onDone();
  };
  on(overlay, '.modal-close', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());

  const listEl = overlay.querySelector('#bt-cat-list');
  const paint = () => {
    listEl.replaceChildren();
    if (!state.categories.length) {
      listEl.appendChild(h('<div class="empty-section">No categories yet.</div>'));
    }
    state.categories.forEach((c) => {
      const row = h(`
        <div class="cat-row">
          <span class="cat-row-name">${esc(c.name)}</span>
          <span class="cat-row-actions">
            <button class="btn-sm btn-sm-ghost" data-rename>Rename</button>
            <button class="btn-sm btn-sm-ghost" data-del>Delete</button>
          </span>
        </div>
      `);
      on(row, '[data-rename]', 'click', async () => {
        const name = await btPrompt('Rename category', c.name);
        if (!name || name === c.name) return;
        await guard(() => API.renameCategory(c.id, name));
        await loadCategories();
        paint();
      });
      on(row, '[data-del]', 'click', async () => {
        const ok = await btConfirm(`Delete “${c.name}”? Projects using it become uncategorized.`, {
          danger: true,
          ok: 'Delete',
        });
        if (!ok) return;
        await guard(() => API.deleteCategory(c.id));
        await loadCategories();
        paint();
      });
      listEl.appendChild(row);
    });
  };

  on(overlay, '#bt-cat-add', 'click', async () => {
    const inp = overlay.querySelector('#bt-cat-new');
    const name = inp.value.trim();
    if (!name) return;
    try {
      await guard(() => API.createCategory(name));
    } catch {
      return;
    }
    inp.value = '';
    await loadCategories();
    paint();
  });

  mountModal(overlay);
  paint();
}

// ── People / sharing ──────────────────────────────────────────────────────
const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };

async function openPeople(bundle) {
  const projectId = bundle.project.id;
  const myRole = bundle.project.role;
  const isOwner = myRole === 'owner';

  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">People</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <div id="bt-people-body"><div class="empty">Loading…</div></div>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  mountModal(overlay);

  const body = overlay.querySelector('#bt-people-body');

  async function refresh() {
    let data;
    try {
      data = await guard(() => API.collaborators(projectId));
    } catch {
      close();
      return;
    }
    paint(data.collaborators || [], data.invites || []);
  }

  function paint(collabs, invites) {
    collabs.sort((a, b) => ROLE_RANK[b.role] - ROLE_RANK[a.role]);
    const meId = state.user.id;

    const rows = collabs
      .map((c) => {
        const me = c.user_id === meId;
        const name = esc(c.name || c.email);
        if (c.role === 'owner') {
          return `<div class="person"><div><div class="person-name">${name}${me ? ' (you)' : ''}</div>
            <div class="person-sub">${esc(c.email)} · owner</div></div></div>`;
        }
        if (!isOwner) {
          return `<div class="person"><div><div class="person-name">${name}${me ? ' (you)' : ''}</div>
            <div class="person-sub">${esc(c.email)} · ${esc(c.role)}</div></div></div>`;
        }
        return `<div class="person" data-uid="${c.user_id}">
          <div><div class="person-name">${name}</div><div class="person-sub">${esc(c.email)}</div></div>
          <div class="person-actions">
            <select class="sp-select person-role" style="width:auto;margin:0">
              <option value="editor" ${c.role === 'editor' ? 'selected' : ''}>editor</option>
              <option value="viewer" ${c.role === 'viewer' ? 'selected' : ''}>viewer</option>
            </select>
            <button class="btn-sm btn-sm-ghost" data-makeowner>Make owner</button>
            <button class="btn-sm btn-sm-ghost" data-remove>Remove</button>
          </div>
        </div>`;
      })
      .join('');

    const inviteRows = invites.length
      ? `<div class="person-group">Pending invites</div>` +
        invites
          .map(
            (i) =>
              `<div class="person"><div><div class="person-name">${esc(i.email)}</div>
              <div class="person-sub">invited as ${esc(i.role)} · joins when they sign in</div></div></div>`
          )
          .join('')
      : '';

    body.replaceChildren(
      h(`
      <div>
        <div class="person-list">${rows}${inviteRows}</div>
        ${
          isOwner
            ? `<div class="person-add">
                <label class="sp-label">Add someone</label>
                <input class="sp-input" id="bt-add-q" placeholder="Name or email" />
                <div id="bt-add-matches"></div>
                <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
                  <select class="sp-select" id="bt-add-role" style="width:auto;margin:0">
                    <option value="editor">editor</option>
                    <option value="viewer">viewer</option>
                  </select>
                  <button class="btn-sm btn-sm-sage" id="bt-add-go">Add</button>
                </div>
                <div class="person-sub" style="margin-top:6px">Type an email to invite someone without an account.</div>
              </div>`
            : ''
        }
      </div>
    `)
    );

    if (!isOwner) return;

    body.querySelectorAll('.person[data-uid]').forEach((row) => {
      const uid = row.dataset.uid;
      on(row, '.person-role', 'change', async (e) => {
        await guard(() => API.setCollaboratorRole(projectId, uid, e.target.value));
        toast('Role updated');
      });
      on(row, '[data-remove]', 'click', async () => {
        await guard(() => API.removeCollaborator(projectId, uid));
        refresh();
      });
      on(row, '[data-makeowner]', 'click', async () => {
        const name = row.querySelector('.person-name').textContent;
        if (!(await btConfirm(`Make ${name} the owner? You'll become an editor.`, { ok: 'Transfer' })))
          return;
        await guard(() => API.transferProject(projectId, uid));
        close();
        openProject(projectId); // reload — my role changed
      });
    });

    const q = body.querySelector('#bt-add-q');
    const matches = body.querySelector('#bt-add-matches');
    const go = body.querySelector('#bt-add-go');

    // "People you follow" — a shortcut list shown while the search box is empty.
    const followsBox = h('<div id="bt-add-follows"></div>');
    matches.after(followsBox);
    const collabIds = new Set(collabs.map((c) => c.user_id));
    (async () => {
      let following = [];
      try {
        following = (await API.listFollowing()).users || [];
      } catch {
        return;
      }
      following = following.filter((u) => !collabIds.has(u.id));
      if (!following.length) return;
      followsBox.appendChild(
        h('<div class="person-sub" style="margin-top:10px">People you follow</div>')
      );
      following.forEach((u) => {
        const btn = h(
          `<button class="btn-sm btn-sm-ghost bt-add-follow" style="display:block;width:100%;text-align:left;margin-top:4px">${esc(
            u.display_name || u.name || '@' + u.handle
          )} <span style="color:var(--text-muted)">@${esc(u.handle)}</span></button>`
        );
        btn.addEventListener('click', () => add({ userId: u.id }));
        followsBox.appendChild(btn);
      });
    })();

    let timer;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      const term = q.value.trim();
      matches.replaceChildren();
      followsBox.hidden = !!term;
      if (term.length < 2 || term.includes('@')) return;
      timer = setTimeout(async () => {
        let users = [];
        try {
          users = (await API.searchUsers(term)).users || [];
        } catch {
          return;
        }
        matches.replaceChildren(
          ...users.map((u) => {
            const btn = h(
              `<button class="btn-sm btn-sm-ghost" style="display:block;width:100%;text-align:left;margin-top:4px">${esc(
                u.name || '(unnamed)'
              )}</button>`
            );
            btn.addEventListener('click', () => add({ userId: u.id }));
            return btn;
          })
        );
      }, 250);
    });

    async function add(who) {
      const role = body.querySelector('#bt-add-role').value;
      try {
        await guard(() => API.addCollaborator(projectId, { ...who, role }));
      } catch {
        return;
      }
      q.value = '';
      matches.replaceChildren();
      refresh();
    }

    go.addEventListener('click', () => {
      const term = q.value.trim();
      if (!term) return;
      if (term.includes('@')) add({ email: term });
      else toast('Pick a person from the list, or type their email');
    });
  }

  refresh();
}

// ── Project detail ─────────────────────────────────────────────────────────
async function openProject(id, opts = {}) {
  state.view = 'project';
  state.project = null;
  state.detailTab = 'steps';
  state._focusStepsOnLoad = !!opts.fresh;
  renderApp();
  try {
    state.project = await guard(() => API.getProject(id));
  } catch {
    state.view = 'home';
    renderApp();
    return;
  }
  renderApp();
}

function renderProject(app) {
  app.replaceChildren();
  const b = state.project;
  if (!b) {
    app.appendChild(h('<div class="detail-body"><div class="empty">Loading…</div></div>'));
    return;
  }
  const p = b.project;
  const canEdit = p.role === 'owner' || p.role === 'editor';
  // Deep-linking straight to a project can land here before Home has loaded the
  // category list; fetch it once so the inline category picker is populated.
  if (canEdit && !state.categories.length && !state._catsLoaded) {
    state._catsLoaded = true;
    loadCategories().then(() => state.view === 'project' && renderApp());
  }
  // Progress counts leaf steps only — a container's state is derived from them.
  const leaves = b.steps.filter((s) => !b.steps.some((o) => o.parent_step_id === s.id));
  const done = leaves.filter((s) => s.completed).length;

  const setupItems = computeSetupItems(b, canEdit);
  const setupDone = setupItems ? setupItems.filter((i) => i.done).length : 0;

  const view = h(`
    <div>
      <div class="detail-strip" data-status="${esc(p.status)}"></div>
      <div class="detail-body">
        <div class="detail-topbar">
          <button class="detail-back" id="bt-back">${icon('back', 16)} Back</button>
          <button class="detail-back" id="bt-printproj">Print</button>
          <button class="detail-back" id="bt-dupproj">Duplicate</button>
          ${canEdit ? '<button class="detail-back" id="bt-editproj">Edit</button>' : ''}
          ${
            setupItems
              ? `<button class="bt-setup-tally" id="bt-setup-tally" aria-label="Setup progress: ${setupDone} of 5">${tallySvg(
                  setupDone,
                  5,
                  18
                )}${tallyLabel(setupDone, 5)}</button>`
              : ''
          }
        </div>
        <h1 class="detail-title${canEdit ? ' bt-editable' : ''}">${esc(p.title)}</h1>
        <div class="detail-meta">
          ${
            canEdit
              ? `<select class="bt-meta-select bt-status-select" data-status="${esc(
                  p.status
                )}" aria-label="Status">${STATUSES.map(
                  (s) => `<option ${p.status === s ? 'selected' : ''}>${esc(s)}</option>`
                ).join('')}</select>`
              : statusPill(p.status)
          }
          ${
            canEdit
              ? `<select class="bt-meta-select bt-cat-select" aria-label="Category">
                  <option value=""${!p.category ? ' selected' : ''}>+ category</option>
                  ${(p.category && !state.categories.some((c) => c.name === p.category)
                    ? [{ name: p.category }]
                    : []
                  )
                    .concat(state.categories)
                    .map(
                      (c) => `<option ${p.category === c.name ? 'selected' : ''}>${esc(c.name)}</option>`
                    )
                    .join('')}
                  <option value="__new">＋ New category…</option>
                </select>`
              : p.category
                ? `<span>${esc(p.category)}</span>`
                : ''
          }
          ${p.deadline ? `<span>due ${esc(fmtDate(p.deadline))}</span>` : ''}
          <button class="meta-people" id="bt-people">${icon('people', 16)} ${b.collaborators.length}${
            p.role !== 'owner' ? ` &middot; ${esc(p.role)}` : ''
          }</button>
          ${
            b.listing
              ? `<button class="meta-people" id="bt-board-listing">${icon(
                  'people',
                  16
                )} On the board${b.listing.status !== 'open' ? ` &middot; ${esc(b.listing.status)}` : ''}</button>`
              : p.role === 'owner'
                ? `<button class="meta-people" id="bt-board-list">${icon('people', 16)} List on the board</button>`
                : ''
          }
        </div>
        ${
          canEdit || p.description
            ? `<p class="detail-desc${canEdit ? ' bt-editable' : ''}${
                p.description ? '' : ' is-empty'
              }">${p.description ? esc(p.description) : 'Add a description'}</p>`
            : ''
        }
        <div class="pickup-box" id="bt-pickup-box"></div>
        ${
          leaves.length
            ? `<div class="bt-tally-wrap" id="bt-steps-tally" style="margin:14px 0">${tallySvg(
                done,
                leaves.length,
                32
              )}${tallyLabel(done, leaves.length, 'notched')}</div>`
            : ''
        }
        <button class="focus-detail-btn" id="bt-focus">${icon('candle')} Start a focus session</button>
        <div id="bt-sessions-slot"></div>
        <div class="detail-tabs">
          ${[
            ['steps', 'steps'],
            ['supplies', 'basket'],
            ['links', 'link'],
            ['timeline', 'quill'],
          ]
            .map(
              ([t, ic]) =>
                `<button class="detail-tab${state.detailTab === t ? ' active' : ''}" data-tab="${t}">${icon(
                  ic,
                  15
                )}${t[0].toUpperCase() + t.slice(1)}</button>`
            )
            .join('')}
        </div>
        <div id="bt-panel"></div>
      </div>
    </div>
  `);

  on(view, '#bt-back', 'click', () => {
    state.view = 'home';
    state.project = null;
    renderApp();
  });
  on(view, '#bt-focus', 'click', () => openFocusSession(state.project));
  on(view, '#bt-people', 'click', () => openPeople(state.project));
  on(view, '#bt-board-listing', 'click', () => b.listing && openListing(b.listing.id));
  on(view, '#bt-board-list', 'click', () =>
    openListingForm(p.id, null, (id) => openListing(id))
  );
  if (canEdit) on(view, '#bt-editproj', 'click', () => openProjectForm(p));
  if (setupItems)
    on(view, '#bt-setup-tally', 'click', (e) => {
      // Recomputed fresh rather than reusing the closed-over `setupItems`:
      // a step added via quick-add refreshes only the panel (refreshDetail),
      // so that closure can be stale by the time this popover opens.
      const items = computeSetupItems(state.project, canEdit);
      const list = h('<div></div>');
      items.forEach((item) => {
        const btn = h(`
          <button class="bt-popover-item${item.done ? ' is-done' : ''}"${item.done ? ' disabled' : ''}>
            <span class="bt-setup-check">${item.done ? '✓' : ''}</span>${esc(item.label)}
          </button>
        `);
        if (!item.done) {
          btn.addEventListener('click', async () => {
            pop.close();
            if (item.key === 'step') {
              state.detailTab = 'steps';
              view
                .querySelectorAll('.detail-tab')
                .forEach((t) => t.classList.toggle('active', t.dataset.tab === 'steps'));
              renderPanel(view.querySelector('#bt-panel'));
              const input = view.querySelector('.bt-quickadd-input');
              if (input) input.focus();
            } else if (item.key === 'category') {
              const sel = view.querySelector('.bt-cat-select');
              if (sel) sel.focus();
            } else if (item.key === 'description') {
              const el = view.querySelector('.detail-desc');
              if (el) el.click();
            } else if (item.key === 'deadline') {
              await openProjectForm(state.project.project);
              const el = document.querySelector('.modal-overlay input[name=deadline]');
              if (el) el.focus();
            }
          });
        }
        list.appendChild(btn);
      });
      list.appendChild(h('<div class="bt-popover-sep"></div>'));
      const claimBtn = h(
        '<button class="btn-sm btn-sm-sage" style="margin:8px 10px 4px">Save your project</button>'
      );
      claimBtn.addEventListener('click', () => {
        pop.close();
        openClaimForm();
      });
      list.appendChild(claimBtn);
      const pop = popover(e.currentTarget, list, { align: 'right' });
    });
  // Persist a project-field edit, then refetch the bundle and repaint.
  // refreshDetail() rebuilds only the panel, so after a step edit swaps
  // state.project these header handlers close over a stale bundle — always
  // re-read state.project on the way out rather than mutating the closed-over
  // one.
  // Caller supplies the error handling (inlineEdit wraps onSave in guard; the
  // <select> handlers guard explicitly).
  const saveProjectField = async (patch) => {
    await API.updateProject(p.id, patch);
    try {
      state.project = await API.getProject(p.id);
    } catch {
      /* keep the bundle we have */
    }
    renderApp();
  };
  if (canEdit)
    on(view, '.detail-title', 'click', (e) =>
      inlineEdit(e.currentTarget, {
        value: p.title,
        onSave: (title) => saveProjectField({ title }),
      })
    );
  if (canEdit)
    on(view, '.detail-desc', 'click', (e) =>
      inlineEdit(e.currentTarget, {
        value: p.description || '',
        multiline: true,
        placeholder: 'Add a description',
        onSave: (description) => saveProjectField({ description: description || null }),
      })
    );
  if (canEdit) {
    on(view, '.bt-status-select', 'change', async (e) => {
      const becomingDone = e.currentTarget.value === 'Done' && p.status !== 'Done';
      try {
        if (becomingDone) {
          view.querySelector('.detail-strip')?.classList.add('is-done-flourish');
          view.querySelector('.detail-title')?.classList.add('is-checking');
          await Promise.all([
            guard(() => saveProjectField({ status: e.currentTarget.value })),
            new Promise((r) => setTimeout(r, 420)),
          ]);
        } else {
          await guard(() => saveProjectField({ status: e.currentTarget.value }));
        }
      } catch {
        e.currentTarget.value = state.project.project.status;
      }
    });
    on(view, '.bt-cat-select', 'change', async (e) => {
      const sel = e.currentTarget;
      const revert = () => (sel.value = state.project.project.category || '');
      let category;
      if (sel.value === '__new') {
        const name = await btPrompt('New category');
        if (!name) return revert();
        try {
          category = (await guard(() => API.createCategory(name))).category.name;
          await loadCategories(); // so the new one is an option everywhere
        } catch {
          return revert();
        }
      } else {
        category = sel.value || null;
      }
      try {
        await guard(() => saveProjectField({ category }));
      } catch {
        revert();
      }
    });
  }
  view.querySelector('#bt-sessions-slot').appendChild(sessionsBlock(b));
  on(view, '#bt-printproj', 'click', () => window.open('/api/projects/' + p.id + '/print', '_blank'));
  on(view, '#bt-dupproj', 'click', async () => {
    const ok = await btConfirm(
      `Duplicate “${p.title}”? Its steps, supplies and links copy into a new project you own — the timeline and collaborators don't come along.`,
      { ok: 'Duplicate' }
    );
    if (!ok) return;
    let res;
    try {
      res = await guard(() => API.duplicateProject(p.id));
    } catch {
      return;
    }
    toast('Project duplicated');
    openProject(res.id);
  });
  renderPickup(view.querySelector('#bt-pickup-box'), canEdit);
  on(view, '[data-tab]', 'click', (e) => {
    state.detailTab = e.currentTarget.dataset.tab;
    view
      .querySelectorAll('.detail-tab')
      .forEach((t) => t.classList.toggle('active', t.dataset.tab === state.detailTab));
    renderPanel(view.querySelector('#bt-panel'));
  });

  app.appendChild(view);
  renderPanel(view.querySelector('#bt-panel'));
  if (state._focusStepsOnLoad) {
    state._focusStepsOnLoad = false;
    const input = view.querySelector('.bt-quickadd-input');
    if (input) input.focus();
  }
}

function renderPanel(panel) {
  const b = state.project;
  const p = b.project;
  const canEdit = p.role === 'owner' || p.role === 'editor';
  panel.replaceChildren();

  if (state.detailTab === 'steps') panel.appendChild(stepsPanel(b, canEdit));
  else if (state.detailTab === 'supplies') panel.appendChild(suppliesPanel(b, canEdit));
  else if (state.detailTab === 'links') panel.appendChild(linksPanel(b, canEdit));
  else panel.appendChild(timelinePanel(b, canEdit));
}

// Refetch the project bundle and rebuild the open panel (header counts included).
async function refreshDetail() {
  try {
    state.project = await guard(() => API.getProject(state.project.project.id));
  } catch {
    return;
  }
  const panel = document.getElementById('bt-panel');
  if (panel) renderPanel(panel);
  refreshSetupTallyBadge();
  refreshStepsTallyBadge();
}

// Patches the project-detail header's steps tally in place after a
// panel-only refresh (refreshDetail rebuilds #bt-panel, not the header it
// lives in — same reason refreshSetupTallyBadge exists). Reads the
// previously-rendered count straight off the outgoing DOM node so the newly
// completed group-of-5 mark, if any, gets its `is-flourish` class.
function refreshStepsTallyBadge() {
  const wrap = document.getElementById('bt-steps-tally');
  if (!wrap) return;
  const b = state.project;
  const leaves = b.steps.filter((s) => !b.steps.some((o) => o.parent_step_id === s.id));
  if (!leaves.length) return;
  const done = leaves.filter((s) => s.completed).length;
  const prevSvg = wrap.querySelector('.bt-tally');
  const flourishFrom = prevSvg ? Number(prevSvg.dataset.done) : done;
  wrap.innerHTML =
    tallySvg(done, leaves.length, 32, flourishFrom) + tallyLabel(done, leaves.length, 'notched');
}

// Patches the setup-tally topbar badge in place after a panel-only refresh
// (refreshDetail rebuilds #bt-panel, not the header it lives in).
function refreshSetupTallyBadge() {
  const badge = document.getElementById('bt-setup-tally');
  if (!badge) return;
  const b = state.project;
  const canEdit = b.project.role === 'owner' || b.project.role === 'editor';
  const items = computeSetupItems(b, canEdit);
  if (!items) return;
  const setupDone = items.filter((i) => i.done).length;
  badge.innerHTML = tallySvg(setupDone, 5, 18) + tallyLabel(setupDone, 5);
  badge.setAttribute('aria-label', `Setup progress: ${setupDone} of 5`);
}

// "Project notes" — a freeform scratch area for the project, editable inline.
// Stored in projects.pickup_note (column kept; only the label changed).
function renderPickup(box, canEdit) {
  const p = state.project.project;
  const show = () => {
    box.replaceChildren(
      h(`
      <div>
        <div class="pickup-label">Project notes${canEdit ? ' <span class="pickup-edit-hint">edit</span>' : ''}</div>
        <div class="pickup-text">${
          p.pickup_note ? esc(p.pickup_note) : '<span style="color:var(--text-faint)">No notes yet — tap to add</span>'
        }</div>
      </div>
    `)
    );
    if (canEdit) box.querySelector('.pickup-text').addEventListener('click', edit);
    if (canEdit) box.querySelector('.pickup-edit-hint').addEventListener('click', edit);
  };
  const edit = () => {
    box.replaceChildren(
      h(`
      <div>
        <div class="pickup-label">Project notes</div>
        <textarea class="pickup-input" rows="4">${esc(p.pickup_note || '')}</textarea>
        <div class="pickup-edit-actions">
          <button class="btn-sm btn-sm-sage" data-save>Save</button>
          <button class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
        </div>
      </div>
    `)
    );
    const ta = box.querySelector('.pickup-input');
    ta.focus();
    on(box, '[data-cancel]', 'click', show);
    on(box, '[data-save]', 'click', async () => {
      const note = ta.value.trim() || null;
      try {
        await guard(() => API.updateProject(p.id, { pickup_note: note }));
      } catch {
        return;
      }
      p.pickup_note = note;
      show();
    });
  };
  show();
}

function sectionHeader(label, count, onAdd, iconName) {
  const el = h(`
    <div class="section-header">
      <span class="section-label">${iconName ? icon(iconName, 14) : ''}${label}${count != null ? ` <span class="section-count">${count}</span>` : ''}</span>
      ${onAdd ? `<button class="btn-section-add" aria-label="Add">${icon('plus', 14)}</button>` : ''}
    </div>
  `);
  if (onAdd) on(el, '.btn-section-add', 'click', onAdd);
  return el;
}

// steps
function stepsPanel(b, canEdit) {
  const wrap = h('<div class="detail-panel"></div>');
  const rerender = refreshDetail;
  const tree = stepTree(b.steps);
  let open = tree.top.filter((s) => !s.completed);
  const done = tree.top.filter((s) => s.completed);

  const multiPerson = (b.collaborators || []).length > 1;
  if (multiPerson) {
    // Drop a stale filter that points at someone no longer on this project
    // (switched projects, or the collaborator was removed) so it can't silently
    // empty the list with no active chip to explain why.
    const af0 = state.stepFilterAssignee;
    if (af0 && af0 !== 'all' && af0 !== 'me' && !b.collaborators.some((c) => c.user_id === af0)) {
      state.stepFilterAssignee = 'all';
    }
    const af = state.stepFilterAssignee || 'all';
    const wanted = af === 'me' ? state.me.user.id : af;
    if (af !== 'all') {
      const hit = (st) => st.assignee_id === wanted;
      open = open.filter((s) => hit(s) || tree.kidsOf(s.id).some(hit));
    }
    wrap.appendChild(assigneeFilterRow(b));
  }

  wrap.appendChild(
    sectionHeader('Steps', open.length, canEdit ? () => openStepForm(b, null, rerender) : null, 'steps')
  );

  const listEl = h('<div></div>');
  if (!b.steps.length) {
    listEl.appendChild(
      h(`<div class="empty-section">${canEdit ? 'No steps yet — add the first one.' : 'No steps yet.'}</div>`)
    );
  } else if (!open.length && multiPerson && state.stepFilterAssignee !== 'all') {
    listEl.appendChild(h('<div class="empty-section">No open steps for that person.</div>'));
  }
  open.forEach((s) => listEl.appendChild(stepBlock(b, s, tree, canEdit, rerender)));
  wrap.appendChild(listEl);

  if (canEdit) wrap.appendChild(quickAddRow(b, rerender));

  if (done.length) {
    const toggle = h(`<button class="done-toggle">Completed (${done.length})</button>`);
    const doneList = h('<div hidden></div>');
    done.forEach((s) => doneList.appendChild(stepBlock(b, s, tree, canEdit, rerender)));
    toggle.addEventListener('click', () => {
      doneList.hidden = !doneList.hidden;
      toggle.classList.toggle('open', !doneList.hidden);
    });
    wrap.appendChild(toggle);
    wrap.appendChild(doneList);
  }
  return wrap;
}

// "Everyone · Me · <name>…" — narrows the step list by assignee. Shown only on
// projects with more than one collaborator.
function assigneeFilterRow(b) {
  const cur = state.stepFilterAssignee || 'all';
  const opts = [
    ['all', 'Everyone'],
    ['me', 'Me'],
    ...(b.collaborators || [])
      .filter((c) => c.user_id !== state.me.user.id)
      .map((c) => [c.user_id, c.name || (c.email ? c.email.split('@')[0] : '@?')]),
  ];
  const rowEl = h('<div class="tabs bt-assignee-filter" style="margin-bottom:10px"></div>');
  opts.forEach(([v, label]) => {
    const bn = h(`<button class="tab${cur === v ? ' active' : ''}">${esc(label)}</button>`);
    bn.addEventListener('click', () => {
      state.stepFilterAssignee = v;
      const panel = document.getElementById('bt-panel');
      if (panel) renderPanel(panel);
    });
    rowEl.appendChild(bn);
  });
  return rowEl;
}

// A top-level step plus, if it's a container, its sub-steps indented beneath.
function stepBlock(b, s, tree, canEdit, rerender) {
  const kids = tree.kidsOf(s.id);
  const block = h('<div class="step-block"></div>');
  block.appendChild(stepRow(b, s, canEdit, rerender, { kids }));
  if (kids.length) {
    const sub = h('<div class="substeps"></div>');
    kids.forEach((k) => sub.appendChild(stepRow(b, k, canEdit, rerender, { isChild: true })));
    block.appendChild(sub);
  }
  return block;
}

function stepRow(b, s, canEdit, rerender, opts = {}) {
  const { kids = [], isChild = false } = opts;
  const isContainer = kids.length > 0;
  const shownEst = isContainer
    ? kids.reduce((n, k) => n + (k.estimate_minutes || 0), 0)
    : s.estimate_minutes || 0;

  const hitDue = canEdit && !isContainer;
  const bits = [];
  if (s.due_date)
    bits.push(
      `<span class="bt-sub-due${hitDue ? ' bt-sub-hit' : ''}">due ${esc(fmtDate(s.due_date))}</span>`
    );
  if (isContainer)
    bits.push(`<span>${kids.filter((k) => k.completed).length}/${kids.length} done</span>`);
  if (shownEst) {
    const estTxt = (isContainer ? '≈ ' : '~') + esc(fmtDuration(shownEst));
    bits.push(
      hitDue ? `<span class="bt-sub-est bt-sub-hit">${estTxt}</span>` : `<span>${estTxt}</span>`
    );
  }
  if (!isContainer && s.notes) bits.push(`<span>${esc(s.notes)}</span>`);

  const boxDisabled = !canEdit || isContainer;
  const showBash = canEdit && !isChild;
  // Leaf steps: tap the title to rename inline; the "⋯" opens the full editor
  // (notes / estimate / delete). Containers keep the tap-to-open-sheet path.
  const inlineTitle = canEdit && !isContainer;
  const multiPerson = (b.collaborators || []).length > 1;
  const assigneeNm = s.assignee_id ? collabName(b, s.assignee_id) : null;
  const showAssignee = multiPerson || !!s.assignee_id;
  const assigneeHtml = !showAssignee
    ? ''
    : assigneeNm
      ? `<button class="step-assignee" title="Assigned to ${esc(assigneeNm)}" aria-label="Assigned to ${esc(
          assigneeNm
        )}">${avatarEl(assigneeNm)}</button>`
      : canEdit
        ? `<button class="step-assignee step-assignee-empty" title="Assign" aria-label="Assign this step">+</button>`
        : '';
  const row = h(`
    <div class="check-row${s.completed ? ' checked' : ''}${isChild ? ' is-child' : ''}${
      isContainer ? ' is-container' : ''
    }">
      <button class="checkbox" ${s.completed ? 'aria-checked="true"' : ''} ${
        boxDisabled ? 'disabled' : ''
      }>${s.completed ? icon('check', 24) : ''}</button>
      <div class="check-content${canEdit && !inlineTitle ? ' tappable' : ''}">
        <div class="check-title${inlineTitle ? ' bt-editable' : ''}">${esc(s.title)}</div>
        ${bits.length ? `<div class="check-sub">${bits.join(' · ')}</div>` : ''}
      </div>
      ${assigneeHtml}
      ${
        showBash
          ? `<button class="step-bash" title="${
              isContainer ? 'Add sub-steps' : 'Break into steps'
            }" aria-label="Break into steps">${icon('steps', 18)}</button>`
          : ''
      }
      ${
        inlineTitle
          ? `<button class="step-more" title="More" aria-label="Step options">${icon('more', 18)}</button>`
          : ''
      }
    </div>
  `);
  if (canEdit) {
    if (!isContainer) {
      on(row, '.checkbox', 'click', async (e) => {
        e.stopPropagation();
        const box = e.currentTarget;
        const completing = !s.completed;
        if (completing) {
          // Optimistic pop: paint the checked state immediately and hold it
          // for a beat so the animation reads, but undo the paint if the
          // save turns out to have failed (guard() already toasted).
          box.classList.add('is-checking');
          box.innerHTML = icon('check', 24);
          try {
            await Promise.all([
              guard(() => API.updateStep(b.project.id, s.id, { completed: true })),
              new Promise((r) => setTimeout(r, 260)),
            ]);
          } catch {
            box.classList.remove('is-checking');
            box.innerHTML = '';
            return;
          }
        } else {
          await guard(() => API.updateStep(b.project.id, s.id, { completed: false }));
        }
        rerender();
      });
    }
    if (inlineTitle) {
      on(row, '.check-title', 'click', (e) => {
        e.stopPropagation();
        inlineEdit(e.currentTarget, {
          value: s.title,
          onSave: async (title) => {
            await API.updateStep(b.project.id, s.id, { title });
            rerender();
          },
        });
      });
      on(row, '.step-more', 'click', (e) => {
        e.stopPropagation();
        openStepForm(b, s, rerender, { isContainer });
      });
      on(row, '.bt-sub-due', 'click', (e) => {
        e.stopPropagation();
        const pop = popover(
          e.currentTarget,
          dueChips({
            value: s.due_date,
            onChange: async (v) => {
              pop.close();
              try {
                await guard(() => API.updateStep(b.project.id, s.id, { due_date: v }));
              } catch {
                return;
              }
              rerender();
            },
          }),
          { align: 'left' }
        );
      });
      on(row, '.bt-sub-est', 'click', (e) => {
        e.stopPropagation();
        const curIdx = s.estimate_minutes ? STEP_ESTIMATES.indexOf(s.estimate_minutes) + 1 : 0;
        const menu = h('<div></div>');
        STEP_ESTIMATE_LABELS.forEach((label, idx) => {
          const item = h(
            `<button class="bt-popover-item${idx === curIdx ? ' is-sel' : ''}">${esc(label)}</button>`
          );
          item.addEventListener('click', async () => {
            pop.close();
            const mins = idx > 0 ? STEP_ESTIMATES[idx - 1] : null;
            try {
              await guard(() => API.updateStep(b.project.id, s.id, { estimate_minutes: mins }));
            } catch {
              return;
            }
            rerender();
          });
          menu.appendChild(item);
        });
        const pop = popover(e.currentTarget, menu, { align: 'left' });
      });
    } else {
      on(row, '.check-content', 'click', () => openStepForm(b, s, rerender, { isContainer }));
    }
    on(row, '.step-assignee', 'click', (e) => {
      e.stopPropagation();
      openAssigneeMenu(e.currentTarget, b, s, rerender);
    });
    if (showBash) {
      on(row, '.step-bash', 'click', (e) => {
        e.stopPropagation();
        openBashForm(b, s, rerender, { existing: isContainer });
      });
    }
  }
  return row;
}

// Persistent inline add at the foot of the step list. Enter adds a step and
// keeps focus; a pasted multi-line value adds one step per line.
function quickAddRow(b, done) {
  const form = h(`
    <form class="bt-quickadd">
      <textarea class="bt-quickadd-input" rows="1" placeholder="+ add a step" aria-label="Add a step"></textarea>
    </form>
  `);
  const input = form.querySelector('textarea');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const lines = input.value.split('\n').map((t) => t.trim()).filter(Boolean);
    if (!lines.length) return;
    // Setup-tally flourish (docs/plan.md part F): the one line of celebration
    // copy it calls for, gated to the moment this checks off "add a step".
    const firstStepEver = !state.me.user.email && !b.steps.length;
    input.disabled = true;
    try {
      for (const line of lines) await guard(() => API.addStep(b.project.id, { title: line }));
    } catch {
      input.disabled = false;
      return;
    }
    input.value = '';
    input.disabled = false;
    if (firstStepEver) toast('First mark made.');
    await done();
    const next = document.querySelector('.bt-quickadd-input');
    if (next) next.focus();
  });
  return form;
}

// ISO date N days from today; weekend = the coming Saturday (today if Saturday).
function isoInDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
function isoWeekend() {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7));
  return d.toISOString().slice(0, 10);
}

// A "due date" control: quick chips + a native date input. `onChange(iso|null)`
// fires on every pick. Pass `name` to make the date input a form field (the
// step sheet reads it on submit); omit it for standalone use (the popover).
function dueChips({ value = '', name, onChange } = {}) {
  const wrap = h(`
    <div class="bt-due">
      <div class="bt-date-chips">
        <button type="button" class="bt-chip" data-days="0">Today</button>
        <button type="button" class="bt-chip" data-days="1">Tomorrow</button>
        <button type="button" class="bt-chip" data-weekend>This weekend</button>
        <button type="button" class="bt-chip" data-days="7">Next week</button>
        <button type="button" class="bt-chip bt-chip-clear" data-clear>Clear</button>
      </div>
      <input class="sp-input" type="date" value="${esc(value || '')}" />
    </div>
  `);
  const dateInput = wrap.querySelector('input[type=date]');
  if (name) dateInput.name = name;
  const set = (v) => {
    dateInput.value = v;
    if (onChange) onChange(v || null);
  };
  on(wrap, '.bt-chip[data-days]', 'click', (e) => set(isoInDays(Number(e.currentTarget.dataset.days))));
  on(wrap, '.bt-chip[data-weekend]', 'click', () => set(isoWeekend()));
  on(wrap, '.bt-chip[data-clear]', 'click', () => set(''));
  dateInput.addEventListener('change', () => onChange && onChange(dateInput.value || null));
  return wrap;
}

function openStepForm(b, existing, done, opts = {}) {
  const s = existing || {};
  const isContainer = !!opts.isContainer;
  const estIdx = s.estimate_minutes ? STEP_ESTIMATES.indexOf(s.estimate_minutes) + 1 : 0;
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${existing ? 'Edit step' : 'Add step'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-sform">
          <label class="sp-label">Step</label>
          <input class="sp-input" name="title" required value="${esc(s.title || '')}" />
          <label class="sp-label">Due date</label>
          <div id="bt-due-slot"></div>
          <label class="sp-label">Notes</label>
          <textarea class="sp-input" name="notes" rows="2">${esc(s.notes || '')}</textarea>
          ${
            isContainer
              ? ''
              : `<label class="sp-label">Time needed</label>
          <div class="bt-est">
            <input type="range" class="bt-est-slider" min="0" max="7" step="1" value="${estIdx}" />
            <span class="bt-est-label"></span>
          </div>`
          }
          <div style="display:flex;gap:8px;margin-top:14px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Add'}</button>
            ${existing ? '<button type="button" class="btn-sm btn-sm-ghost" data-del>Delete</button>' : ''}
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  overlay
    .querySelector('#bt-due-slot')
    .replaceWith(dueChips({ value: s.due_date, name: 'due_date' }));

  const slider = overlay.querySelector('.bt-est-slider');
  if (slider) {
    const label = overlay.querySelector('.bt-est-label');
    const sync = () => (label.textContent = STEP_ESTIMATE_LABELS[Number(slider.value)]);
    slider.addEventListener('input', sync);
    sync();
  }

  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '[data-del]', 'click', async () => {
    const msg = isContainer
      ? `Delete “${s.title}” and all its sub-steps?`
      : `Delete “${s.title}”?`;
    if (!(await btConfirm(msg, { danger: true, ok: 'Delete' }))) return;
    await guard(() => API.deleteStep(b.project.id, existing.id));
    close();
    done();
  });
  on(overlay, '#bt-sform', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      title: f.get('title').trim(),
      due_date: f.get('due_date') || null,
      notes: f.get('notes').trim() || null,
    };
    if (!isContainer) {
      const idx = slider ? Number(slider.value) : 0;
      body.estimate_minutes = idx > 0 ? STEP_ESTIMATES[idx - 1] : null;
    }
    if (existing) await guard(() => API.updateStep(b.project.id, existing.id, body));
    else await guard(() => API.addStep(b.project.id, body));
    close();
    done();
  });
  mountModal(overlay);
  overlay.querySelector('input[name=title]').focus();
}

// Break a step into sub-steps (or add more to an existing container).
function openBashForm(b, step, done, opts = {}) {
  const adding = !!opts.existing;
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header">
          <span class="modal-title">${adding ? 'Add sub-steps' : 'Break into steps'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button>
        </div>
        <form id="bt-bashform">
          <p class="bt-bash-parent">${esc(step.title)}</p>
          <label class="sp-label">One sub-step per line</label>
          <textarea class="sp-input" name="titles" rows="5" placeholder="cut out pieces&#10;decide on pattern&#10;sew the seams"></textarea>
          <div style="display:flex;gap:8px;margin-top:14px">
            <button type="submit" class="btn-sm btn-sm-sage">${adding ? 'Add' : 'Break it up'}</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '#bt-bashform', 'submit', async (e) => {
    e.preventDefault();
    const titles = new FormData(e.target)
      .get('titles')
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean);
    if (!titles.length) {
      toast('Add at least one line');
      return;
    }
    await guard(() => API.bashStep(b.project.id, step.id, titles));
    close();
    done();
  });
  mountModal(overlay);
  overlay.querySelector('textarea').focus();
}

// supplies
function suppliesPanel(b, canEdit) {
  const wrap = h('<div class="detail-panel"></div>');
  const listEl = h('<div></div>');
  const rerender = refreshDetail;
  const fill = () => {
    listEl.replaceChildren();
    if (!b.supplies.length) listEl.appendChild(h('<div class="empty-section">No supplies yet.</div>'));
    b.supplies.forEach((s) => listEl.appendChild(supplyRow(b, s, canEdit, rerender)));
  };
  wrap.appendChild(
    sectionHeader(
      'Supplies',
      b.supplies.length,
      canEdit ? () => openSupplyForm(b, null, rerender) : null,
      'basket'
    )
  );
  wrap.appendChild(listEl);
  fill();
  return wrap;
}

function supplyRow(b, s, canEdit, rerender) {
  const bits = [];
  if (s.cost != null) bits.push('$' + Number(s.cost).toFixed(2));
  if (s.source) bits.push(esc(s.source));
  const row = h(`
    <div class="check-row${s.acquired ? ' checked' : ''}">
      <button class="checkbox" ${s.acquired ? 'aria-checked="true"' : ''} ${canEdit ? '' : 'disabled'}>${
        s.acquired ? icon('check', 24) : ''
      }</button>
      <div class="check-content${canEdit ? ' tappable' : ''}">
        <div class="check-title">${esc(s.name)}</div>
        ${bits.length || s.url ? `<div class="check-sub">${bits.join(' · ')}${
          s.url ? ` · <a href="${esc(s.url)}" target="_blank" rel="noopener">link</a>` : ''
        }</div>` : ''}
      </div>
    </div>
  `);
  if (canEdit) {
    on(row, '.checkbox', 'click', async (e) => {
      const box = e.currentTarget;
      const acquiring = !s.acquired;
      if (acquiring) {
        box.classList.add('is-checking');
        box.innerHTML = icon('check', 24);
        try {
          await Promise.all([
            guard(() => API.updateSupply(b.project.id, s.id, { acquired: true })),
            new Promise((r) => setTimeout(r, 260)),
          ]);
        } catch {
          box.classList.remove('is-checking');
          box.innerHTML = '';
          return;
        }
      } else {
        await guard(() => API.updateSupply(b.project.id, s.id, { acquired: false }));
      }
      rerender();
    });
    on(row, '.check-content', 'click', (e) => {
      if (e.target.tagName === 'A') return; // let the link work
      openSupplyForm(b, s, rerender);
    });
  }
  return row;
}

function openSupplyForm(b, existing, done) {
  const s = existing || {};
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${existing ? 'Edit supply' : 'Add supply'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-supform">
          <label class="sp-label">Item</label>
          <input class="sp-input" name="name" required value="${esc(s.name || '')}" />
          <label class="sp-label">Est. cost</label>
          <input class="sp-input" type="number" step="0.01" min="0" name="cost" value="${
            s.cost != null ? esc(s.cost) : ''
          }" />
          <label class="sp-label">Source</label>
          <input class="sp-input" name="source" value="${esc(s.source || '')}" placeholder="Store or maker" />
          <label class="sp-label">Link</label>
          <input class="sp-input" type="url" name="url" value="${esc(s.url || '')}" />
          <label style="display:flex;gap:8px;align-items:center;margin:10px 0;font-size:16px">
            <input class="bt-checkbox" type="checkbox" name="acquired" ${s.acquired ? 'checked' : ''} /> Have it
          </label>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Add'}</button>
            ${existing ? '<button type="button" class="btn-sm btn-sm-ghost" data-del>Delete</button>' : ''}
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '[data-del]', 'click', async () => {
    await guard(() => API.deleteSupply(b.project.id, existing.id));
    close();
    done();
  });
  on(overlay, '#bt-supform', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      name: f.get('name').trim(),
      cost: f.get('cost') ? Number(f.get('cost')) : null,
      source: f.get('source').trim() || null,
      url: f.get('url').trim() || null,
      acquired: f.get('acquired') === 'on',
    };
    if (existing) await guard(() => API.updateSupply(b.project.id, existing.id, body));
    else await guard(() => API.addSupply(b.project.id, body));
    close();
    done();
  });
  mountModal(overlay);
  overlay.querySelector('input[name=name]').focus();
}

// links
function linksPanel(b, canEdit) {
  const wrap = h('<div class="detail-panel"></div>');
  const listEl = h('<div></div>');
  const rerender = refreshDetail;
  const fill = () => {
    listEl.replaceChildren();
    if (!b.links.length) {
      listEl.appendChild(h('<div class="empty-section">No links yet.</div>'));
    } else {
      b.links.forEach((l) => listEl.appendChild(linkRow(b, l, canEdit, rerender)));
    }
    if (canEdit) listEl.appendChild(linkAddRow(b, rerender));
  };
  wrap.appendChild(
    sectionHeader('Links', b.links.length, canEdit ? () => openLinkForm(b, null, rerender) : null, 'link')
  );
  wrap.appendChild(listEl);
  fill();
  return wrap;
}

function linkRow(b, l, canEdit, rerender) {
  const label = l.title || linkHost(l.url);
  // Sub-line: the note if there is one; otherwise the hostname, but only when
  // the label isn't already the hostname (an untitled link needs nothing more).
  const sub = l.note || (l.title ? linkHost(l.url) : '');
  const row = h(`
    <div class="check-row link-row">
      <span class="link-ic">${icon('link', 18)}</span>
      <div class="check-content">
        <a class="check-title link-title" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>
        ${sub ? `<div class="check-sub">${esc(sub)}</div>` : ''}
      </div>
      ${canEdit ? `<button class="link-edit" aria-label="Edit link">${icon('chevron', 16)}</button>` : ''}
    </div>
  `);
  if (canEdit) on(row, '.link-edit', 'click', () => openLinkForm(b, l, rerender));
  return row;
}

// Persistent "paste a URL" row at the foot of the list — no modal for the
// common case. A pasted title is optional; Enter or the button adds it.
function linkAddRow(b, done) {
  const row = h(`
    <form class="bt-quickadd link-add">
      <input class="bt-quickadd-input link-add-url" type="url" inputmode="url"
        placeholder="Paste a link…" aria-label="Link URL" />
    </form>
  `);
  on(row, 'form', 'submit', async (e) => {
    e.preventDefault();
    const url = row.querySelector('.link-add-url').value.trim();
    if (!url) return;
    await guard(() => API.addLink(b.project.id, { url }));
    done();
  });
  return row;
}

function openLinkForm(b, existing, done) {
  const l = existing || {};
  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${existing ? 'Edit link' : 'Add link'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-linkform">
          <label class="sp-label">Link</label>
          <input class="sp-input" name="url" type="url" inputmode="url" required
            placeholder="https://…" value="${esc(l.url || '')}" />
          <label class="sp-label">Title</label>
          <input class="sp-input" name="title" value="${esc(l.title || '')}"
            placeholder="Optional — shows the site name if blank" />
          <label class="sp-label">Note</label>
          <textarea class="sp-input" name="note" rows="2" placeholder="Optional — why this matters">${esc(l.note || '')}</textarea>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Add'}</button>
            ${existing ? '<button type="button" class="btn-sm btn-sm-ghost" data-del>Delete</button>' : ''}
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '[data-del]', 'click', async () => {
    await guard(() => API.deleteLink(b.project.id, existing.id));
    close();
    done();
  });
  on(overlay, '#bt-linkform', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = {
      url: f.get('url').trim(),
      title: f.get('title').trim() || null,
      note: f.get('note').trim() || null,
    };
    if (existing) await guard(() => API.updateLink(b.project.id, existing.id, body));
    else await guard(() => API.addLink(b.project.id, body));
    close();
    done();
  });
  mountModal(overlay);
  overlay.querySelector('input[name=url]').focus();
}

// timeline / journal
function timelinePanel(b, canEdit) {
  const wrap = h('<div class="detail-panel"></div>');
  wrap.appendChild(h(`<div class="section-header"><span class="section-label">${icon('quill', 14)}Timeline</span></div>`));

  if (canEdit) {
    const form = h(`
      <div class="journal-add-form">
        <textarea id="bt-journal" rows="2" placeholder="What's going on with this project?"></textarea>
        <div style="margin-top:8px"><button class="btn-sm btn-sm-amethyst" id="bt-journal-add">Add note</button></div>
      </div>
    `);
    on(form, '#bt-journal-add', 'click', async () => {
      const ta = form.querySelector('#bt-journal');
      const text = ta.value.trim();
      if (!text) return;
      await guard(() => API.addJournal(b.project.id, text));
      refreshDetail();
    });
    wrap.appendChild(form);
  }

  if (!b.journal.length) {
    wrap.appendChild(h('<div class="empty-section">No entries yet.</div>'));
  } else {
    b.journal.forEach((j) => {
      wrap.appendChild(
        h(`
        <div class="due-row" style="align-items:flex-start">
          <div class="due-row-content">
            <div class="due-row-sub">${esc(j.author_name || '')} · ${esc(timeAgo(j.created_at))}</div>
            <div class="due-row-title" style="white-space:pre-wrap;font-weight:400">${esc(j.text)}</div>
          </div>
        </div>
      `)
      );
    });
  }
  return wrap;
}

// ── Shuffle (formerly Inbox) ─────────────────────────────────────────────────
// One outstanding "box" at a time, weighted towards recently-touched projects
// but eventually covering everything. See docs/plan.md, "Planned: Shuffle —
// the Inbox rebrand". The capture box below is the one thing carried over
// unchanged from the old Inbox.
const SHUFFLE_PROMPT = {
  inbox_unsorted: 'What should this become?',
  project_no_category: 'No category yet.',
  project_no_deadline: 'No deadline set.',
  project_no_description: 'No description yet.',
  project_no_steps: "What's the first step?",
  project_next_step_no_note: "What's the next action?",
  project_looks_done: 'Every step is checked off.',
};

// Skip ("not now") is always offered; dismiss ("not applicable") is not
// offered for inbox_unsorted since Delete already covers that outcome.
// `resolve(message)` (from renderShuffleCard) flashes a short confirmation
// in place of the prompt before drawing the next card.
function shuffleFooter(boxKey, resolve, primaryButtons, { dismiss = true } = {}) {
  const row = h('<div class="shuffle-actions"></div>');
  primaryButtons.forEach((btn) => row.appendChild(btn));
  // A fast double-click (skip, or skip+dismiss together) fired two in-flight
  // requests plus two redraws that could resolve out of order, the second
  // (correct) draw sometimes overwritten by the stale first one. Neither
  // button can fire once either has, until the card is replaced or the call
  // fails.
  let busy = false;
  const skip = h('<button type="button" class="btn-sm btn-sm-ghost">Skip</button>');
  skip.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      await guard(() => API.shuffleSkip(boxKey));
    } catch {
      busy = false;
      return;
    }
    resolve('Skipped.');
  });
  row.appendChild(skip);
  if (dismiss) {
    const na = h('<button type="button" class="btn-sm btn-sm-ghost">Not applicable</button>');
    na.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      try {
        await guard(() => API.shuffleDismiss(boxKey));
      } catch {
        busy = false;
        return;
      }
      resolve('Dismissed.');
    });
    row.appendChild(na);
  }
  return row;
}

// Collapsed, default-closed full step list on a Shuffle card — the same rows
// the project detail page uses (stepTree/stepBlock/quickAddRow), so any step
// can be checked off, renamed, or edited without leaving Shuffle. Lazy-loads
// the project bundle on first expand. Its own re-render is scoped to this
// section — it never resolves the card, since poking at unrelated steps
// shouldn't cost you the box you're mid-editing.
function shuffleStepsSection(project, canEdit) {
  const wrap = h('<div class="shuffle-steps"></div>');
  const toggle = h('<button type="button" class="done-toggle">Steps</button>');
  const body = h('<div hidden></div>');
  wrap.appendChild(toggle);
  wrap.appendChild(body);

  let loaded = false;
  const load = async () => {
    body.replaceChildren(h('<div class="empty-section">Loading…</div>'));
    let bundle;
    try {
      bundle = await guard(() => API.getProject(project.id));
    } catch {
      body.replaceChildren(h('<div class="empty-section">Couldn’t load steps.</div>'));
      return;
    }
    const tree = stepTree(bundle.steps);
    const open = tree.top.filter((s) => !s.completed);
    const done = tree.top.filter((s) => s.completed);
    body.replaceChildren();
    if (!bundle.steps.length) {
      body.appendChild(h(`<div class="empty-section">${canEdit ? 'No steps yet — add the first one.' : 'No steps yet.'}</div>`));
    }
    open.forEach((s) => body.appendChild(stepBlock(bundle, s, tree, canEdit, load)));
    if (canEdit) body.appendChild(quickAddRow(bundle, load));
    if (done.length) {
      const doneToggle = h(`<button type="button" class="done-toggle">Completed (${done.length})</button>`);
      const doneList = h('<div hidden></div>');
      done.forEach((s) => doneList.appendChild(stepBlock(bundle, s, tree, canEdit, load)));
      doneToggle.addEventListener('click', () => {
        doneList.hidden = !doneList.hidden;
        doneToggle.classList.toggle('open', !doneList.hidden);
      });
      body.appendChild(doneToggle);
      body.appendChild(doneList);
    }
  };
  toggle.addEventListener('click', async () => {
    body.hidden = !body.hidden;
    toggle.classList.toggle('open', !body.hidden);
    if (!body.hidden && !loaded) {
      loaded = true;
      await load();
    }
  });
  return wrap;
}

function renderShuffleCard(card, onResolved) {
  const { box_key: boxKey, kind, project, step, inbox_item: inboxItem } = card;
  const wrap = h('<div class="card shuffle-card"></div>');

  const canEdit = !project || project.role === 'owner' || project.role === 'editor';

  const head = h('<div class="shuffle-card-head"></div>');
  if (project) {
    const link = h(`<a class="shuffle-card-project" href="#">${esc(project.title)}</a>`);
    link.addEventListener('click', (e) => {
      e.preventDefault();
      openProject(project.id);
    });
    head.appendChild(link);
    if (canEdit) {
      const editBtn = h('<button type="button" class="btn-sm btn-sm-ghost shuffle-card-edit">Edit…</button>');
      editBtn.addEventListener('click', () => openProjectForm(project, { onSaved: onResolved }));
      head.appendChild(editBtn);
    }
  } else {
    head.appendChild(h('<div class="shuffle-card-project">Captured</div>'));
  }
  wrap.appendChild(head);
  const promptEl = h(`<div class="shuffle-card-prompt">${esc(SHUFFLE_PROMPT[kind] || '')}</div>`);
  wrap.appendChild(promptEl);

  const body = h('<div class="shuffle-card-body"></div>');
  wrap.appendChild(body);

  // Flash a short confirmation in place of the prompt, then draw the next
  // card — same resolve-then-advance pacing as the homepage demo, instead
  // of swapping straight to the next card with no feedback.
  let resolved = false;
  const resolve = (message) => {
    if (resolved) return;
    resolved = true;
    promptEl.textContent = message;
    wrap.querySelectorAll('button, select, input, textarea').forEach((el) => { el.disabled = true; });
    setTimeout(onResolved, 700);
  };

  let footer;

  if (kind === 'inbox_unsorted') {
    body.appendChild(h(`<div class="pickup-box">${esc(inboxItem.text)}</div>`));
    const toProj = h('<button type="button" class="btn-sm btn-sm-sage">→ Project</button>');
    const toStep = h('<button type="button" class="btn-sm btn-sm-ghost">→ Step in…</button>');
    const del = h('<button type="button" class="btn-sm btn-sm-ghost">Delete</button>');
    // → Project opens a modal and navigates away on submit — nothing to
    // redraw here unless it's cancelled, in which case the card stays put.
    toProj.addEventListener('click', () => {
      openProjectForm(null, { prefillTitle: inboxItem.text, onCreate: () => API.deleteInbox(inboxItem.id) });
    });
    toStep.addEventListener('click', () => {
      openAssignStep(inboxItem.text, async () => {
        await guard(() => API.deleteInbox(inboxItem.id));
        resolve('Added as a step.');
      });
    });
    let delBusy = false;
    del.addEventListener('click', async () => {
      if (delBusy) return;
      delBusy = true;
      try {
        await guard(() => API.deleteInbox(inboxItem.id));
      } catch {
        delBusy = false;
        return;
      }
      resolve('Deleted.');
    });
    footer = shuffleFooter(boxKey, resolve, [toProj, toStep, del], { dismiss: false });
  } else if (kind === 'project_no_category') {
    const sel = h(`
      <select class="sp-select">
        <option value="">+ category</option>
        ${state.categories.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('')}
        <option value="__new">＋ New category…</option>
      </select>
    `);
    body.appendChild(sel);
    const save = h('<button type="button" class="btn-sm btn-sm-sage">Save</button>');
    save.addEventListener('click', async () => {
      let category = sel.value;
      if (category === '__new') {
        const name = await btPrompt('New category');
        if (!name) return;
        try {
          category = (await guard(() => API.createCategory(name))).category.name;
          await loadCategories();
        } catch {
          return;
        }
      }
      try {
        await guard(() => API.updateProject(project.id, { category: category || null }));
      } catch {
        return;
      }
      resolve(category ? `Filed under ${category}.` : 'Saved.');
    });
    footer = shuffleFooter(boxKey, resolve, [save]);
  } else if (kind === 'project_no_deadline') {
    const input = h('<input type="date" class="sp-input" />');
    body.appendChild(input);
    const save = h('<button type="button" class="btn-sm btn-sm-sage">Save</button>');
    save.addEventListener('click', async () => {
      if (!input.value) return toast('Pick a date first');
      try {
        await guard(() => API.updateProject(project.id, { deadline: input.value }));
      } catch {
        return;
      }
      resolve(`Sorted — ${fmtDate(input.value)}.`);
    });
    footer = shuffleFooter(boxKey, resolve, [save]);
  } else if (kind === 'project_no_description') {
    const ta = h('<textarea class="sp-input" rows="3" placeholder="Add a description"></textarea>');
    body.appendChild(ta);
    const save = h('<button type="button" class="btn-sm btn-sm-sage">Save</button>');
    save.addEventListener('click', async () => {
      const text = ta.value.trim();
      if (!text) return;
      try {
        await guard(() => API.updateProject(project.id, { description: text }));
      } catch {
        return;
      }
      resolve('Saved.');
    });
    footer = shuffleFooter(boxKey, resolve, [save]);
  } else if (kind === 'project_no_steps') {
    body.appendChild(quickAddRow({ project: { id: project.id } }, async () => resolve('Added.')));
    footer = shuffleFooter(boxKey, resolve, []);
  } else if (kind === 'project_next_step_no_note') {
    body.appendChild(h(`<div class="check-sub" style="margin-bottom:6px">${esc(step.title)}</div>`));
    const ta = h('<textarea class="sp-input" rows="3" placeholder="What\'s the next action?"></textarea>');
    body.appendChild(ta);
    const save = h('<button type="button" class="btn-sm btn-sm-sage">Save</button>');
    save.addEventListener('click', async () => {
      const text = ta.value.trim();
      if (!text) return;
      try {
        await guard(() => API.updateStep(project.id, step.id, { notes: text }));
      } catch {
        return;
      }
      resolve('Saved.');
    });
    const promote = h('<button type="button" class="btn-sm btn-sm-ghost">→ New project</button>');
    promote.addEventListener('click', async () => {
      const ok = await btConfirm(`Make “${step.title}” its own project?`, { ok: 'Make project' });
      if (!ok) return;
      try {
        await guard(() => API.shufflePromoteStep(project.id, step.id));
      } catch {
        return;
      }
      resolve('Spun off into its own project.');
    });
    footer = shuffleFooter(boxKey, resolve, [save, promote]);
  } else if (kind === 'project_looks_done') {
    body.appendChild(quickAddRow({ project: { id: project.id } }, async () => resolve('Added.')));
    const markDone = h('<button type="button" class="btn-sm btn-sm-sage">Mark Done</button>');
    markDone.addEventListener('click', async () => {
      markDone.classList.add('is-checking');
      try {
        await Promise.all([
          guard(() => API.updateProject(project.id, { status: 'Done' })),
          new Promise((r) => setTimeout(r, 300)),
        ]);
      } catch {
        markDone.classList.remove('is-checking');
        return;
      }
      resolve('Marked done.');
    });
    footer = shuffleFooter(boxKey, resolve, [markDone]);
  }

  if (project) wrap.appendChild(shuffleStepsSection(project, canEdit));
  wrap.appendChild(footer);
  return wrap;
}

async function renderInbox(main) {
  const wrap = h(`
    <div>
      <div class="journal-add-form">
        <textarea id="bt-inbox-text" rows="2" placeholder="Capture a thought — sort it later"></textarea>
        <div style="margin-top:8px"><button class="btn-sm btn-sm-sage" id="bt-inbox-add">Add</button></div>
      </div>
      <div id="bt-shuffle-slot"><div class="empty">Loading…</div></div>
    </div>
  `);

  const slot = wrap.querySelector('#bt-shuffle-slot');
  const drawCard = async () => {
    slot.replaceChildren(h('<div class="empty">Loading…</div>'));
    let card;
    try {
      ({ card } = await guard(() => API.shuffleNext()));
    } catch {
      return;
    }
    slot.replaceChildren(
      card
        ? renderShuffleCard(card, drawCard)
        : h(`<div class="empty">${emptyVine()}Nothing outstanding right now.</div>`)
    );
  };

  on(wrap, '#bt-inbox-add', 'click', async () => {
    const ta = wrap.querySelector('#bt-inbox-text');
    const lines = ta.value.split('\n').map((t) => t.trim()).filter(Boolean);
    if (!lines.length) return;
    try {
      for (const line of lines) await guard(() => API.addInbox(line));
    } catch {
      return;
    }
    ta.value = '';
    toast(lines.length > 1 ? `${lines.length} captured` : 'Captured');
    drawCard();
  });

  main.replaceChildren(wrap);
  await loadCategories();
  drawCard();
}

// Pick a project and drop the inbox text in as a step.
async function openAssignStep(text, done) {
  let projects;
  try {
    ({ projects } = await guard(() => API.listProjects()));
  } catch {
    return;
  }
  const usable = projects.filter((p) => p.role === 'owner' || p.role === 'editor');
  if (!usable.length) return toast('No project you can edit yet — make one first.');

  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">Add as a step</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-assign">
          <div class="pickup-box" style="margin-bottom:14px"><div class="pickup-text">${esc(text)}</div></div>
          <label class="sp-label">Project</label>
          <select class="sp-select" name="project" required>
            ${usable
              .map((p) => `<option value="${p.id}">${esc(p.title)}</option>`)
              .join('')}
          </select>
          <div style="display:flex;gap:8px;margin-top:14px">
            <button type="submit" class="btn-sm btn-sm-sage">Add step</button>
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '#bt-assign', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await guard(() => API.addStep(f.get('project'), { title: text }));
    close();
    toast('Added to the project');
    await done();
  });
  mountModal(overlay);
}

// ── Search ────────────────────────────────────────────────────────────────
function renderSearch(app) {
  app.replaceChildren();
  const bar = h(`
    <div class="header">
      <div class="search-row">
        <button class="search-back" id="bt-s-back" aria-label="Back">${icon('back', 18)}</button>
        <input class="search-field" id="bt-s-input" type="search"
          placeholder="Search projects, steps, inbox" autocomplete="off" />
        <button class="search-clear" id="bt-s-clear" aria-label="Clear" hidden>${icon('close', 16)}</button>
      </div>
    </div>
  `);
  const main = h('<div class="project-list"></div>');
  app.append(bar, main);

  const input = bar.querySelector('#bt-s-input');
  const clearBtn = bar.querySelector('#bt-s-clear');
  input.value = state.searchQuery || '';
  clearBtn.hidden = !input.value;
  input.focus();

  let timer;
  input.addEventListener('input', () => {
    state.searchQuery = input.value;
    clearBtn.hidden = !input.value;
    clearTimeout(timer);
    timer = setTimeout(() => runSearch(main, input.value.trim()), 220);
  });
  on(bar, '#bt-s-back', 'click', () => {
    state.view = state.viewBeforeSearch || 'home';
    state.searchQuery = '';
    render();
  });
  on(bar, '#bt-s-clear', 'click', () => {
    input.value = '';
    state.searchQuery = '';
    clearBtn.hidden = true;
    input.focus();
    runSearch(main, '');
  });

  runSearch(main, (state.searchQuery || '').trim());
}

async function runSearch(main, q) {
  if (q.length < 2) {
    main.replaceChildren(h('<div class="empty">Type at least two characters.</div>'));
    return;
  }
  main.replaceChildren(h('<div class="empty">Searching…</div>'));
  let r;
  try {
    r = await guard(() => API.search(q));
  } catch {
    return;
  }
  const total =
    (r.projects?.length || 0) +
    (r.steps?.length || 0) +
    (r.inbox?.length || 0) +
    (r.people?.length || 0);
  if (!total) {
    main.replaceChildren(h(`<div class="empty">No matches for “${esc(q)}”.</div>`));
    return;
  }

  const wrap = h('<div></div>');
  const head = (label, n) => h(`<div class="s-head">${label} <span>${n}</span></div>`);

  if (r.projects?.length) {
    wrap.appendChild(head('Projects', r.projects.length));
    r.projects.forEach((p) => wrap.appendChild(projectCard(p)));
  }
  if (r.steps?.length) {
    wrap.appendChild(head('Steps', r.steps.length));
    r.steps.forEach((s) => {
      const row = h(`
        <button class="s-result">
          <div class="s-result-title${s.completed ? ' s-done' : ''}">${crumb(s.title, s.parent_title)}</div>
          <div class="s-result-sub">${esc(s.project_title)}${
            s.due_date ? ' · due ' + esc(fmtDate(s.due_date)) : ''
          }${s.estimate_minutes ? ' · ~' + esc(fmtDuration(s.estimate_minutes)) : ''}</div>
        </button>
      `);
      row.addEventListener('click', () => openProject(s.project_id));
      wrap.appendChild(row);
    });
  }
  if (r.inbox?.length) {
    wrap.appendChild(head('Inbox', r.inbox.length));
    r.inbox.forEach((it) => {
      const row = h('<div class="s-result"></div>');
      row.appendChild(h(`<div class="s-result-title">${esc(it.text)}</div>`));
      wrap.appendChild(row);
    });
  }
  if (r.people?.length) {
    wrap.appendChild(head('People', r.people.length));
    r.people.forEach((u) => wrap.appendChild(personRow(u)));
  }
  main.replaceChildren(wrap);
}

// ── Next actions ──────────────────────────────────────────────────────────
const NEXT_LINES = [
  'One thing at a time.',
  'Pick the smallest one. Start there.',
  'Momentum beats motivation.',
  'What’s the next physical action?',
  'Future you says thanks.',
  'Two minutes? Do it now.',
  'Start ugly. Fix it later.',
  'Progress, not perfection.',
];
const NICE_WORDS = ['nice', 'yes', 'done', 'boom', 'one down', 'keep going'];

// Next · Quick — "I've got 15 minutes": open leaf steps that carry a time
// estimate, across Active + Waiting For, shortest first. No estimate, no show.
function renderQuickTasks(wrap, data) {
  const caps = [
    [15, '≤ 15m'],
    [30, '≤ 30m'],
    [60, '≤ 1h'],
    [Infinity, 'All'],
  ];
  const capRow = h('<div class="bt-quick-caps"></div>');
  caps.forEach(([v, label]) => {
    const b = h(
      `<button class="bt-quick-cap${state.quickCap === v ? ' active' : ''}">${label}</button>`
    );
    b.addEventListener('click', () => {
      state.quickCap = v;
      renderApp();
    });
    capRow.appendChild(b);
  });
  wrap.appendChild(capRow);

  const rows = [];
  [...(data.active || []), ...(data.waiting || [])].forEach((pr) => {
    withoutContainers(pr.open_steps || []).forEach((st) => {
      if (!st.estimate_minutes) return;
      if (st.estimate_minutes > state.quickCap) return;
      rows.push({ ...st, projectId: pr.id, projectTitle: pr.title });
    });
  });
  rows.sort(
    (a, b) =>
      a.estimate_minutes - b.estimate_minutes ||
      ((a.due_date || '9') < (b.due_date || '9') ? -1 : 1)
  );

  if (!rows.length) {
    wrap.appendChild(
      h(
        `<div class="empty">No estimated steps${
          state.quickCap === Infinity ? '' : ' under that length'
        }. Add a "time needed" to a step and it shows up here.</div>`
      )
    );
    return;
  }

  const list = h('<div class="next-wrap"></div>');
  rows.forEach((r) => {
    const row = h(`
      <div class="next-row" data-step="${r.id}">
        <button class="checkbox" aria-label="Mark done"></button>
        <div class="next-row-main">
          <div class="next-row-title">${esc(r.title)}</div>
          <div class="next-row-sub">${esc(r.projectTitle)} · ~${esc(fmtDuration(r.estimate_minutes))}</div>
        </div>
      </div>
    `);
    row.querySelector('.next-row-main').addEventListener('click', () => openProject(r.projectId));
    row.querySelector('.checkbox').addEventListener('click', async (e) => {
      e.stopPropagation();
      row.classList.add('done');
      try {
        await API.updateStep(r.projectId, r.id, { completed: true });
      } catch {
        row.classList.remove('done');
        toast('Could not update');
        return;
      }
      state.doneThisSession++;
      setTimeout(() => {
        row.remove();
        if (!list.querySelector('.next-row')) renderApp();
      }, 320);
    });
    list.appendChild(row);
  });
  wrap.appendChild(list);
}

// Next · Mine — open leaf steps assigned to me across every project.
async function renderMyTasks(wrap) {
  let tasks;
  try {
    ({ tasks } = await guard(() => API.getTasks()));
  } catch {
    return;
  }
  if (!tasks.length) {
    wrap.appendChild(
      h('<div class="empty">Nothing is assigned to you. Steps you\'re given on shared projects show up here.</div>')
    );
    return;
  }
  const list = h('<div class="next-wrap"></div>');
  tasks.forEach((t) => {
    const tail = [t.due_date ? 'due ' + fmtDate(t.due_date) : '', t.estimate_minutes ? '~' + fmtDuration(t.estimate_minutes) : '']
      .filter(Boolean)
      .join(' · ');
    const row = h(`
      <div class="next-row" data-step="${t.id}">
        <button class="checkbox" aria-label="Mark done"></button>
        <div class="next-row-main">
          <div class="next-row-title">${crumb(t.title)}</div>
          <div class="next-row-sub">${esc(t.project_title)}${tail ? ' · ' + esc(tail) : ''}</div>
        </div>
      </div>
    `);
    row.querySelector('.next-row-main').addEventListener('click', () => openProject(t.project_id));
    row.querySelector('.checkbox').addEventListener('click', async (e) => {
      e.stopPropagation();
      row.classList.add('done');
      try {
        await API.updateStep(t.project_id, t.id, { completed: true });
      } catch {
        row.classList.remove('done');
        toast('Could not update');
        return;
      }
      state.doneThisSession++;
      setTimeout(() => {
        row.remove();
        if (!list.querySelector('.next-row')) renderApp();
      }, 320);
    });
    list.appendChild(row);
  });
  wrap.appendChild(list);
}

async function renderNext(main) {
  main.replaceChildren(h('<div class="empty">Loading…</div>'));
  let data;
  try {
    data = await guard(() => API.review());
  } catch {
    return;
  }

  const shell = h('<div></div>');
  const modes = h(`
    <div class="bt-mode-tabs">
      <button class="bt-mode-tab${state.nextMode === 'due' ? ' active' : ''}" data-mode="due">Due</button>
      <button class="bt-mode-tab${state.nextMode === 'quick' ? ' active' : ''}" data-mode="quick">Quick</button>
      <button class="bt-mode-tab${state.nextMode === 'mine' ? ' active' : ''}" data-mode="mine">Mine</button>
    </div>
  `);
  on(modes, '.bt-mode-tab', 'click', (e) => {
    state.nextMode = e.currentTarget.dataset.mode;
    renderApp();
  });
  shell.appendChild(modes);

  if (state.nextMode === 'quick') {
    renderQuickTasks(shell, data);
    main.replaceChildren(shell);
    return;
  }
  if (state.nextMode === 'mine') {
    await renderMyTasks(shell);
    main.replaceChildren(shell);
    return;
  }

  const today = new Date().toISOString().slice(0, 10);
  const wkEnd = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const buckets = { overdue: [], today: [], week: [], later: [], none: [] };
  (data.active || []).forEach((pr) => {
    const titleById = new Map((pr.open_steps || []).map((st) => [st.id, st.title]));
    withoutContainers(pr.open_steps || []).forEach((st) => {
      const s = {
        ...st,
        projectTitle: pr.title,
        parentTitle: st.parent_step_id ? titleById.get(st.parent_step_id) : undefined,
      };
      if (!s.due_date) buckets.none.push(s);
      else if (s.due_date < today) buckets.overdue.push(s);
      else if (s.due_date === today) buckets.today.push(s);
      else if (s.due_date <= wkEnd) buckets.week.push(s);
      else buckets.later.push(s);
    });
  });
  // Undated steps fold into "Later" — one collapsed card, not two.
  buckets.later = buckets.later.concat(buckets.none);
  buckets.none = [];
  Object.values(buckets).forEach((a) =>
    a.sort((x, y) => ((x.due_date || '9') < (y.due_date || '9') ? -1 : 1))
  );
  const remaining = () => Object.values(buckets).reduce((n, a) => n + a.length, 0);

  const wrap = h('<div class="next-wrap"></div>');
  const line = NEXT_LINES[Math.floor(Math.random() * NEXT_LINES.length)];
  const head = h(`
    <div class="next-head">
      <div class="next-line">${esc(line)}</div>
      <div class="next-count" id="bt-next-count"></div>
    </div>
  `);
  wrap.appendChild(head);

  const updateCount = () => {
    const dueN = buckets.overdue.length + buckets.today.length;
    const parts = [`${remaining()} open`];
    if (dueN) parts.push(`${dueN} due now`);
    if (state.doneThisSession) parts.push(`${state.doneThisSession} knocked out`);
    else if (data.done_this_week) parts.push(`${data.done_this_week} done this week`);
    head.querySelector('#bt-next-count').textContent = parts.join(' · ');
  };

  const showEmpty = () => {
    wrap.querySelectorAll('.next-group, .next-surprise, .empty').forEach((n) => n.remove());
    wrap.appendChild(
      h(`<div class="empty">${
        state.doneThisSession
          ? esc(
              `${state.doneThisSession} done. The list is clear — go make something.`
            )
          : 'No open steps in any active project. Add some, or go make something.'
      }</div>`)
    );
    updateCount();
  };

  if (!remaining()) {
    shell.appendChild(wrap);
    main.replaceChildren(shell);
    showEmpty();
    return;
  }

  const surprise = h('<button class="next-surprise">Can’t choose? Surprise me →</button>');
  surprise.addEventListener('click', () => {
    const all = Object.values(buckets).flat();
    const pick = all[Math.floor(Math.random() * all.length)];
    if (!pick) return;
    const grp = wrap.querySelector(`.next-group[data-key="${bucketOf(pick)}"]`);
    if (grp) grp.classList.remove('collapsed');
    const el = wrap.querySelector(`.next-row[data-step="${pick.id}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1400);
    }
  });
  wrap.appendChild(surprise);

  function bucketOf(s) {
    if (!s.due_date) return 'later';
    if (s.due_date < today) return 'overdue';
    if (s.due_date === today) return 'today';
    if (s.due_date <= wkEnd) return 'week';
    return 'later';
  }

  [
    ['overdue', 'Overdue', false],
    ['today', 'Today', false],
    ['week', 'This week', false],
    ['later', 'Later', true],
  ].forEach(([key, label, collapsed]) => {
    const arr = buckets[key];
    if (!arr.length) return;
    const grp = h(`<div class="next-group${collapsed ? ' collapsed' : ''}" data-key="${key}"></div>`);
    const hd = h(`<button class="next-group-head">${label} <span>${arr.length}</span></button>`);
    hd.addEventListener('click', () => grp.classList.toggle('collapsed'));
    const gbody = h('<div class="next-group-body"></div>');
    arr.forEach((s) => gbody.appendChild(nextRow(s, key)));
    grp.append(hd, gbody);
    wrap.appendChild(grp);
  });

  shell.appendChild(wrap);
  main.replaceChildren(shell);
  updateCount();

  function nextRow(s, key) {
    const sub =
      key === 'overdue' && s.due_date
        ? 'was due ' + fmtDate(s.due_date)
        : key === 'week' && s.due_date
          ? fmtDate(s.due_date)
          : key === 'later' && s.due_date
            ? fmtDate(s.due_date)
            : '';
    const tail = [sub, s.estimate_minutes ? '~' + fmtDuration(s.estimate_minutes) : '']
      .filter(Boolean)
      .join(' · ');
    const row = h(`
      <div class="next-row" data-step="${s.id}">
        <button class="checkbox" aria-label="Mark done"></button>
        <div class="next-row-main">
          <div class="next-row-title">${crumb(s.title, s.parentTitle)}</div>
          <div class="next-row-sub">${esc(s.projectTitle)}${tail ? ' · ' + esc(tail) : ''}</div>
        </div>
      </div>
    `);
    row.querySelector('.next-row-main').addEventListener('click', () => openProject(s.project_id));
    row.querySelector('.checkbox').addEventListener('click', async (e) => {
      e.stopPropagation();
      row.classList.add('done');
      try {
        await API.updateStep(s.project_id, s.id, { completed: true });
      } catch {
        row.classList.remove('done');
        toast('Could not update');
        return;
      }
      state.doneThisSession++;
      const arr = buckets[key];
      const i = arr.findIndex((x) => x.id === s.id);
      if (i > -1) arr.splice(i, 1);
      flashNice();
      updateCount();
      const badge = wrap.querySelector(`.next-group[data-key="${key}"] .next-group-head span`);
      if (badge) badge.textContent = arr.length;
      setTimeout(() => {
        row.remove();
        const grp = wrap.querySelector(`.next-group[data-key="${key}"]`);
        if (grp && !grp.querySelector('.next-row')) grp.remove();
        if (!remaining()) showEmpty();
      }, 320);
    });
    return row;
  }
}

function flashNice() {
  const el = h(`<div class="next-nice">${NICE_WORDS[Math.floor(Math.random() * NICE_WORDS.length)]}</div>`);
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, 850);
}

// ── Weekly review ──────────────────────────────────────────────────────────
// "Stale" means something different depending on why a project isn't
// active: Paused implies "stepping away briefly" (a month is the checkpoint);
// Someday is untouched by definition (a quarter is the checkpoint) — a
// 14-day threshold there would fire on nearly every Someday project
// immediately and defeat the badge.
const STALE_DAYS_BY_STATUS = { Active: 14, 'Waiting For': 14, Paused: 30, Someday: 90 };

function daysSince(s) {
  return Math.floor((Date.now() - parseTs(s).getTime()) / 86400000);
}

// Audit signals for the Review pass — same gap vocabulary Shuffle surfaces
// one-at-a-time (worker/api/lib/shuffle.js), computed here for a full listing
// instead of a weighted draw. no_steps/looks_done are mutually exclusive;
// untouched can stack with either.
function auditBadges(p) {
  const badges = [];
  // A Someday project is an unplanned idea by definition — "no steps yet"
  // would be noise there, not signal.
  if (p.status !== 'Someday' && p.step_count === 0) {
    badges.push({ key: 'no_steps', label: 'No steps yet' });
  } else if (p.step_count > 0 && p.step_done === p.step_count) {
    badges.push({ key: 'looks_done', label: 'Looks done' });
  }
  if (p.updated_at) {
    const days = daysSince(p.updated_at);
    const threshold = STALE_DAYS_BY_STATUS[p.status] ?? 14;
    if (days > threshold) badges.push({ key: 'untouched', label: `Untouched ${days}d` });
  }
  return badges;
}

async function renderReview(main) {
  main.replaceChildren(h('<div class="empty">Loading…</div>'));
  let data;
  try {
    data = await guard(() => API.review());
  } catch {
    return;
  }

  const wrap = h('<div></div>');
  wrap.appendChild(
    h(
      '<p style="color:var(--text-muted);font-size:16px;margin-bottom:16px">Everything Active or Waiting For, with its open steps — plus Someday and Paused projects worth a second look.</p>'
    )
  );
  if (data.done_this_week) {
    wrap.appendChild(
      h(
        `<p class="bt-review-stat">${data.done_this_week} step${
          data.done_this_week === 1 ? '' : 's'
        } completed in the last 7 days.</p>`
      )
    );
  }

  const section = (title, projects, opts = {}) => {
    const { compact = false } = opts;
    const s = h(`<div style="margin-bottom:22px"><div class="section-header"><span class="section-label">${icon(STATUS_ICON[title], 14)}${title} <span class="section-count">${projects.length}</span></span></div></div>`);
    if (!projects.length) {
      s.appendChild(h('<div class="empty-section">Nothing here.</div>'));
      return s;
    }
    projects.forEach((p) => {
      let stepsHtml = '';
      if (!compact) {
        const allOpen = p.open_steps || [];
        const titleById = new Map(allOpen.map((st) => [st.id, st.title]));
        const leaves = withoutContainers(allOpen);
        stepsHtml = leaves.length
          ? `<div style="margin-top:8px;display:flex;flex-direction:column;gap:4px">${leaves
              .map((st) => {
                const parentTitle = st.parent_step_id ? titleById.get(st.parent_step_id) : undefined;
                return `<div class="check-sub">• ${crumb(st.title, parentTitle)}${
                  st.due_date ? ` — due ${esc(fmtDate(st.due_date))}` : ''
                }${st.estimate_minutes ? ` · ~${esc(fmtDuration(st.estimate_minutes))}` : ''}</div>`;
              })
              .join('')}</div>`
          : '<div class="check-sub" style="margin-top:8px;color:var(--text-faint)">No open steps</div>';
      }
      const badges = auditBadges(p);
      const badgesHtml = badges.length
        ? `<div class="bt-audit-badges">${badges
            .map((b) => `<span class="bt-audit-badge">${esc(b.label)}</span>`)
            .join('')}</div>`
        : '';
      const card = h(`
        <div class="card" role="button" tabindex="0" style="cursor:pointer">
          <div class="card-top"><h3 class="card-title">${esc(p.title)}</h3>
            ${statusPill(p.status)}</div>
          <div class="card-meta">${esc(p.category || UNCATEGORIZED)}${
            p.deadline ? ` · due ${esc(fmtDate(p.deadline))}` : ''
          }</div>
          ${badgesHtml}
          ${stepsHtml}
        </div>
      `);
      card.addEventListener('click', () => openProject(p.id));
      s.appendChild(card);
    });
    return s;
  };

  wrap.appendChild(section('Active', data.active || []));
  wrap.appendChild(section('Waiting For', data.waiting || []));
  wrap.appendChild(section('Paused', data.paused || [], { compact: true }));
  wrap.appendChild(section('Someday', data.someday || [], { compact: true }));
  main.replaceChildren(wrap);
}

// ── Planned focus time (work sessions) ────────────────────────────────────
const SESSION_DURATIONS = [
  [15, '15 min'],
  [30, '30 min'],
  [60, '1 hour'],
  [120, '2 hours'],
  [240, '4 hours'],
];

// Stored datetimes are "YYYY-MM-DD HH:MM:SS" UTC — parseTs() handles that.
function fmtSessionWhen(startsAt, endsAt) {
  const s = parseTs(startsAt);
  const e = parseTs(endsAt);
  const day = s.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const t = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${t(s)}–${t(e)}`;
}

const sessionIsSoon = (sess) => {
  const now = Date.now();
  const s = parseTs(sess.starts_at).getTime();
  const e = parseTs(sess.ends_at).getTime();
  return sess.status === 'planned' && now >= s - 30 * 60000 && now <= e + 60 * 60000;
};

// date "YYYY-MM-DD" + time "HH:MM" (both local) -> ISO string for the API.
function localToIso(dateStr, timeStr) {
  const [y, mo, da] = dateStr.split('-').map(Number);
  const [hh, mi] = timeStr.split(':').map(Number);
  return new Date(y, mo - 1, da, hh, mi, 0, 0).toISOString();
}

function nextHourHHMM() {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// bundle: the project detail bundle. existing: a session for edit, or null.
function openPlanForm(bundle, existing, onDone) {
  const s = existing || {};
  const open = bundle.steps.filter(
    (x) => !x.completed && !bundle.steps.some((o) => o.parent_step_id === x.id)
  );
  const startD = s.starts_at ? parseTs(s.starts_at) : null;
  const dateVal = startD
    ? `${startD.getFullYear()}-${String(startD.getMonth() + 1).padStart(2, '0')}-${String(startD.getDate()).padStart(2, '0')}`
    : isoInDays(0);
  const timeVal = startD
    ? `${String(startD.getHours()).padStart(2, '0')}:${String(startD.getMinutes()).padStart(2, '0')}`
    : nextHourHHMM();
  const curDur = existing
    ? Math.round((parseTs(s.ends_at).getTime() - parseTs(s.starts_at).getTime()) / 60000)
    : 60;

  const overlay = h(`
    <div class="modal-overlay open">
      <div class="modal">
        <div class="modal-header"><span class="modal-title">${existing ? 'Edit focus time' : 'Plan focus time'}</span>
          <button class="modal-close" aria-label="Close">${icon('close')}</button></div>
        <form id="bt-plan">
          <label class="sp-label">Day</label>
          <div class="bt-date-chips">
            <button type="button" class="bt-chip" data-days="0">Today</button>
            <button type="button" class="bt-chip" data-days="1">Tomorrow</button>
            <button type="button" class="bt-chip" data-weekend>This weekend</button>
            <button type="button" class="bt-chip" data-days="7">Next week</button>
          </div>
          <input class="sp-input" type="date" name="date" required value="${esc(dateVal)}" />
          <label class="sp-label">Start</label>
          <input class="sp-input" type="time" name="time" required value="${esc(timeVal)}" />
          <label class="sp-label">How long?</label>
          <div class="bt-dur-chips" id="bt-plan-dur">
            ${SESSION_DURATIONS.map(
              ([m, label]) =>
                `<button type="button" class="bt-chip${m === curDur ? ' is-sel' : ''}" data-dur="${m}">${label}</button>`
            ).join('')}
          </div>
          ${
            open.length
              ? `<label class="sp-label">Step (optional)</label>
          <select class="sp-input" name="stepId">
            <option value="">Whole project</option>
            ${open
              .map(
                (x) =>
                  `<option value="${esc(x.id)}"${x.id === s.step_id ? ' selected' : ''}>${esc(x.title)}</option>`
              )
              .join('')}
          </select>`
              : ''
          }
          <label class="sp-label">Note (optional)</label>
          <textarea class="sp-input" name="note" rows="2" maxlength="500">${esc(s.note || '')}</textarea>
          <div style="display:flex;gap:8px;margin-top:14px">
            <button type="submit" class="btn-sm btn-sm-sage">${existing ? 'Save' : 'Add to plan'}</button>
            ${existing ? '<button type="button" class="btn-sm btn-sm-ghost" data-del>Delete</button>' : ''}
            <button type="button" class="btn-sm btn-sm-ghost" data-cancel>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  `);
  const close = () => unmountModal(overlay);
  const dateInput = overlay.querySelector('input[name=date]');
  let dur = curDur;
  on(overlay, '.bt-chip[data-days]', 'click', (e) => {
    dateInput.value = isoInDays(Number(e.currentTarget.dataset.days));
  });
  on(overlay, '.bt-chip[data-weekend]', 'click', () => {
    dateInput.value = isoWeekend();
  });
  on(overlay, '#bt-plan-dur [data-dur]', 'click', (e) => {
    dur = Number(e.currentTarget.dataset.dur);
    overlay
      .querySelectorAll('#bt-plan-dur [data-dur]')
      .forEach((b) => b.classList.toggle('is-sel', Number(b.dataset.dur) === dur));
  });
  on(overlay, '.modal-close, [data-cancel]', 'click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  on(overlay, '[data-del]', 'click', async () => {
    if (!(await btConfirm('Delete this planned focus time?', { danger: true, ok: 'Delete' }))) return;
    await guard(() => API.deleteSession(bundle.project.id, existing.id));
    close();
    onDone && onDone();
  });
  on(overlay, '#bt-plan', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (!f.get('date') || !f.get('time')) return;
    const startsAt = localToIso(f.get('date'), f.get('time'));
    const endsAt = new Date(new Date(startsAt).getTime() + dur * 60000).toISOString();
    const body = {
      startsAt,
      endsAt,
      stepId: f.get('stepId') || null,
      note: (f.get('note') || '').trim() || null,
    };
    try {
      if (existing) await API.updateSession(bundle.project.id, existing.id, body);
      else await API.addSession(bundle.project.id, body);
      close();
      onDone && onDone();
    } catch (ex) {
      toast(ex.message || 'Could not save that focus time');
    }
  });
  mountModal(overlay);
}

// The "Upcoming focus time" block on the project detail view. Owns its own
// refresh so a plan edit doesn't need a full detail re-render.
function sessionsBlock(bundle) {
  const canEdit = bundle.project.role === 'owner' || bundle.project.role === 'editor';
  const wrap = h('<div class="bt-sessions"></div>');

  const paint = () => {
    wrap.replaceChildren();
    const head = h('<div class="bt-sessions-head"><span>Upcoming focus time</span></div>');
    if (canEdit) {
      const add = h('<button class="bt-linkbtn" id="bt-plan-add">+ Plan focus time</button>');
      add.addEventListener('click', () =>
        openPlanForm(bundle, null, refresh)
      );
      head.appendChild(add);
    }
    wrap.appendChild(head);

    const list = (bundle.sessions || []).filter((s) => s.status !== 'skipped');
    if (!list.length) {
      wrap.appendChild(
        h('<div class="bt-sessions-empty">Nothing scheduled. Plan a block of time to work on this.</div>')
      );
      return;
    }
    list.forEach((sess) => wrap.appendChild(sessionRow(sess, bundle, refresh)));
  };

  const refresh = async () => {
    try {
      const r = await API.projectSessions(bundle.project.id);
      bundle.sessions = r.sessions || [];
    } catch {
      /* keep what we have */
    }
    paint();
  };

  paint();
  return wrap;
}

function sessionRow(sess, bundle, refresh) {
  const row = h(`
    <div class="bt-session-row${sess.status === 'done' ? ' is-done' : ''}">
      <div class="bt-session-main">
        <div class="bt-session-when">${esc(fmtSessionWhen(sess.starts_at, sess.ends_at))}${
          sess.status === 'done' ? ' · done' : ''
        }</div>
        <div class="bt-session-sub">${
          sess.step_title ? esc(sess.step_title) : 'Whole project'
        }${sess.is_mine ? '' : ' · ' + esc(sess.planner.display_name || sess.planner.name || '@' + sess.planner.handle)}${
          sess.note ? ' · ' + esc(sess.note) : ''
        }</div>
      </div>
      <div class="bt-session-actions"></div>
    </div>
  `);
  const actions = row.querySelector('.bt-session-actions');

  if (sess.status === 'planned') {
    const start = h('<button class="btn-sm btn-sm-sage">Start now</button>');
    start.addEventListener('click', () =>
      openFocusSession(bundle, { stepId: sess.step_id, planSessionId: sess.id })
    );
    actions.appendChild(start);
  }
  if (sess.is_mine) {
    const edit = h('<button class="bt-linkbtn">Edit</button>');
    edit.addEventListener('click', () => openPlanForm(bundle, sess, refresh));
    actions.appendChild(edit);
  }
  return row;
}

// ── Focus session ─────────────────────────────────────────────────────────
const DURATIONS = [10, 25, 45, 60];

let focusTimer = null;

// The candle — replaces the old progress ring (docs/design.md 3b-1). --burn
// (0→1) is set on .focus-candle-wrap and inherited down: the wax rect reads
// it via a CSS scaleY anchored to its own bottom edge, the flame warms
// toward ember as it climbs, and the drip only opacities in near the end.
// CANDLE_WAX_HEIGHT is the wax rect's unscaled height, in the same SVG user
// units the running() tick uses to slide the wick+flame group down in
// lockstep, so the flame always sits right at the wax's (shrinking) top.
const CANDLE_WAX_HEIGHT = 80;
function candleSvg() {
  return `
    <svg class="focus-candle" viewBox="0 0 100 150" aria-hidden="true">
      <ellipse class="focus-candle-base" cx="50" cy="136" rx="27" ry="6"/>
      <path class="focus-candle-drip" d="M27 133c3 2.5 4 5 3 8M73 133c-3 2.5-4 5-3 8"/>
      <rect class="focus-candle-wax" id="fs-wax" x="36" y="50" width="28" height="80" rx="3"/>
      <g id="fs-wick-flame">
        <path class="focus-candle-wick" d="M50 50L50 43"/>
        <path class="focus-candle-flame" id="fs-flame" d="M50 32.5c2.8 2 2.8 5.1 0 6.9-2.8-1.8-2.8-4.9 0-6.9z"/>
        <path class="focus-candle-smoke" id="fs-smoke" d="M50 26c1.5-2.5-1.5-4-.3-6.5S48.5 15 50 12.5"/>
      </g>
    </svg>
  `;
}

function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function openFocusSession(bundle, opts = {}) {
  // Leaf steps only — a container isn't something you "work on" directly.
  const open = bundle.steps.filter(
    (s) => !s.completed && !bundle.steps.some((o) => o.parent_step_id === s.id)
  );
  const presetStep = opts.stepId && open.some((s) => s.id === opts.stepId) ? opts.stepId : null;
  const sess = {
    projectId: bundle.project.id,
    projectTitle: bundle.project.title,
    stepId: presetStep,
    minutes: 25,
    // A planned work_session this focus run is fulfilling — offered "mark done"
    // on the finish screen.
    planSessionId: opts.planSessionId || null,
  };

  const screen = h('<div id="focus-screen" class="open"></div>');
  const close = () => {
    if (focusTimer) {
      clearInterval(focusTimer);
      focusTimer = null;
    }
    screen.remove();
  };

  function setup() {
    screen.replaceChildren(
      h(`
      <div>
        <div class="focus-head">
          <div class="focus-wordmark">focus session</div>
          <button class="focus-close" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="focus-body">
          <div class="focus-project-name">${esc(sess.projectTitle)}</div>
          <div class="focus-hero-text">What are you working on?</div>
          <div class="focus-checklist" id="fs-steps">
            ${
              open.length
                ? open
                    .map(
                      (s) =>
                        `<div class="focus-check-row${s.id === sess.stepId ? ' checked' : ''}" data-step="${s.id}">
                          <span class="focus-check-box"><span class="focus-check-icon">${icon('check', 24)}</span></span>
                          <span class="focus-check-label">${esc(s.title)}</span>
                        </div>`
                    )
                    .join('')
                : '<div class="focus-next-step empty">No open steps — just work on the project.</div>'
            }
          </div>
          <div class="focus-time-label">How long?</div>
          <div class="focus-time-options" id="fs-times">
            ${DURATIONS.map(
              (m) => `<button class="focus-time-btn${m === sess.minutes ? ' selected' : ''}" data-min="${m}">${m} min</button>`
            ).join('')}
          </div>
          <button class="focus-go-btn" id="fs-go">Start ${sess.minutes} minutes</button>
          <div class="focus-reassure">Stop whenever you need to. Nothing is lost.</div>
        </div>
      </div>
    `)
    );
    on(screen, '.focus-close', 'click', close);
    on(screen, '#fs-steps .focus-check-row', 'click', (e) => {
      const row = e.currentTarget;
      const id = row.dataset.step;
      const already = sess.stepId === id;
      screen.querySelectorAll('.focus-check-row').forEach((r) => r.classList.remove('checked'));
      sess.stepId = already ? null : id;
      if (!already) row.classList.add('checked');
    });
    on(screen, '#fs-times .focus-time-btn', 'click', (e) => {
      sess.minutes = Number(e.currentTarget.dataset.min);
      screen.querySelectorAll('.focus-time-btn').forEach((b) => b.classList.remove('selected'));
      e.currentTarget.classList.add('selected');
      screen.querySelector('#fs-go').textContent = `Start ${sess.minutes} minutes`;
    });
    on(screen, '#fs-go', 'click', () => running());
  }

  function running() {
    const totalMs = sess.minutes * 60000;
    const endsAt = Date.now() + totalMs;
    const step = open.find((s) => s.id === sess.stepId);

    screen.replaceChildren(
      h(`
      <div>
        <div class="focus-head">
          <div class="focus-wordmark">focus session</div>
          <button class="focus-close" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="focus-body focus-body-timer">
          <div class="focus-timer-project">${esc(sess.projectTitle)}</div>
          <div class="focus-timer-step">${step ? esc(step.title) : 'Working on the project'}</div>
          <div class="focus-candle-wrap">${candleSvg()}</div>
          <div class="focus-timer-display" id="fs-clock">${mmss(totalMs)}</div>
          <div class="focus-timer-nudge">Head down. You've got this.</div>
          <button class="focus-done-early-btn" id="fs-done">I'm done</button>
        </div>
      </div>
    `)
    );
    on(screen, '.focus-close', 'click', close);
    on(screen, '#fs-done', 'click', () => {
      clearInterval(focusTimer);
      focusTimer = null;
      snuffAndFinish(Date.now() - (endsAt - totalMs));
    });

    const clock = screen.querySelector('#fs-clock');
    const candleWrap = screen.querySelector('.focus-candle-wrap');
    const wickFlame = screen.querySelector('#fs-wick-flame');
    const flame = screen.querySelector('#fs-flame');
    const smoke = screen.querySelector('#fs-smoke');
    // The flame going out before the screen swaps to finish() — screen.
    // replaceChildren happens instantly, so the snuff has to run first and
    // finish() has to wait for it, rather than being purely CSS like the
    // setup→running catch (bt-flame-catch, app.css) which plays for free on
    // fresh DOM.
    function snuffAndFinish(elapsedMs) {
      flame.classList.add('is-snuffing');
      smoke.classList.add('is-rising');
      setTimeout(() => finish(elapsedMs), 300);
    }
    const tick = () => {
      const remaining = endsAt - Date.now();
      clock.textContent = mmss(remaining);
      // --burn (0→1) is the spec'd hook (docs/design.md 3b-1), set on the
      // wrap (not the wax rect) so it inherits to the wax's scaleY, the
      // flame's warm-up color-mix, the drip's late-appearing opacity, and
      // the ambient glow behind it all — one value, one place. The
      // wick+flame group can't ride the same CSS transform without unit
      // ambiguity between SVG user-units and px, so its position is set
      // directly here, in lockstep with the same burn value.
      const burn = Math.min(1, 1 - remaining / totalMs);
      candleWrap.style.setProperty('--burn', burn);
      wickFlame.setAttribute('transform', `translate(0,${(burn * CANDLE_WAX_HEIGHT).toFixed(2)})`);
      if (remaining <= 0) {
        clearInterval(focusTimer);
        focusTimer = null;
        snuffAndFinish(totalMs);
      }
    };
    if (focusTimer) clearInterval(focusTimer);
    focusTimer = setInterval(tick, 250);
    tick();
  }

  function finish(elapsedMs) {
    const mins = Math.max(1, Math.round(elapsedMs / 60000));
    const step = open.find((s) => s.id === sess.stepId);
    screen.replaceChildren(
      h(`
      <div>
        <div class="focus-head">
          <div class="focus-wordmark">focus session</div>
          <button class="focus-close" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="focus-body focus-body-timer">
          <div class="focus-finish-emoji">${icon('smoke', 40)}</div>
          <div class="focus-finish-headline">Session done</div>
          <div class="focus-finish-time">${mins} minute${mins === 1 ? '' : 's'} on ${esc(sess.projectTitle)}</div>
          <div class="focus-finish-msg">What did you get done?</div>
          <textarea id="fs-note" rows="2" placeholder="Optional — adds a timeline note" style="width:100%;padding:12px 14px;border-radius:9px;border:1px solid var(--border-strong);background:var(--input);color:var(--text);font:inherit;font-size:16px;resize:vertical;margin-bottom:12px"></textarea>
          <div class="focus-finish-actions">
            ${step ? `<button class="btn-sm btn-sm-sage" id="fs-markdone">Mark “${esc(step.title)}” done</button>` : ''}
            ${sess.planSessionId ? '<button class="btn-sm btn-sm-sage" id="fs-plandone">Mark planned focus done</button>' : ''}
            <button class="btn-sm btn-sm-amethyst" id="fs-again">Another session</button>
            <button class="btn-sm btn-sm-ghost" id="fs-close">Done</button>
          </div>
        </div>
      </div>
    `)
    );

    const saveNote = async () => {
      const text = screen.querySelector('#fs-note').value.trim();
      if (text) {
        try {
          await API.addJournal(sess.projectId, `[${mins}m focus] ${text}`);
        } catch {
          /* non-fatal */
        }
      }
    };

    on(screen, '.focus-close, #fs-close', 'click', async () => {
      await saveNote();
      close();
      if (state.view === 'project' && state.project && state.project.project.id === sess.projectId) {
        refreshDetail();
      }
    });
    if (step) {
      on(screen, '#fs-markdone', 'click', async (e) => {
        e.currentTarget.disabled = true;
        await saveNote();
        try {
          await API.updateStep(sess.projectId, step.id, { completed: true });
        } catch {
          /* toast shown */
        }
        close();
        if (state.view === 'project') refreshDetail();
      });
    }
    if (sess.planSessionId) {
      on(screen, '#fs-plandone', 'click', async (e) => {
        e.currentTarget.disabled = true;
        await saveNote();
        try {
          await API.updateSession(sess.projectId, sess.planSessionId, { status: 'done' });
        } catch {
          /* toast shown */
        }
        close();
        if (state.view === 'project') refreshDetail();
      });
    }
    on(screen, '#fs-again', 'click', async () => {
      await saveNote();
      sess.stepId = null;
      setup();
    });
  }

  document.body.appendChild(screen);
  setup();
}

boot();
