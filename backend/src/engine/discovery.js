// Discovery engine: pure logic, no I/O. Decides which Discovery items are
// relevant to an answered round, picks a varied selection for a player and
// turns a database row into what the client shows.
//
// A Discovery item is educational extra content (a place, a concept, a
// statistic...) linked to verified knowledge: geographic objects, countries,
// topics (question categories) and question codes. The game supplies a
// *context* describing the round; the engine never knows which game it is.
//
//   context = { subject, level, difficulty, questionCode, objects, relatedObjects,
//               countries, topics, sessionId }
//
// Documentation: docs/DISCOVERY_SYSTEM.md.
import { project } from './geo.js';

export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 7;
export const DEFAULT_SUBJECT = 'geography';

// Relevance weights. A link to the exact question or object is strong; a
// shared country or topic is context. See "Selection algorithm" in the docs.
export const WEIGHTS = Object.freeze({
  question: 6, object: 4, relatedObject: 2, countryFocused: 2, countryBroad: 1, topic: 1,
});
// A country link only counts on its own when the round is about a few
// countries (Level 1: one). A river through ten countries would otherwise
// pull in everything located in any of them.
export const FOCUSED_COUNTRIES = 3;
// Items the player has already seen rank lower, but a strongly related seen
// item still beats a loosely related new one.
export const SEEN_PENALTY = 1.5;
export const DIFFICULTY_PENALTY = 1;

const overlap = (a = [], b = []) => {
  if (!a.length || !b.length) return 0;
  const set = new Set(b);
  return a.filter((v) => set.has(v)).length;
};

// Valid WGS84 coordinates, or null. Never invents a location.
export function validCoordinates(lat, lon) {
  if (lat === null || lat === undefined || lon === null || lon === undefined) return null;
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { lat: la, lon: lo };
}

// How an item is shown: on the map when it has a real location, otherwise as
// a card. Decided by the content, never by the game.
export const presentationOf = (item) => (validCoordinates(item.lat, item.lon) ? 'map' : 'card');

// Relevance of one item to a round. Returns {score, reasons}; score 0 means
// "not related" and the item is never shown, whatever the free slots.
export function relevance(item, ctx) {
  const reasons = [];
  if (ctx.subject && item.subject !== ctx.subject) return { score: 0, reasons };
  if (item.levels?.length && !(ctx.level && item.levels.includes(ctx.level))) return { score: 0, reasons };

  let score = 0;
  let anchored = false;
  if (ctx.questionCode && item.questions?.includes(ctx.questionCode)) {
    score += WEIGHTS.question; anchored = true; reasons.push('question');
  }
  if (overlap(item.objects, ctx.objects)) {
    score += WEIGHTS.object; anchored = true; reasons.push('object');
  } else if (overlap(item.objects, ctx.relatedObjects)) {
    score += WEIGHTS.relatedObject; anchored = true; reasons.push('related_object');
  }
  if (overlap(item.topics, ctx.topics)) {
    score += WEIGHTS.topic; anchored = true; reasons.push('topic');
  }
  const countryCount = ctx.countries?.length || 0;
  if (overlap(item.countries, ctx.countries)) {
    const focused = countryCount <= FOCUSED_COUNTRIES;
    score += focused ? WEIGHTS.countryFocused : WEIGHTS.countryBroad;
    if (focused) anchored = true;
    reasons.push('country');
  }
  return anchored ? { score, reasons } : { score: 0, reasons: [] };
}

function shuffled(list, rnd) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Picks up to `limit` items for the round.
//   candidates: [{id, subject, objects, countries, topics, questions, levels, difficulty}]
//   history:    Map(itemId → {lastShownAt: Date, lastSessionId})
// Rules: only related items; never twice in one selection; never an item
// already shown in this session; unseen items before seen ones (seen ones
// by oldest first); random order among equals. Returns fewer items, or none,
// rather than unrelated ones.
export function selectDiscoveries({ candidates, context, history = new Map(), limit = DEFAULT_LIMIT, rnd = Math.random }) {
  const max = Math.max(0, Math.min(MAX_LIMIT, Number.isInteger(limit) ? limit : DEFAULT_LIMIT));
  const seenIds = new Set();
  const scored = [];
  for (const item of shuffled(candidates, rnd)) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    const { score, reasons } = relevance(item, context);
    if (score <= 0) continue;
    const h = history.get(item.id);
    if (h && context.sessionId && h.lastSessionId === context.sessionId) continue;
    let rank = score;
    if (h) rank -= SEEN_PENALTY;
    if (context.difficulty && item.difficulty > context.difficulty + 1) rank -= DIFFICULTY_PENALTY;
    scored.push({ item, rank, reasons, lastShown: h ? new Date(h.lastShownAt).getTime() : -Infinity });
  }
  // Stable sort keeps the shuffle as the tie-breaker.
  scored.sort((a, b) => b.rank - a.rank || a.lastShown - b.lastShown);
  return scored.slice(0, max).map(({ item, reasons }) => ({ ...item, reasons }));
}

