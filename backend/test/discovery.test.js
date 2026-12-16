// Discovery System: the selection engine (unit), content validation, and
// the shared API end to end on PGlite for every kind of game: Level 1
// (client-run), Levels 2-5 (question engine) and a new game added later.
// Also checks that Discovery never changes answers, scores or results, that
// one player's history is never visible to another, and that the migration
// leaves existing data untouched.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  startHarness, applyMigrations, migrationNames, correctAnswerFor, INTERNAL_TOKEN,
} from './helpers.js';
import {
  selectDiscoveries, relevance, validCoordinates, presentationOf, pickTranslation, presentDiscovery,
  factObjects, clientContext, categoryLabel, DEFAULT_LIMIT, MAX_LIMIT,
} from '../src/engine/discovery.js';
import { project } from '../src/engine/geo.js';
import { buildContent, loadContentFiles } from '../src/content/build.js';
import { importContent } from '../src/content/import.js';
import { discoverForRound, roundContext } from '../src/services/discovery.js';

// --- engine (unit) ------------------------------------------------------------

const item = (id, f = {}) => ({ id, subject: 'geography', objects: [], countries: [], topics: [], questions: [], levels: [], difficulty: 1, ...f });
const seq = (...values) => { let i = 0; return () => values[i++ % values.length]; };

