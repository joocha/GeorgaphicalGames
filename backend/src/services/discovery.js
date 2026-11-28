// Discovery service: the one shared entry point every game uses to show
// Discovery items after a round. Selection logic is in engine/discovery.js;
// this file builds the round's context, loads candidates and history, and
// records what the player was shown or opened.
//
// Two ways to describe a round (POST /api/discoveries):
//   {sessionId, round}            question-engine games (Levels 2-5): the
//                                 context is derived on the server from the
//                                 ANSWERED round, so nothing is revealed early.
//   {sessionId?, round?, context} client-run games (Level 1): the game sends
//                                 what the round was about (countries,
//                                 objects, topics); the session, if given,
//                                 fixes the game and level.
//
// Discovery never reads or writes scores, answers or progress, and a failure
// here never affects the game (the client ignores it).
// Documentation: docs/DISCOVERY_SYSTEM.md.
import { withTransaction } from '../db.js';
import { HttpError } from '../http-error.js';
import {
  selectDiscoveries, presentDiscovery, factObjects, clientContext, DEFAULT_LIMIT, MAX_LIMIT, DEFAULT_SUBJECT,
} from '../engine/discovery.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const MAX_CANDIDATES = 500;

const optionalUuid = (value, code, what) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new HttpError(404, code, `${what} not found`);
  return value;
};