// Translation for `language`, falling back to its base language ("pt-BR" →
// "pt"), then English, then any translation. Returns null when there is none.
export function pickTranslation(translations, language) {
  if (!translations?.length) return null;
  const want = String(language || 'en').toLowerCase();
  const by = new Map(translations.map((t) => [t.language.toLowerCase(), t]));
  return by.get(want) || by.get(want.split('-')[0]) || by.get('en') || translations[0];
}

// Category names shown to players, per language; unknown categories and
// languages fall back to English, then to the code itself.
export const CATEGORY_LABELS = Object.freeze({
  en: {
    geography: 'Geography', history: 'History', chemistry: 'Chemistry', physics: 'Physics', biology: 'Biology',
    technology: 'Technology', culture: 'Culture', nature: 'Nature', science: 'Science', architecture: 'Architecture',
    people: 'People', inventions: 'Inventions', discoveries: 'Discoveries', resources: 'Resources', climate: 'Climate',
    oceans: 'Oceans',
  },
});
export function categoryLabel(code, language = 'en') {
  const base = String(language).toLowerCase().split('-')[0];
  return CATEGORY_LABELS[base]?.[code] || CATEGORY_LABELS.en[code]
    || String(code).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

const httpsOrNull = (url) => (typeof url === 'string' && /^https:\/\/[^\s]+$/.test(url) ? url : null);

// What the client receives for one item. Missing parts are null, never
// placeholders, so the client can leave them out.
export function presentDiscovery(row, language) {
  const t = pickTranslation(row.translations, language);
  if (!t?.title) return null;
  const coords = validCoordinates(row.lat, row.lon);
  const imageUrl = httpsOrNull(row.image_url);
  const [x, y] = coords ? project(coords.lat, coords.lon) : [];
  return {
    id: row.id,
    code: row.code,
    presentation: coords ? 'map' : 'card',
    subject: row.subject,
    category: row.category,
    categoryLabel: categoryLabel(row.category, t.language),
    type: row.content_type,
    language: t.language,
    title: t.title,
    summary: t.summary || null,
    fact: t.fact || null,
    location: coords ? { lat: coords.lat, lon: coords.lon, x, y } : null,
    image: imageUrl ? {
      url: imageUrl,
      alt: t.image_alt || t.title,
      attribution: row.image_attribution || null,
      license: row.image_license || null,
      sourceUrl: httpsOrNull(row.image_source_url),
    } : null,
    referenceUrl: httpsOrNull(row.reference_url),
    source: row.source_name ? { name: row.source_name, url: httpsOrNull(row.source_url), year: row.data_year ?? null } : null,
  };
}

// Geographic objects named in a question's fact reference (fact_ref), e.g.
// {"object":"danube"}, {"intersect":[...]}, {"stat":{"resource":"copper"}},
// {"pairs":{"objects":[...]}} → ["danube", ...].
export function factObjects(fact, out = new Set()) {
  if (!fact || typeof fact !== 'object') return out;
  if (Array.isArray(fact)) { fact.forEach((f) => factObjects(f, out)); return out; }
  if (typeof fact.object === 'string') out.add(fact.object);
  if (Array.isArray(fact.objects)) fact.objects.forEach((o) => typeof o === 'string' && out.add(o));
  if (typeof fact.resource === 'string') out.add(fact.resource);
  for (const key of ['intersect', 'stat', 'pairs', 'stats']) if (fact[key]) factObjects(fact[key], out);
  return out;
}

// Normalizes a context sent by a client-run game (Level 1). Only codes and
// names are accepted, a bounded number of each; anything else is dropped.
const CODE_RE = /^[a-z][a-z0-9_]*$/;
const QCODE_RE = /^[a-z0-9][a-z0-9_.-]*$/;
const MAX_ENTRIES = 20;
const list = (v, ok) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && ok(x)))].slice(0, MAX_ENTRIES) : []);
export function clientContext(raw = {}) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    subject: typeof c.subject === 'string' && CODE_RE.test(c.subject) && c.subject.length <= 32 ? c.subject : null,
    level: typeof c.level === 'string' && CODE_RE.test(c.level) && c.level.length <= 32 ? c.level : null,
    difficulty: [1, 2, 3].includes(c.difficulty) ? c.difficulty : null,
    questionCode: typeof c.question === 'string' && QCODE_RE.test(c.question) && c.question.length <= 120 ? c.question : null,
    objects: list(c.objects, (x) => CODE_RE.test(x) && x.length <= 64),
    relatedObjects: [],
    countries: list(c.countries, (x) => x.length > 0 && x.length <= 120),
    topics: list(c.topics, (x) => CODE_RE.test(x) && x.length <= 64),
  };
}