describe('discovery engine', () => {
  const pool = [
    item('baikal', { objects: ['lake_baikal'], countries: ['Russia'], topics: ['lakes'] }),
    item('ladoga', { objects: ['lake_ladoga'], countries: ['Russia'], topics: ['lakes'] }),
    item('victoria', { objects: ['lake_victoria'], countries: ['Kenya', 'Uganda', 'Tanzania'], topics: ['lakes'] }),
    item('superior', { objects: ['lake_superior'], countries: ['Canada', 'United States'], topics: ['lakes'] }),
    item('titicaca', { objects: ['lake_titicaca'], countries: ['Peru', 'Bolivia'], topics: ['lakes'] }),
    item('tanganyika', { objects: ['lake_tanganyika'], topics: ['lakes'] }),
    item('chad', { objects: ['lake_chad'], topics: ['lakes'] }),
    item('everest', { objects: ['mount_everest'], countries: ['Nepal', 'China'], topics: ['peaks'] }),
  ];
  const lakes = { subject: 'geography', objects: ['lake_baikal'], countries: ['Russia'], topics: ['lakes'] };

  test('selects up to 5 by default, never more than 7, without duplicates', () => {
    const got = selectDiscoveries({ candidates: [...pool, ...pool], context: lakes });
    assert.equal(got.length, DEFAULT_LIMIT);
    assert.equal(new Set(got.map((g) => g.id)).size, got.length);
    const seven = selectDiscoveries({ candidates: pool, context: lakes, limit: 50 });
    assert.ok(seven.length <= MAX_LIMIT);
    assert.equal(selectDiscoveries({ candidates: pool, context: lakes, limit: 2 }).length, 2);
  });

  test('only related items: the strongest link comes first, unrelated ones never fill slots', () => {
    const got = selectDiscoveries({ candidates: pool, context: lakes, limit: 7 });
    assert.equal(got[0].id, 'baikal');
    assert.ok(!got.some((g) => g.id === 'everest'), 'a mountain is not related to a lake question');
    assert.ok(got.every((g) => g.reasons.length > 0));
  });

  test('insufficient or no content: fewer items, or none, never padding', () => {
    const one = selectDiscoveries({ candidates: pool, context: { subject: 'geography', objects: ['mount_everest'] } });
    assert.deepEqual(one.map((g) => g.id), ['everest']);
    assert.deepEqual(selectDiscoveries({ candidates: pool, context: { subject: 'geography', countries: ['Iceland'] } }), []);
    assert.deepEqual(selectDiscoveries({ candidates: [], context: lakes }), []);
  });

  test('another subject is never shown (gold in chemistry is not a geography landmark)', () => {
    const chem = item('gold_chem', { subject: 'chemistry', objects: ['gold'], topics: ['gold'] });
    const geo = item('witwatersrand', { objects: ['witwatersrand'], topics: ['gold'], countries: ['South Africa'] });
    const forChemistry = selectDiscoveries({ candidates: [chem, geo], context: { subject: 'chemistry', topics: ['gold'] } });
    assert.deepEqual(forChemistry.map((g) => g.id), ['gold_chem']);
    const forGeography = selectDiscoveries({ candidates: [chem, geo], context: { subject: 'geography', topics: ['gold'] } });
    assert.deepEqual(forGeography.map((g) => g.id), ['witwatersrand']);
  });

  test('a shared country alone only counts when the round is about a few countries', () => {
    const alps = item('alps', { objects: ['alps'], countries: ['Germany', 'Austria'], topics: ['mountain_ranges'] });
    const danube = { subject: 'geography', objects: ['danube'], topics: ['rivers'],
      countries: ['Germany', 'Austria', 'Slovakia', 'Hungary', 'Croatia', 'Serbia', 'Romania', 'Bulgaria', 'Moldova', 'Ukraine'] };
    assert.equal(relevance(alps, danube).score, 0);
    assert.ok(relevance(alps, { subject: 'geography', countries: ['Austria'] }).score > 0, 'Level 1: one country');
  });

  test('level restrictions and links to a question are respected', () => {
    const onlyMaster = item('m', { topics: ['lakes'], levels: ['master'] });
    assert.equal(relevance(onlyMaster, { ...lakes, level: 'hydro' }).score, 0);
    assert.ok(relevance(onlyMaster, { ...lakes, level: 'master' }).score > 0);
    const linked = item('q', { questions: ['hydro.x'] });
    assert.ok(relevance(linked, { subject: 'geography', questionCode: 'hydro.x' }).score > relevance(pool[1], lakes).score - 1);
  });

  test('history: unseen first, oldest seen next, never twice in one session', () => {
    const history = new Map([
      ['baikal', { lastShownAt: new Date('2026-11-27'), lastSessionId: 'old' }],
      ['ladoga', { lastShownAt: new Date('2026-11-28T10:00:00Z'), lastSessionId: 'now' }],
      ['victoria', { lastShownAt: new Date('2026-11-20'), lastSessionId: 'older' }],
    ]);
    const ctx = { ...lakes, objects: [], countries: [], sessionId: 'now' };
    const got = selectDiscoveries({ candidates: pool, context: ctx, history, limit: 7 }).map((g) => g.id);
    assert.ok(!got.includes('ladoga'), 'already shown in this session');
    const seenAt = (id) => got.indexOf(id);
    for (const fresh of ['superior', 'titicaca', 'tanganyika', 'chad']) assert.ok(seenAt(fresh) < seenAt('victoria'));
    assert.ok(seenAt('victoria') < seenAt('baikal'), 'older seen item before the more recent one');
  });

  test('a strongly related item already seen still beats a loosely related new one', () => {
    const history = new Map([['baikal', { lastShownAt: new Date(), lastSessionId: 'other' }]]);
    const got = selectDiscoveries({ candidates: pool, context: lakes, history, limit: 3 });
    assert.equal(got[0].id, 'baikal');
  });

  test('selection is randomized among equally related items', () => {
    const ctx = { subject: 'geography', topics: ['lakes'] };
    const orders = new Set();
    for (const r of [seq(0.1), seq(0.9), seq(0.5, 0.2), seq(0.7, 0.3, 0.05)]) {
      orders.add(selectDiscoveries({ candidates: pool, context: ctx, rnd: r, limit: 7 }).map((g) => g.id).join());
    }
    assert.ok(orders.size > 1);
  });

  test('items much harder than the round rank lower', () => {
    const easy = item('easy', { topics: ['lakes'], difficulty: 1 });
    const hard = item('hard', { topics: ['lakes'], difficulty: 3 });
    for (const r of [seq(0.1), seq(0.9)]) {
      assert.deepEqual(selectDiscoveries({ candidates: [hard, easy], context: { subject: 'geography', topics: ['lakes'], difficulty: 1 }, rnd: r }).map((g) => g.id), ['easy', 'hard']);
    }
  });

  test('coordinates: valid ones become map items, invalid or missing ones never get invented', () => {
    assert.deepEqual(validCoordinates(53.3, 108), { lat: 53.3, lon: 108 });
    assert.equal(validCoordinates(91, 0), null);
    assert.equal(validCoordinates(0, -181), null);
    assert.equal(validCoordinates('x', 1), null);
    assert.equal(validCoordinates(null, 10), null);
    assert.equal(validCoordinates(10, undefined), null);
    assert.equal(presentationOf({ lat: 1, lon: 2 }), 'map');
    assert.equal(presentationOf({ lat: null, lon: null }), 'card');
    assert.equal(presentationOf({ lat: 120, lon: 2 }), 'card');
  });

  test('translations fall back to the base language, then English, then any', () => {
    const t = [{ language: 'en', title: 'E' }, { language: 'pt', title: 'P' }, { language: 'ka', title: 'K' }];
    assert.equal(pickTranslation(t, 'pt-BR').title, 'P');
    assert.equal(pickTranslation(t, 'KA').title, 'K');
    assert.equal(pickTranslation(t, 'de').title, 'E');
    assert.equal(pickTranslation([{ language: 'ka', title: 'K' }], 'de').title, 'K');
    assert.equal(pickTranslation([], 'en'), null);
    assert.equal(categoryLabel('nature', 'de'), 'Nature');
    assert.equal(categoryLabel('marine_life'), 'Marine life');
  });

  test('presentation: missing image, text, link or source give nulls, never broken values', () => {
    const base = { id: 'i', code: 'c', subject: 'geography', category: 'nature', content_type: 'place', lat: 53.3, lon: 108,
      translations: [{ language: 'en', title: 'Lake Baikal', summary: null, fact: null, image_alt: null }] };
    const p = presentDiscovery(base, 'en');
    assert.equal(p.presentation, 'map');
    assert.deepEqual([p.location.x, p.location.y], project(53.3, 108));
    assert.equal(p.image, null); assert.equal(p.summary, null); assert.equal(p.fact, null);
    assert.equal(p.referenceUrl, null); assert.equal(p.source, null);
    const unsafe = presentDiscovery({ ...base, lat: null, lon: null, image_url: 'http://x/y.jpg', reference_url: 'javascript:alert(1)' }, 'en');
    assert.equal(unsafe.presentation, 'card'); assert.equal(unsafe.location, null);
    assert.equal(unsafe.image, null); assert.equal(unsafe.referenceUrl, null);
    assert.equal(presentDiscovery({ ...base, translations: [] }, 'en'), null);
    const img = presentDiscovery({ ...base, image_url: 'https://e.org/a.jpg', image_attribution: 'A', image_license: 'CC0' }, 'ka');
    assert.equal(img.image.alt, 'Lake Baikal');
    assert.equal(img.language, 'en');
  });

  test('fact references name their objects; client contexts are sanitized', () => {
    assert.deepEqual([...factObjects({ intersect: [{ object: 'andes', countries: 'crosses' }, { object: 'amazon', countries: 'flows_through' }] })], ['andes', 'amazon']);
    assert.deepEqual([...factObjects({ stat: { resource: 'copper', metric: 'mine_production', year: 2024, rank: 1 } })], ['copper']);
    assert.deepEqual([...factObjects({ pairs: { objects: ['danube', 'volga'], links: 'mouth' } })], ['danube', 'volga']);
    assert.deepEqual([...factObjects({ pairs: { stats: [{ label: 'x', resource: 'lithium' }] } })], ['lithium']);
    const c = clientContext({ subject: 'Bad!', level: 'atlas', countries: ['Peru', 5, 'x'.repeat(200), 'Peru'], objects: ['ok', 'NO'], topics: Array(50).fill('t') });
    assert.equal(c.subject, null);
    assert.equal(c.level, 'atlas');
    assert.deepEqual(c.countries, ['Peru']);
    assert.deepEqual(c.objects, ['ok']);
    assert.deepEqual(c.topics, ['t']);
    assert.deepEqual(clientContext(null).countries, []);
  });
});