function parseRequest(body) {
  const sessionId = optionalUuid(body.sessionId, 'session_not_found', 'Game session');
  const round = body.round ?? null;
  if (round !== null && !(Number.isInteger(round) && round >= 0)) {
    throw new HttpError(422, 'invalid_request', 'round must be a non-negative integer');
  }
  const limit = body.limit ?? DEFAULT_LIMIT;
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= MAX_LIMIT)) {
    throw new HttpError(422, 'invalid_request', `limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  const language = typeof body.language === 'string' && body.language.length <= 16 && LANG_RE.test(body.language)
    ? body.language : null;
  if (body.context !== undefined && (body.context === null || typeof body.context !== 'object' || Array.isArray(body.context))) {
    throw new HttpError(422, 'invalid_request', 'context must be an object');
  }
  return { sessionId, round, limit, language, context: body.context };
}

// Discovery settings of a game mode: game_modes.config.discovery, e.g.
// {"enabled": false} or {"subject": "chemistry"}. Absent = enabled, geography.
const modeSettings = (config) => ({
  enabled: config?.discovery?.enabled !== false,
  subject: config?.discovery?.subject || DEFAULT_SUBJECT,
});

// Context of an answered question-engine round, from the question as served.
export async function roundContext(db, sessionId, round) {
  const { rows: [r] } = await db.query(
    `SELECT a.answered_at, a.correct_answers, q.id AS question_id, q.code, q.category, q.subcategory, q.difficulty,
            q.answer_mode, q.options, q.map, q.fact_ref, o.code AS object_code
       FROM game_answers a
       JOIN question_bank q ON q.id = a.question_id
       LEFT JOIN geo_objects o ON o.id = q.map_object_id
      WHERE a.session_id = $1 AND a.round_index = $2`,
    [sessionId, round],
  );
  if (!r) throw new HttpError(404, 'round_not_found', `Round ${round} does not exist in this session`);
  // Never before the answer: Discovery would give the answer away.
  if (!r.answered_at) throw new HttpError(409, 'round_not_answered', `Answer round ${round} first`);

  // The correct answer as labels: country names, option labels or pair labels.
  const label = (list, id) => (Array.isArray(list) ? list.find((o) => o.id === id)?.label : undefined);
  let labels = [];
  if (r.answer_mode === 'options') labels = r.correct_answers.map((id) => label(r.options, id));
  else if (r.answer_mode === 'pairs') {
    labels = r.correct_answers.flatMap((p) => [label(r.options?.left, p.left), label(r.options?.right, p.right)]);
  } else labels = [...r.correct_answers, ...(r.map?.offMapAnswers || [])];
  labels = [...new Set(labels.filter((l) => typeof l === 'string'))];

  const objects = new Set([...(r.object_code ? [r.object_code] : []), ...factObjects(r.fact_ref)]);
  const countries = new Set();
  if (labels.length) {
    const { rows } = await db.query(
      `SELECT 'object' AS kind, code AS value FROM geo_objects
        WHERE name = ANY($1::text[]) AND verification_status = 'verified' AND is_active
       UNION ALL
       SELECT 'country', name FROM countries WHERE name = ANY($1::text[])`,
      [labels],
    );
    for (const row of rows) (row.kind === 'object' ? objects : countries).add(row.value);
  }
  return {
    questionId: r.question_id,
    questionCode: r.code,
    difficulty: r.difficulty,
    objects: [...objects],
    countries: [...countries],
    topics: [r.category, r.subcategory].filter(Boolean),
  };
}

// Objects linked to the round's objects by a verified relation (a river's
// mouth, a strait's seas, a mine's mineral...), in either direction.
async function relatedObjects(db, codes) {
  if (!codes.length) return [];
  const { rows } = await db.query(
    `SELECT t.code FROM geo_object_links l
       JOIN geo_objects s ON s.id = l.object_id JOIN geo_objects t ON t.id = l.related_object_id
      WHERE l.verification_status = 'verified' AND s.code = ANY($1::text[])
     UNION
     SELECT s.code FROM geo_object_links l
       JOIN geo_objects s ON s.id = l.object_id JOIN geo_objects t ON t.id = l.related_object_id
      WHERE l.verification_status = 'verified' AND t.code = ANY($1::text[])`,
    [codes],
  );
  return rows.map((r) => r.code).filter((c) => !codes.includes(c));
}

const PRESENT_COLUMNS = `
  i.id, i.code, i.subject, i.category, i.content_type, i.lat::float8 AS lat, i.lon::float8 AS lon,
  i.image_url, i.image_attribution, i.image_license, i.image_source_url, i.reference_url, i.data_year,
  s.name AS source_name, s.url AS source_url,
  (SELECT coalesce(json_agg(json_build_object('language', t.language, 'title', t.title, 'summary', t.summary,
                                              'fact', t.fact, 'image_alt', t.image_alt)), '[]'::json)
     FROM discovery_item_translations t WHERE t.item_id = i.id) AS translations`;

// Published items with the given ids, in the given order, ready for the client.
async function presentItems(db, ids, language) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT ${PRESENT_COLUMNS}
       FROM discovery_items i LEFT JOIN data_sources s ON s.id = i.data_source_id
      WHERE i.id = ANY($1::uuid[]) AND i.verification_status = 'verified' AND i.is_active`,
    [ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean).map((r) => presentDiscovery(r, language)).filter(Boolean);
}

// The shared Discovery call for any game. Returns {enabled, items}.
export async function discoverForRound(pool, userId, body = {}, { enabled = true } = {}) {
  if (!enabled) return { enabled: false, items: [] };
  const req = parseRequest(body);

  return withTransaction(pool, async (db) => {
    let session = null;
    if (req.sessionId) {
      const { rows } = await db.query(
        `SELECT s.id, s.scoring_rules, gm.config, l.code AS level_code
           FROM game_sessions s
           JOIN game_modes gm ON gm.id = s.game_mode_id
           LEFT JOIN game_levels l ON l.id = s.level_id
          WHERE s.id = $1 AND s.user_id = $2`,
        [req.sessionId, userId],
      );
      session = rows[0];
      if (!session) throw new HttpError(404, 'session_not_found', 'Game session not found');
    }
    const settings = modeSettings(session?.config);
    if (!settings.enabled) return { enabled: false, items: [] };

    const { rows: [profile] } = await db.query(`SELECT locale FROM user_profiles WHERE user_id = $1`, [userId]);
    const language = req.language || (profile?.locale && LANG_RE.test(profile.locale) ? profile.locale : 'en');

    // Same session and round asked again: the same items, recorded once.
    if (session && req.round !== null) {
      const { rows: again } = await db.query(
        `SELECT item_id FROM discovery_views
          WHERE user_id = $1 AND last_session_id = $2 AND last_round_index = $3
          ORDER BY last_shown_at, item_id`,
        [userId, session.id, req.round],
      );
      if (again.length) return { enabled: true, items: await presentItems(db, again.map((r) => r.item_id), language) };
    }

    let ctx;
    let questionId = null;
    if (session?.scoring_rules?.engine === 'question_engine') {
      if (req.round === null) throw new HttpError(422, 'invalid_request', 'round is required for this session');
      const rc = await roundContext(db, session.id, req.round);
      questionId = rc.questionId;
      ctx = { ...rc, subject: settings.subject, level: session.level_code };
    } else {
      if (req.context === undefined) throw new HttpError(422, 'invalid_request', 'context is required');
      const c = clientContext(req.context);
      ctx = session
        ? { ...c, subject: settings.subject, level: session.level_code ?? c.level }
        : { ...c, subject: c.subject || DEFAULT_SUBJECT };
    }
    ctx.relatedObjects = await relatedObjects(db, ctx.objects);
    ctx.sessionId = session?.id ?? null;

    const { rows: candidates } = await db.query(
      `SELECT id, subject, object_codes AS objects, country_names AS countries, topics, question_codes AS questions,
              level_codes AS levels, difficulty
         FROM discovery_items
        WHERE subject = $1 AND verification_status = 'verified' AND is_active
          AND (object_codes && $2::text[] OR country_names && $3::text[] OR topics && $4::text[]
               OR question_codes && $5::text[])
        LIMIT ${MAX_CANDIDATES}`,
      [ctx.subject, [...ctx.objects, ...ctx.relatedObjects], ctx.countries, ctx.topics,
        ctx.questionCode ? [ctx.questionCode] : []],
    );
    if (!candidates.length) return { enabled: true, items: [] };

    const { rows: seen } = await db.query(
      `SELECT item_id, last_shown_at, last_session_id FROM discovery_views
        WHERE user_id = $1 AND item_id = ANY($2::uuid[])`,
      [userId, candidates.map((c) => c.id)],
    );
    const history = new Map(seen.map((h) => [h.item_id, { lastShownAt: h.last_shown_at, lastSessionId: h.last_session_id }]));
    const chosen = selectDiscoveries({ candidates, context: ctx, history, limit: req.limit });
    if (!chosen.length) return { enabled: true, items: [] };

    const ids = chosen.map((c) => c.id);
    await db.query(
      `INSERT INTO discovery_views (user_id, item_id, last_session_id, last_round_index, last_level_code, last_question_id)
       SELECT $1, unnest($2::uuid[]), $3, $4, $5, $6
       ON CONFLICT (user_id, item_id) DO UPDATE SET
           last_shown_at = now(), shown_count = discovery_views.shown_count + 1,
           last_session_id = EXCLUDED.last_session_id, last_round_index = EXCLUDED.last_round_index,
           last_level_code = EXCLUDED.last_level_code, last_question_id = EXCLUDED.last_question_id`,
      [userId, ids, ctx.sessionId, req.round, ctx.level ?? null, questionId],
    );
    return { enabled: true, items: await presentItems(db, ids, language) };
  });
}

// The player opened an item's details. Only items that were shown to this
// player can be marked, so one player can never touch another's history.
export async function markDiscoveryOpened(pool, userId, rawItemId) {
  const itemId = optionalUuid(rawItemId, 'discovery_not_found', 'Discovery item');
  const { rowCount } = await pool.query(
    `UPDATE discovery_views SET opened_at = now(), open_count = open_count + 1
      WHERE user_id = $1 AND item_id = $2`,
    [userId, itemId],
  );
  if (!rowCount) throw new HttpError(404, 'discovery_not_found', 'Discovery item not found');
}
