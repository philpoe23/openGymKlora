/* Klora's PocketBase API rules for optional direct access from the apps: pure, no I/O, no imports.
 * (docs/superpowers/specs/2026-12-14-pocketbase-direct-access-design.md, section 2.)
 *
 * Read-only: only list and view rules are ever set; create, update and delete stay null, so every
 * write still goes through the API (spec section 5). storage.js applies these at start-up when
 * PB_DIRECT_URL is set, and all-null otherwise. Every collection of storage.js COLLECTIONS is
 * named in READ on purpose: a new collection gets no rules until someone decides (a test). */

export const RULE_KEYS = ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'];
export const NO_RULES = Object.freeze({ listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null });
/** The server's own notes in a workout state, never sent to a client (server.js forClient). */
export const SERVER_NOTES = ['_prior', '_unstamped'];
/** Fields hidden from everyone but superusers while direct access is on: `raw`/`data` of a user
 *  carry its session version, password date, reminder and invite bookkeeping, and
 *  `googleId` is the Google account the user signed in with. */
export const HIDDEN_WHEN_DIRECT = { users: ['raw', 'data', 'googleId'] };

const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
/** ADMIN_UIDS (a list or the env's comma-separated text) -> the ids a rule may name. */
export function staffIdsOf(list, log = console) {
  const out = new Set();
  const items = Array.isArray(list) ? list : String(list ?? '').split(',');
  for (const item of items) {
    const id = String(item).trim();
    if (!id) continue;
    if (ID_RE.test(id)) out.add(id);
    else log.warn?.(`pocketbase: an ADMIN_UIDS entry is not a user id and is left out of the API rules: ${JSON.stringify(id.slice(0, 40))}`);
  }
  return [...out].sort();
}

// The caller is a signed-in, enabled account of `users` (PocketBase reads these per request).
const ME = '@request.auth.id != "" && @request.auth.collectionName = "users" && @request.auth.disabled = false';
// Staff: the `admin` column, or an ADMIN_UIDS id (not stored in the column: written in as literals).
const staffClause = ids => '(' + ['@request.auth.admin = true', ...staffIdsOf(ids, {}).map(id => `@request.auth.id = "${id}"`)].join(' || ') + ')';

// Who may read each collection (spec section 2). null: superusers (the API) only.
export const READ = {
  users: 'self',
  push_subscriptions: null,
  invites: null,
  bookings: 'slots',
  programs: 'staff',
  forms: 'published',
  exercise_videos: 'signedIn',
  exercise_howtos: 'signedIn',
  training: 'owner',
  training_notes: 'staffOwned',
  training_assignments: 'owner',
  training_messages: 'owner',
  training_goals: 'owner',
  form_responses: 'owner',
  workout_state: 'owner',
  workout_settings: 'ownerSettings',
  workouts: 'owner',
  routines: 'owner',
  custom_exercises: 'owner',
  bodyweight: 'owner',
  measurements: 'owner',
  photo_albums: null,
  documents: null,
  audit_log: null,
  files: null
};

/** The five rules of `coll` with direct access on; staffIds: ADMIN_UIDS (checked again here). */
export function rulesFor(coll, { staffIds = [] } = {}) {
  const kind = Object.prototype.hasOwnProperty.call(READ, coll) ? READ[coll] : null;
  if (!kind) return { ...NO_RULES };
  const STAFF = staffClause(staffIds);
  // `user != ""`: a row whose account the codec did not know (relation blank) is nobody's.
  const OWNER = `user != "" && (user = @request.auth.id || ${STAFF})`;
  const rule = {
    self: `${ME} && (id = @request.auth.id || ${STAFF})`,
    owner: `${ME} && ${OWNER}`,
    // `name != ""`: a setting whose value holds a lone surrogate is stored with its columns blank
    // (records.js encodeItem, `~raw`), so only its `raw` would say it is `_prior`: such rows stay
    // closed, whatever they are (an app reads that rare setting through the API).
    ownerSettings: `${ME} && ${OWNER} && name != ""${SERVER_NOTES.map(n => ` && name != "${n}"`).join('')}`,
    staffOwned: `${ME} && user != "" && ${STAFF}`,
    staff: `${ME} && ${STAFF}`,
    signedIn: ME,
    published: `${ME} && (published = true || ${STAFF})`,
    // An open slot is blank in every booked marker and has nothing in `extra`: a booking whose
    // client PocketBase does not know is stored with `client` blank and the id in `extra` (as
    // `user != ""` above), and must not show to every client as "open" (review A, I-1). An open
    // slot holding something unusual in `extra` is then hidden too (fails closed; the API shows it).
    slots: `${ME} && ((client = "" && by = "" && bookedAt = "" && extra = null) || client = @request.auth.id || ${STAFF})`
  }[kind];
  return { listRule: rule, viewRule: rule, createRule: null, updateRule: null, deleteRule: null };
}