// --- content validation -------------------------------------------------------

const fresh = () => {
  const raw = loadContentFiles();
  return { ...raw, discoveryFiles: JSON.parse(JSON.stringify(raw.discoveryFiles)) };
};
const withItem = (fields, file = {}) => {
  const raw = fresh();
  raw.discoveryFiles = [{ file: 't.json', data: { subject: 'geography', status: 'draft', ...file, items: [{
    code: 't.item', category: 'nature', type: 'place', source: 'wikipedia', topics: ['lakes'],
    text: { en: { title: 'Test', summary: 'Test summary.' } }, ...fields }] } }];
  return buildContent(raw);
};

describe('discovery content', () => {
  test('the seed content is valid and every map item uses its verified object’s coordinates', () => {
    const { content, errors } = buildContent(loadContentFiles());
    assert.deepEqual(errors, []);
    assert.ok(content.discoveries.length >= 50);
    const objects = new Map(content.objects.map((o) => [o.code, o]));
    for (const d of content.discoveries) {
      if (d.lat !== null) {
        const o = objects.get(d.geoObjectCode);
        assert.ok(o, `${d.code}: a location must come from a verified object`);
        assert.deepEqual([d.lat, d.lon], [o.lat, o.lon], d.code);
      } else if (d.geoObjectCode) {
        assert.equal(objects.get(d.geoObjectCode).lat, null, `${d.code}: has an object with coordinates but no location`);
      }
      assert.ok(d.translations.some((t) => t.language === 'en'));
      if (d.imageUrl) assert.ok(d.imageAttribution && d.imageLicense, `${d.code}: image without rights information`);
      if (d.contentType === 'statistic') assert.ok(['mine_production', 'reserves', 'identified_resources'].includes(d.metadata.statistic.metric));
    }
    assert.ok(content.discoveries.some((d) => d.lat === null), 'non-geographic items exist and have no coordinates');
  });

  test('objects add their verified countries; links to questions are checked', () => {
    const { content } = buildContent(loadContentFiles());
    const baikal = content.discoveries.find((d) => d.code === 'geo.lake_baikal');
    assert.deepEqual(baikal.countryNames, ['Russia']);
    assert.match(withItem({ questions: ['no.such.question'] }).warnings.join(), /not in the content files/);
  });

  test('invented or invalid locations are rejected', () => {
    assert.match(withItem({ location: { lat: 10, lon: 20 } }).errors.join(), /needs a source/);
    assert.match(withItem({ location: { lat: 100, lon: 20, source: 'wikipedia' } }).errors.join(), /out of range/);
    assert.deepEqual(withItem({ location: { lat: 10, lon: 20, source: 'wikidata' } }).errors, []);
    assert.equal(withItem({ object: 'danube' }).content.discoveries[0].lat, null, 'a river has no point; no coordinates are made up');
    assert.equal(withItem({ object: 'lake_baikal', location: false }).content.discoveries[0].lat, null);
  });

  test('unknown or unverified objects, images without rights, bad links and missing English are rejected', () => {
    assert.match(withItem({ object: 'atlantis' }).errors.join(), /unknown object/);
    const raw = fresh();
    raw.objects.objects.find((o) => o.code === 'lake_baikal').status = 'draft';
    raw.discoveryFiles = [{ file: 't.json', data: { items: [{ code: 't.x', category: 'nature', type: 'place', source: 'wikipedia', object: 'lake_baikal', text: { en: { title: 'T' } } }] } }];
    assert.match(buildContent(raw).errors.join(), /not verified/);
    assert.match(withItem({ image: { url: 'https://e.org/a.jpg' } }).errors.join(), /attribution and license/);
    assert.match(withItem({ image: { url: 'http://e.org/a.jpg', attribution: 'A', license: 'CC0' } }).errors.join(), /https/);
    assert.match(withItem({ reference: 'ftp://e.org' }).errors.join(), /https/);
    assert.match(withItem({ text: { ka: { title: 'ტ' } } }).errors.join(), /English/);
    assert.match(withItem({ text: { en: { title: '' } } }).errors.join(), /title is required/);
    assert.match(withItem({ topics: undefined }).errors.join(), /at least one/);
    assert.match(withItem({ source: 'blog' }).errors.join(), /unknown source/);
    assert.match(withItem({ countries: ['Narnia'] }).errors.join(), /unknown country/);
  });

  test('statistics name their type and year; verified items need a reviewer', () => {
    assert.match(withItem({ type: 'statistic' }).errors.join(), /statistic.metric/);
    assert.match(withItem({ type: 'statistic', statistic: { metric: 'production', year: 2024 } }).errors.join(), /statistic.metric/);
    assert.match(withItem({ type: 'statistic', statistic: { metric: 'reserves' } }).errors.join(), /statistic.year/);
    assert.match(withItem({}, { status: 'verified' }).errors.join(), /reviewedBy/);
    assert.deepEqual(withItem({}, { status: 'verified', reviewedBy: 'test' }).errors, []);
  });
});

// --- API end to end -----------------------------------------------------------

const ANA = { id: 710000001, first_name: 'Ana' };
const LEVAN = { id: 710000002, first_name: 'Levan' };

describe('discovery API', () => {
  let h;
  let ana;
  let levan;
  before(async () => {
    h = await startHarness();
    ana = await h.login(ANA);
    levan = await h.login(LEVAN);
    for (const u of [ana, levan]) {
      await h.db.query(`INSERT INTO user_level_unlocks (user_id, level_id, source, granted_by)
                        SELECT $1, id, 'admin', 'test' FROM game_levels WHERE code IN ('hydro', 'earth', 'resources', 'master')`, [u.userId]);
    }
  });
  after(async () => { await h.stop(); });

  const discover = (u, body) => h.call('POST', '/discoveries', { token: u.token, body });
  const views = async (u) => (await h.db.query(`SELECT * FROM discovery_views WHERE user_id = $1`, [u.userId])).rows;

  test('the content import loads the Discovery items with their translations', async () => {
    assert.ok(h.importSummary.discoveries.inserted >= 50);
    const { rows: [c] } = await h.db.query(
      `SELECT count(*)::int AS items, count(*) FILTER (WHERE lat IS NOT NULL)::int AS on_map,
              (SELECT count(*)::int FROM discovery_item_translations) AS texts FROM discovery_items`);
    assert.equal(c.items, h.importSummary.discoveries.inserted);
    assert.ok(c.on_map > 0 && c.on_map < c.items);
    assert.equal(c.texts, c.items);
    const again = await importContent(h.pool, buildContent(loadContentFiles()).content);
    assert.equal(again.discoveries.unchanged, c.items, 'a second import changes nothing');
  });

  test('needs a valid player token', async () => {
    const r = await h.call('POST', '/discoveries', { body: { context: { countries: ['Russia'] } } });
    assert.equal(r.status, 401);
  });

  test('question engine: nothing before the answer; related items after it; the answer flow is unchanged', async () => {
    const start = await h.call('POST', '/sessions', { token: ana.token, body: { level: 'hydro', clientPlatform: 'telegram' } });
    const sid = start.body.session.id;
    const early = await discover(ana, { sessionId: sid, round: 0 });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'round_not_answered');
    assert.equal((await views(ana)).length, 0);

    const answersBefore = [];
    let total = 0;
    for (const q of start.body.questions) {
      const answer = await correctAnswerFor(h.db, sid, q.round);
      const res = await h.call('POST', `/sessions/${sid}/answers`, { token: ana.token, body: { round: q.round, answer } });
      assert.equal(res.status, 201);
      // The answer response is exactly what it was before Discovery existed.
      assert.deepEqual(Object.keys(res.body).sort(), ['answeredRounds', 'basePoints', 'correct', 'explanation', 'fraction', 'isCorrect',
        'multiplier', 'object', 'offMapAnswers', 'points', 'responseMs', 'round', 'score', 'source', 'streak', 'streakBonus', 'totalRounds']);
      total += res.body.points;
      answersBefore.push((await h.db.query(`SELECT * FROM game_answers WHERE session_id = $1 AND round_index = $2`, [sid, q.round])).rows[0]);

      const d = await discover(ana, { sessionId: sid, round: q.round });
      assert.equal(d.status, 200, JSON.stringify(d.body));
      assert.equal(d.body.enabled, true);
      assert.ok(d.body.items.length <= 5);
      assert.equal(new Set(d.body.items.map((i) => i.id)).size, d.body.items.length);
      // Every item is related to the answered question.
      const ctx = await roundContext(h.db, sid, q.round);
      const { rows: rel } = await h.db.query(
        `SELECT DISTINCT t.code FROM geo_object_links l JOIN geo_objects s ON s.id = l.object_id JOIN geo_objects t ON t.id = l.related_object_id
          WHERE s.code = ANY($1) UNION SELECT DISTINCT s.code FROM geo_object_links l JOIN geo_objects s ON s.id = l.object_id
          JOIN geo_objects t ON t.id = l.related_object_id WHERE t.code = ANY($1)`, [ctx.objects]);
      for (const it of d.body.items) {
        const { rows: [row] } = await h.db.query(
          `SELECT subject, object_codes AS objects, country_names AS countries, topics, question_codes AS questions, level_codes AS levels
             FROM discovery_items WHERE id = $1`, [it.id]);
        const score = relevance(row, { ...ctx, subject: 'geography', level: 'hydro', relatedObjects: rel.map((r) => r.code) }).score;
        assert.ok(score > 0, `${it.code} is not related to ${ctx.questionCode}`);
        if (it.presentation === 'map') assert.ok(Number.isFinite(it.location.x) && Number.isFinite(it.location.y));
        else assert.equal(it.location, null);
      }
    }
    // Discovery wrote nothing to the rounds; the result is the server's own sum.
    const { rows: after } = await h.db.query(`SELECT * FROM game_answers WHERE session_id = $1 ORDER BY round_index`, [sid]);
    assert.deepEqual(after, answersBefore);
    const done = await h.call('POST', `/sessions/${sid}/complete`, { token: ana.token, body: {} });
    assert.equal(done.status, 201);
    assert.equal(done.body.result.score, total);
    const seen = await views(ana);
    assert.ok(seen.length > 0, 'the seed content has items for hydro questions');
    assert.ok(seen.every((v) => v.last_level_code === 'hydro' && v.last_session_id === sid));
  });

  test('asking again for the same round returns the same items and records them once', async () => {
    const start = await h.call('POST', '/sessions', { token: ana.token, body: { level: 'earth', clientPlatform: 'telegram' } });
    const sid = start.body.session.id;
    for (const q of start.body.questions) {
      await h.call('POST', `/sessions/${sid}/answers`, { token: ana.token, body: { round: q.round, answer: await correctAnswerFor(h.db, sid, q.round) } });
      const a = await discover(ana, { sessionId: sid, round: q.round });
      if (!a.body.items.length) continue;
      const counts = Object.fromEntries((await views(ana)).map((v) => [v.item_id, v.shown_count]));
      const b = await discover(ana, { sessionId: sid, round: q.round });
      assert.deepEqual(b.body.items.map((i) => i.id).sort(), a.body.items.map((i) => i.id).sort());
      assert.deepEqual(Object.fromEntries((await views(ana)).map((v) => [v.item_id, v.shown_count])), counts);
      return;
    }
    assert.fail('no earth round had Discovery items');
  });

  test('Level 1 (client-run): the country of the round, recorded against the session', async () => {
    const start = await h.call('POST', '/sessions', { token: levan.token, body: { game: 'telegram_country_quiz', mode: 'easy', clientPlatform: 'telegram' } });
    const sid = start.body.session.id;
    const d = await discover(levan, { sessionId: sid, round: 0, context: { level: 'hydro', countries: ['Russia'], topics: ['countries'] } });
    assert.equal(d.status, 200);
    assert.ok(d.body.items.length >= 2, 'several verified items are about Russia');
    const { rows } = await h.db.query(`SELECT country_names FROM discovery_items WHERE id = ANY($1)`, [d.body.items.map((i) => i.id)]);
    assert.ok(rows.every((r) => r.country_names.includes('Russia')));
    const v = await views(levan);
    assert.ok(v.every((r) => r.last_session_id === sid && r.last_round_index === 0));
    assert.ok(v.every((r) => r.last_level_code === 'atlas'), 'the level comes from the session, not the client');
    // The Level 1 result is validated and scored exactly as before.
    const done = await h.call('POST', `/sessions/${sid}/complete`, { token: levan.token, body: { score: 10, correctCount: 1, bestStreak: 1 } });
    assert.equal(done.status, 201);
    assert.equal(done.body.result.score, 10);
  });

  test('history: items not seen yet come first', async () => {
    const fresh1 = await h.login({ id: 710000003, first_name: 'Nino' });
    const ctx = { context: { countries: ['Russia'] }, limit: 3 };
    const first = (await discover(fresh1, ctx)).body.items.map((i) => i.id);
    const second = (await discover(fresh1, ctx)).body.items.map((i) => i.id);
    assert.equal(first.length, 3);
    assert.ok(second.length >= 2);
    assert.deepEqual(second.filter((id) => first.includes(id)), [], 'the second round shows other items');
    const v = await views(fresh1);
    assert.equal(v.length, first.length + second.length);
    assert.ok(v.every((r) => r.shown_count === 1));
  });

  test('one player’s session and history are not available to another', async () => {
    const start = await h.call('POST', '/sessions', { token: ana.token, body: { game: 'telegram_country_quiz', mode: 'hard', clientPlatform: 'web' } });
    const sid = start.body.session.id;
    const mine = await discover(ana, { sessionId: sid, round: 0, context: { countries: ['Italy'] } });
    assert.ok(mine.body.items.length > 0);
    const other = await discover(levan, { sessionId: sid, round: 0, context: { countries: ['Italy'] } });
    assert.equal(other.status, 404);
    const id = mine.body.items[0].id;
    assert.equal((await h.call('POST', `/discoveries/${id}/open`, { token: levan.token })).status, 404);
    assert.equal((await h.call('POST', `/discoveries/${id}/open`, { token: ana.token })).status, 204);
    assert.equal((await h.call('POST', '/discoveries/not-a-uuid/open', { token: ana.token })).status, 404);
    const { rows } = await h.db.query(`SELECT user_id, open_count, opened_at FROM discovery_views WHERE item_id = $1 AND open_count > 0`, [id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].user_id, ana.userId);
    assert.ok(rows[0].opened_at);
    // Responses never contain history fields of anyone.
    assert.ok(!JSON.stringify(mine.body).includes('shown_count'));
  });

  test('missing translations fall back to English; inactive and unpublished items are never shown', async () => {
    const u = await h.login({ id: 710000004, first_name: 'Giorgi' });
    const d = await discover(u, { context: { countries: ['Japan'] }, language: 'ka' });
    assert.ok(d.body.items.length > 0);
    assert.ok(d.body.items.every((i) => i.language === 'en'));
    const fuji = d.body.items.find((i) => i.code === 'geo.mount_fuji');
    assert.ok(fuji && fuji.presentation === 'map' && fuji.image.license && fuji.referenceUrl.startsWith('https://'));

    await h.db.query(`UPDATE discovery_items SET is_active = false WHERE code = 'geo.mount_fuji'`);
    await h.db.query(
      `INSERT INTO discovery_items (code, category, content_type, country_names, verification_status)
       VALUES ('t.unpublished', 'nature', 'place', '{Japan}', 'in_review')`);
    const u2 = await h.login({ id: 710000005, first_name: 'Eka' });
    const again = await discover(u2, { context: { countries: ['Japan'] }, limit: 7 });
    assert.ok(!again.body.items.some((i) => i.code === 'geo.mount_fuji' || i.code === 't.unpublished'));
    await h.db.query(`UPDATE discovery_items SET is_active = true WHERE code = 'geo.mount_fuji'`);
  });

  test('no related content, bad input, disabled: the game is told nothing, never an error it must handle', async () => {
    const none = await discover(ana, { context: { countries: ['Iceland'] } });
    assert.deepEqual(none.body, { enabled: true, items: [] });
    assert.equal((await discover(ana, {})).status, 422);
    assert.equal((await discover(ana, { context: [] })).status, 422);
    assert.equal((await discover(ana, { context: {}, limit: 99 })).status, 422);
    assert.equal((await discover(ana, { sessionId: 'nope', round: 0 })).status, 404);
    assert.deepEqual(await discoverForRound(h.pool, ana.userId, { context: { countries: ['Russia'] } }, { enabled: false }), { enabled: false, items: [] });

    // Per game: game_modes.config.discovery.enabled = false switches it off.
    const start = await h.call('POST', '/sessions', { token: ana.token, body: { game: 'telegram_country_quiz', mode: 'easy', clientPlatform: 'web' } });
    await h.db.query(`UPDATE game_modes SET config = config || '{"discovery":{"enabled":false}}' WHERE code = 'easy'`);
    try {
      const off = await discover(ana, { sessionId: start.body.session.id, round: 0, context: { countries: ['Russia'] } });
      assert.deepEqual(off.body, { enabled: false, items: [] });
    } finally {
      await h.db.query(`UPDATE game_modes SET config = config - 'discovery' WHERE code = 'easy'`);
    }
  });

  test('a new game only declares its subject; the same engine serves it', async () => {
    // A future chemistry game: catalog rows + one Discovery item, no new code.
    await h.db.query(`
      WITH g AS (INSERT INTO games (code, name, platform) VALUES ('chem_quiz', 'Chemistry quiz', 'telegram') RETURNING id)
      INSERT INTO game_modes (game_id, code, name, rounds_per_session, best_metric, config)
      SELECT id, 'standard', 'Standard', 10, 'score', '{"discovery":{"subject":"chemistry"},"scoring":{}}' FROM g`);
    const raw = loadContentFiles();
    raw.discoveryFiles = [{ file: 'chem.json', data: { subject: 'chemistry', status: 'verified', reviewedBy: 'test', items: [{
      code: 'test.chem.gold', category: 'chemistry', type: 'element', source: 'wikipedia', objects: ['gold'], topics: ['gold'],
      text: { en: { title: 'Test item about gold in chemistry', summary: 'Test only.' } } }] } }];
    const built = buildContent(raw);
    assert.deepEqual(built.errors, []);
    await importContent(h.pool, built.content);

    const u = await h.login({ id: 710000006, first_name: 'Tamar' });
    const start = await h.call('POST', '/sessions', { token: u.token, body: { game: 'chem_quiz', mode: 'standard', clientPlatform: 'web' } });
    assert.equal(start.status, 201);
    const d = await discover(u, { sessionId: start.body.session.id, round: 0, context: { objects: ['gold'], topics: ['gold'] } });
    assert.deepEqual(d.body.items.map((i) => i.code), ['test.chem.gold']);
    assert.equal(d.body.items[0].presentation, 'card');
    // The same context in a geography game shows the geography items instead.
    const geo = await discover(u, { context: { objects: ['gold'], topics: ['gold'] } });
    assert.ok(geo.body.items.length > 0 && !geo.body.items.some((i) => i.code === 'test.chem.gold'));
  });

  test('the database rejects invented locations, unattributed images and unreviewed verified items', async () => {
    const bad = [
      `INSERT INTO discovery_items (code, category, content_type, lat) VALUES ('t.a', 'nature', 'place', 10)`,
      `INSERT INTO discovery_items (code, category, content_type, lat, lon) VALUES ('t.b', 'nature', 'place', 95, 10)`,
      `INSERT INTO discovery_items (code, category, content_type, image_url) VALUES ('t.c', 'nature', 'place', 'https://e.org/a.jpg')`,
      `INSERT INTO discovery_items (code, category, content_type, reference_url) VALUES ('t.d', 'nature', 'place', 'http://e.org')`,
      `INSERT INTO discovery_items (code, category, content_type, verification_status) VALUES ('t.e', 'nature', 'place', 'verified')`,
      `INSERT INTO discovery_items (code, category, content_type, object_codes) VALUES ('t.f', 'nature', 'place', NULL)`,
      `INSERT INTO discovery_items (code, category, content_type) VALUES ('t.g', 'Nature', 'place')`,
    ];
    for (const sql of bad) await assert.rejects(h.db.query(sql), /check constraint/i, sql);
  });

  test('internal API: AI drafts are validated, stored for review and never shown', async () => {
    const auth = { authorization: `Bearer ${INTERNAL_TOKEN}` };
    const post = (body) => fetch(`${h.base}/internal/discovery-drafts`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json() }));
    const draft = { code: 'ai.geo.iceland_test', category: 'nature', type: 'place', source: 'wikipedia', countries: ['Iceland'],
      text: { en: { title: 'Draft about Iceland', summary: 'Unreviewed.' } } };
    const ok = await post({ item: draft, generator: { workflow: 'test' } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.draft.verification_status, 'in_review');
    assert.equal((await post({ item: draft })).status, 409);
    assert.equal((await post({ item: { ...draft, code: 'geo.x' } })).status, 422);
    assert.equal((await post({ item: { ...draft, code: 'ai.y', location: { lat: 64, lon: -19 } } })).status, 422, 'coordinates without a source');
    assert.equal((await post({ item: { ...draft, code: 'ai.z', object: 'atlantis' } })).status, 422);
    const unauth = await fetch(`${h.base}/internal/discovery-drafts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(unauth.status, 401);
    const shown = await discover(ana, { context: { countries: ['Iceland'] } });
    assert.deepEqual(shown.body.items, []);
  });
});

// --- migration ----------------------------------------------------------------

describe('upgrade from v2.3 keeps every existing row', () => {
  let h;
  const TG = 710000099;
  const snapshot = async (db) => {
    const out = {};
    for (const t of ['users', 'user_profiles', 'auth_identities', 'game_sessions', 'game_results', 'user_level_unlocks', 'game_modes', 'game_levels']) {
      out[t] = (await db.query(`SELECT * FROM ${t} ORDER BY 1`)).rows;
    }
    return out;
  };
  let before23;
  before(async () => {
    h = await startHarness({
      importSeedContent: false,
      prepare: async (db) => {
        await applyMigrations(db, (n) => n < '20261128');
        await db.exec(`
          WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id),
               i AS (INSERT INTO auth_identities (user_id, provider, provider_user_id) SELECT id, 'telegram', '${TG}' FROM u RETURNING user_id),
               p AS (INSERT INTO user_profiles (user_id, display_name, level) SELECT user_id, 'Old', 2 FROM i RETURNING user_id),
               s AS (INSERT INTO game_sessions (user_id, game_mode_id, client_platform, status, started_at, ended_at)
                     SELECT p.user_id, gm.id, 'telegram', 'completed', now() - interval '2 days', now() - interval '2 days'
                       FROM p, game_modes gm JOIN games g ON g.id = gm.game_id WHERE g.code = 'telegram_country_quiz' AND gm.code = 'easy'
                     RETURNING id, user_id, game_mode_id)
          INSERT INTO game_results (session_id, user_id, game_mode_id, score, correct_count, total_rounds, best_streak, scoring_version)
          SELECT id, user_id, game_mode_id, 95, 8, 10, 5, 2 FROM s;`);
        before23 = await snapshot(db);
        // Only v2.4.0's own migration: later ones have their own upgrade tests.
        await applyMigrations(db, (n) => n >= '20261128' && n < '20261217');
      },
    });
  });
  after(async () => { await h.stop(); });

  test('the Discovery migration only adds tables', async () => {
    assert.ok(migrationNames().includes('20261128000000_v2_4_discovery'));
    assert.deepEqual(await snapshot(h.db), before23);
    const { rows } = await h.db.query(`SELECT count(*)::int AS n FROM discovery_items`);
    assert.equal(rows[0].n, 0);
  });

  test('an existing player keeps playing; with no Discovery content the API returns nothing', async () => {
    const { token } = await h.login({ id: TG, first_name: 'Old' });
    const d = await h.call('POST', '/discoveries', { token, body: { context: { countries: ['Russia'] } } });
    assert.deepEqual(d.body, { enabled: true, items: [] });
    const start = await h.call('POST', '/sessions', { token, body: { game: 'telegram_country_quiz', mode: 'easy', clientPlatform: 'telegram' } });
    assert.equal(start.status, 201);
  });
});
