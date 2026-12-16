// The World Heritage tour: registered next to the five levels, played by the
// same question engine, and outside the geography progression.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startHarness, applyMigrations, correctAnswerFor, migrationNames, INTERNAL_TOKEN } from './helpers.js';
import { buildContent, loadContentFiles } from '../src/content/build.js';
import { importContent } from '../src/content/import.js';

const TOUR = 'world_heritage';
const MIGRATION = '20261217000000_world_heritage_tour';
const migrationSql = readFileSync(new URL(`../prisma/migrations/${MIGRATION}/migration.sql`, import.meta.url), 'utf8');

const start = (h, token, level = TOUR) => h.call('POST', '/sessions', { token, body: { level, clientPlatform: 'telegram' } });

// Any valid answer that is not the correct one.
function wrongAnswer(q, correct) {
  if (q.answerMode === 'options') return { optionIds: [q.options.find((o) => !correct.optionIds.includes(o.id)).id] };
  if (q.answerMode === 'pairs') {
    const ids = correct.pairs.map((p) => p.right);
    return { pairs: correct.pairs.map((p, i) => ({ left: p.left, right: ids[(i + 1) % ids.length] })) };
  }
  return { countries: [correct.countries.includes('Iceland') ? 'Peru' : 'Iceland'] };
}

async function play(h, token, { level = TOUR, wrongRounds = [] } = {}) {
  const s = await start(h, token, level);
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const sid = s.body.session.id;
  const answers = [];
  for (const q of s.body.questions) {
    const correct = await correctAnswerFor(h.db, sid, q.round);
    const answer = wrongRounds.includes(q.round) ? wrongAnswer(q, correct) : correct;
    const res = await h.call('POST', `/sessions/${sid}/answers`, { token, body: { round: q.round, answer } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    answers.push({ question: q, ...res.body });
  }
  const done = await h.call('POST', `/sessions/${sid}/complete`, { token, body: {} });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  return { start: s.body, answers, done: done.body, sid };
}

describe('World Heritage content', () => {
  const { content, errors } = buildContent(loadContentFiles());
  const questions = content.questions.filter((q) => q.levelCode === TOUR);

  test('at least 60 published questions, each with an explanation, a fun fact and a UNESCO page', () => {
    assert.deepEqual(errors, []);
    assert.ok(questions.filter((q) => q.verificationStatus === 'verified' && q.isActive).length >= 60);
    for (const q of questions) {
      assert.match(q.code, /^wh\./);
      assert.ok(q.explanation && q.funFact, q.code);
      assert.notEqual(q.funFact, q.explanation, q.code);
      assert.equal(q.sourceCode, 'unesco_whc', q.code);
      assert.match(q.referenceUrl, /^https:\/\/whc\.unesco\.org\/en\/list\/\d*$/, q.code);
    }
    assert.equal(new Set(questions.map((q) => q.questionText)).size, questions.length, 'no question text repeats');
  });

  test('cultural, natural, mixed and Georgian sites are all covered; every answer mode is an existing one', () => {
    const by = (key) => questions.reduce((m, q) => m.set(q[key], (m.get(q[key]) || 0) + 1), new Map());
    for (const c of ['georgian_heritage', 'ancient_sites', 'architecture_engineering', 'historic_cities', 'sacred_places', 'natural_heritage', 'mixed_heritage']) {
      assert.ok(by('category').get(c) >= 5, c);
    }
    assert.deepEqual([...by('answerMode').keys()].sort(), ['map_single', 'options', 'pairs']);
  });

  test('every reference points at the World Heritage id of the question\'s site', () => {
    const objects = new Map(content.objects.map((o) => [o.code, o]));
    const sites = content.objects.filter((o) => o.objectType === 'heritage_site');
    assert.equal(new Set(sites.map((o) => o.properties.whc_id)).size, sites.length, 'ids are unique');
    for (const o of sites) {
      assert.ok(['cultural', 'natural', 'mixed'].includes(o.properties.heritage_category), o.code);
      assert.ok(o.properties.inscribed >= 1978, `${o.code}: the first sites were inscribed in 1978`);
    }
    for (const q of questions) {
      const o = objects.get(q.mapObjectCode);
      if (o?.objectType === 'heritage_site') assert.equal(q.referenceUrl, `https://whc.unesco.org/en/list/${o.properties.whc_id}`, q.code);
    }
  });

  test('the validator refuses an empty fun fact and a reference that is not https', () => {
    const build = (extra) => {
      const raw = structuredClone(loadContentFiles());
      raw.questionFiles = [{ file: 't.json', data: { level: TOUR, status: 'draft', questions: [{
        code: 'wh.t', category: 'ancient_sites', type: 'TRUE_FALSE', difficulty: 1, text: 'x', explanation: 'x', source: 'unesco_whc', correct: ['True'], ...extra }] } }];
      return buildContent(raw).errors.join('\n');
    };
    assert.equal(build({ funFact: 'y', reference: 'https://whc.unesco.org/en/list/' }), '');
    assert.match(build({ funFact: ' ' }), /funFact/);
    assert.match(build({ reference: 'http://whc.unesco.org/' }), /https/);
  });

  test('questions without the new fields keep their content hash', () => {
    for (const q of content.questions.filter((x) => x.levelCode !== TOUR)) {
      assert.ok(!('funFact' in q) && !('referenceUrl' in q), q.code);
    }
    // Hash of this question before the fields existed.
    assert.equal(content.questions.find((q) => q.code === 'hydro.danube.countries').contentHash, '77ff7a0fd53f57bf3ebf367535068cd138acc42ced3462f005d8689830d68a5e');
  });
});

describe('World Heritage tour', () => {
  let h;
  before(async () => { h = await startHarness(); });
  after(async () => { await h.stop(); });

  test('a new player sees it, open, after the five levels', async () => {
    const { token } = await h.login({ id: 710000001, first_name: 'Ana' });
    const { levels, player, newlyUnlocked } = (await h.call('GET', '/levels', { token })).body;
    assert.deepEqual(levels.map((l) => l.code), ['atlas', 'hydro', 'earth', 'resources', 'master', TOUR]);
    assert.deepEqual(levels.map((l) => l.countsTowardsScore), [true, true, true, true, true, false]);
    const tour = levels.at(-1);
    assert.equal(tour.number, 11);
    assert.equal(tour.name, 'მსოფლიო მემკვიდრეობა (UNESCO)');
    assert.equal(tour.unlocked, true);
    assert.equal(tour.multiplier, 1);
    assert.equal(tour.engine, 'question_engine');
    assert.equal(tour.rounds, 10);
    assert.ok(tour.categories.length >= 6 && tour.categories.every((c) => c.questions > 0), 'no category is empty');
    assert.deepEqual(newlyUnlocked, [], 'an open tour is not announced as an unlock');
    assert.equal(player.level, 1);
  });

  test('a full game: questions hide the answer, every answer explains itself, the result is stored', async () => {
    const { token, userId } = await h.login({ id: 710000002, first_name: 'Nino' });
    const { start: s, answers, done, sid } = await play(h, token, { wrongRounds: [3] });
    assert.equal(s.questions.length, 10);
    assert.equal(new Set(s.questions.map((q) => q.text)).size, 10);
    for (const key of ['explanation', 'funFact', 'referenceUrl', 'correct']) {
      assert.ok(s.questions.every((q) => !(key in q)), `${key} is not sent before the answer`);
    }
    for (const a of answers) {
      assert.ok(a.explanation && a.funFact && a.correct);
      assert.match(a.referenceUrl, /^https:\/\/whc\.unesco\.org\//);
      assert.equal(a.source.name, 'UNESCO World Heritage Centre');
      assert.equal(a.isCorrect, a.round !== 3);
    }
    assert.equal(answers[3].points, 0);
    // 10 + min(5, streak − 1), ×1: 10+11+12, a miss, then 10..15.
    assert.deepEqual(answers.map((a) => a.points), [10, 11, 12, 0, 10, 11, 12, 13, 14, 15]);
    assert.equal(done.result.score, 108);
    assert.equal(done.result.correctCount, 9);
    assert.equal(done.best.isNew, true);
    const { rows } = await h.db.query(`SELECT user_id, score, total_rounds FROM game_results WHERE session_id = $1`, [sid]);
    assert.deepEqual(rows, [{ user_id: userId, score: 108, total_rounds: 10 }]);
    const tour = (await h.call('GET', '/levels', { token })).body.levels.at(-1);
    assert.equal(tour.best, 108);
    assert.equal(tour.completed, true);
    assert.equal(tour.progress.mastery.mastered, 9);
  });

  test('every question can be answered, rightly and wrongly', async () => {
    const { token } = await h.login({ id: 710000003, first_name: 'Dato' });
    const { rows: [{ n: total }] } = await h.db.query(
      `SELECT count(*)::int AS n FROM question_bank q JOIN game_levels l ON l.id = q.level_id WHERE l.code = $1`, [TOUR]);
    await h.db.query(`UPDATE game_levels SET session_config = $1 WHERE code = $2`, [{ defaultRounds: 10, allowedRounds: [10, total] }, TOUR]);
    try {
      for (const right of [true, false]) {
        const s = await h.call('POST', '/sessions', { token, body: { level: TOUR, rounds: total } });
        assert.equal(s.body.questions.length, total);
        const modes = new Set();
        for (const q of s.body.questions) {
          modes.add(q.answerMode);
          const correct = await correctAnswerFor(h.db, s.body.session.id, q.round);
          const res = await h.call('POST', `/sessions/${s.body.session.id}/answers`, { token, body: { round: q.round, answer: right ? correct : wrongAnswer(q, correct) } });
          assert.equal(res.status, 201, `${q.text}: ${JSON.stringify(res.body)}`);
          assert.equal(res.body.isCorrect, right, q.text);
          if (!right) assert.equal(res.body.points, 0, q.text);
        }
        assert.deepEqual([...modes].sort(), ['map_single', 'options', 'pairs']);
      }
    } finally {
      await h.db.query(`UPDATE game_levels SET session_config = '{"defaultRounds":10,"allowedRounds":[10]}' WHERE code = $1`, [TOUR]);
    }
  });

  test('three games in a row never repeat a question', async () => {
    const { token } = await h.login({ id: 710000004, first_name: 'Luka' });
    const seen = [];
    for (let i = 0; i < 3; i++) seen.push(...(await play(h, token)).start.questions.map((q) => q.text));
    assert.equal(new Set(seen).size, 30);
  });

  test('existing Discoveries are offered for a site that already has one', async () => {
    const { token } = await h.login({ id: 710000005, first_name: 'Salome' });
    const { rows: [{ id }] } = await h.db.query(`SELECT id FROM question_bank WHERE code = 'wh.grand_canyon.history'`);
    const s = await start(h, token);
    const sid = s.body.session.id;
    // Serve the Grand Canyon question in round 0, whatever was drawn.
    await h.db.query(`DELETE FROM game_answers WHERE session_id = $1 AND (round_index = 0 OR question_id = $2)`, [sid, id]);
    await h.db.query(
      `INSERT INTO game_answers (session_id, round_index, question_id, question_version, correct_answers, score_multiplier)
       SELECT $1, 0, id, version, correct_answers, 1 FROM question_bank WHERE id = $2`, [sid, id]);
    await h.call('POST', `/sessions/${sid}/answers`, { token, body: { round: 0, answer: await correctAnswerFor(h.db, sid, 0) } });
    const d = await h.call('POST', '/discoveries', { token, body: { sessionId: sid, round: 0 } });
    assert.ok(d.body.items.some((i) => i.code === 'geo.grand_canyon'), JSON.stringify(d.body));
  });

  test('tour points never unlock geography levels or change the lifetime score', async () => {
    const p = await h.login({ id: 710000006, first_name: 'Gio' });
    const { rows: [{ n: before }] } = await h.db.query(`SELECT count(*)::int AS n FROM user_level_unlocks WHERE user_id = $1`, [p.userId]);
    // 8 perfect games are 1,080 points: more than Level 2 needs.
    for (let i = 0; i < 8; i++) {
      const { done } = await play(h, p.token);
      assert.equal(done.result.score, 135);
      assert.deepEqual(done.unlocked, []);
      assert.deepEqual(done.player, { totalScore: 0, gamesPlayed: i + 1, level: 1 });
    }
    assert.equal((await start(h, p.token, 'hydro')).status, 403);
    const { levels, player } = (await h.call('GET', '/levels', { token: p.token })).body;
    assert.deepEqual(levels.map((l) => l.unlocked), [true, false, false, false, false, true]);
    assert.deepEqual(levels[1].unlockProgress, { score: 0, required: 1000 });
    assert.equal(player.level, 1);
    const stats = (await h.call('GET', '/me/stats', { token: p.token })).body;
    assert.deepEqual(stats.totals.unlockedLevels, [1]);
    assert.deepEqual(stats.totals.completedLevels, []);
    assert.equal(stats.totals.totalScore, 0);
    assert.equal(stats.levels.at(-1).best, 135);
    const { rows: [{ n: after }] } = await h.db.query(`SELECT count(*)::int AS n FROM user_level_unlocks WHERE user_id = $1`, [p.userId]);
    assert.ok(after <= before + 2, 'only Level 1 and the tour itself');
  });

  test('geography results still count: Level 1 raises the score exactly as before', async () => {
    const { token } = await h.login({ id: 710000007, first_name: 'Eka' });
    await play(h, token);
    const s = await h.call('POST', '/sessions', { token, body: { game: 'telegram_country_quiz', mode: 'hard', clientPlatform: 'telegram' } });
    const done = await h.call('POST', `/sessions/${s.body.session.id}/complete`, { token, body: { score: 270, correctCount: 10, bestStreak: 10 } });
    assert.deepEqual(done.body.player, { totalScore: 270, gamesPlayed: 2, level: 1 });
  });

  test('importing twice and running the migration\'s inserts again changes nothing', async () => {
    const count = async () => (await h.db.query(
      `SELECT (SELECT count(*) FROM question_bank)::int AS questions, (SELECT count(*) FROM geo_objects)::int AS objects,
              (SELECT count(*) FROM game_levels)::int AS levels, (SELECT count(*) FROM game_modes)::int AS modes`)).rows[0];
    const before = await count();
    const { content } = buildContent(loadContentFiles());
    const again = await importContent(h.pool, content);
    assert.equal(again.questions.inserted, 0);
    assert.equal(again.questions.updated, 0);
    await h.db.exec(migrationSql.slice(migrationSql.indexOf('INSERT INTO "game_levels"')));
    assert.deepEqual(await count(), before);
  });

  test('an AI draft keeps its fun fact and reference, and is never served', async () => {
    const res = await h.call('POST', '/internal/question-drafts', { token: INTERNAL_TOKEN, body: { level: TOUR, question: {
      code: 'ai.wh.test', category: 'ancient_sites', type: 'TRUE_FALSE', difficulty: 1, text: 'Draft?', correct: ['True'], explanation: 'x',
      funFact: 'A draft fact.', source: 'unesco_whc', reference: 'https://whc.unesco.org/en/list/326' } } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { rows: [q] } = await h.db.query(`SELECT verification_status, fun_fact, reference_url FROM question_bank WHERE code = 'ai.wh.test'`);
    assert.deepEqual(q, { verification_status: 'in_review', fun_fact: 'A draft fact.', reference_url: 'https://whc.unesco.org/en/list/326' });
  });

  test('the health check accepts the tour and still guards the five levels', async () => {
    const sql = readFileSync(new URL('../prisma/checks/health_check.sql', import.meta.url), 'utf8');
    const report = async () => {
      const results = await h.db.exec(sql);
      const rows = results.flatMap((r) => r.rows).filter((r) => r.check);
      return Object.fromEntries(rows.map((r) => [r.check, r.status]));
    };
    const ok = await report();
    assert.equal(ok.levels, 'OK');
    assert.equal(ok['tour world_heritage'], 'OK');
    assert.equal(ok['questions world_heritage'], 'OK');
    const broken = async (sqlText, undo) => {
      await h.db.exec(sqlText);
      try { return await report(); } finally { await h.db.exec(undo); }
    };
    const counts = await broken(
      `UPDATE game_modes SET config = config || '{"countsTowardsLifetimeScore":true}' WHERE code = '${TOUR}'`,
      `UPDATE game_modes SET config = config || '{"countsTowardsLifetimeScore":false}' WHERE code = '${TOUR}'`);
    assert.equal(counts['tour world_heritage'], 'FAIL');
    const four = await broken(`UPDATE game_levels SET is_active = false WHERE code = 'master'`, `UPDATE game_levels SET is_active = true WHERE code = 'master'`);
    assert.equal(four.levels, 'FAIL');
  });
});

// Existing players: a Level 5 player and a running game, before the migration.
describe('upgrade to the World Heritage tour', () => {
  let h;
  const TG = { id: 710000099, first_name: 'Master' };
  let before10;
  const snapshot = async (db) => {
    const out = {};
    for (const t of ['users', 'user_profiles', 'user_level_unlocks', 'game_sessions', 'game_results', 'game_levels', 'game_modes']) {
      out[t] = (await db.query(`SELECT * FROM ${t} WHERE ${t === 'game_levels' || t === 'game_modes' ? `code <> '${TOUR}'` : 'true'} ORDER BY 1, 2`)).rows;
    }
    return out;
  };

  before(async () => {
    h = await startHarness({
      importSeedContent: false,
      prepare: async (db) => {
        await applyMigrations(db, (n) => n < MIGRATION);
        await db.exec(`
          WITH u AS (INSERT INTO users DEFAULT VALUES RETURNING id),
               i AS (INSERT INTO auth_identities (user_id, provider, provider_user_id) SELECT id, 'telegram', '${TG.id}' FROM u RETURNING user_id),
               p AS (INSERT INTO user_profiles (user_id, display_name, level) SELECT user_id, 'Master', 5 FROM i RETURNING user_id),
               k AS (INSERT INTO user_level_unlocks (user_id, level_id, source) SELECT p.user_id, l.id, 'rule' FROM p, game_levels l RETURNING user_id),
               s AS (INSERT INTO game_sessions (user_id, game_mode_id, client_platform, status, started_at, ended_at)
                     SELECT p.user_id, gm.id, 'telegram', 'completed', now() - interval '1 day', now() - interval '1 day'
                       FROM p, game_modes gm WHERE gm.code = 'hard' RETURNING id, user_id, game_mode_id)
          INSERT INTO game_results (session_id, user_id, game_mode_id, score, correct_count, total_rounds, best_streak, scoring_version)
          SELECT id, user_id, game_mode_id, 10500, 10, 10, 10, 2 FROM s;`);
        before10 = await snapshot(db);
      },
    });
  });
  after(async () => { await h.stop(); });

  test('the new code runs before the migration: levels and scores are as before', async () => {
    const { token } = await h.login(TG);
    const { levels, player } = (await h.call('GET', '/levels', { token })).body;
    assert.equal(levels.length, 5);
    assert.deepEqual(player, { totalScore: 10500, gamesPlayed: 1, level: 5 });
    // An engine level works too, although question_bank has no new columns yet.
    await h.db.query(
      `INSERT INTO question_bank (code, level_id, category, question_type, answer_mode, question_text, options, correct_answers, explanation, verification_status, reviewed_by, reviewed_at)
       SELECT 't.q', id, 'rivers', 'TRUE_FALSE', 'options', 'q', '[{"id":"o1","label":"True"},{"id":"o2","label":"False"}]', '["o1"]', 'e', 'verified', 't', now()
         FROM game_levels WHERE code = 'hydro'`);
    const s = await start(h, token, 'hydro');
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const a = await h.call('POST', `/sessions/${s.body.session.id}/answers`, { token, body: { round: 0, answer: { optionIds: ['o1'] } } });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.ok(!('funFact' in a.body) && !('referenceUrl' in a.body));
    await h.call('POST', `/sessions/${s.body.session.id}/complete`, { token, body: {} });
  });

  test('the migration touches no player row and no existing level or mode', async () => {
    const before = await snapshot(h.db);
    assert.deepEqual(before.game_levels, before10.game_levels);
    await applyMigrations(h.db, (n) => n === MIGRATION);
    assert.ok(migrationNames().includes(MIGRATION));
    assert.deepEqual(await snapshot(h.db), before);
  });

  test('a Level 5 player stays Level 5 with the same score, before and after playing the tour', async () => {
    const { token } = await h.login(TG);
    const first = (await h.call('GET', '/levels', { token })).body;
    assert.equal(first.levels.length, 6);
    assert.equal(first.player.level, 5);
    const score = first.player.totalScore;
    // Registered but without questions: it can't start, and says why.
    const empty = await start(h, token);
    assert.equal(empty.status, 409);
    assert.equal(empty.body.code, 'no_questions');

    const { content } = buildContent(loadContentFiles());
    await importContent(h.pool, content);
    const { done } = await play(h, token);
    assert.equal(done.player.level, 5);
    assert.equal(done.player.totalScore, score);
    const { rows: [p] } = await h.db.query(`SELECT level FROM user_profiles p JOIN auth_identities i USING (user_id) WHERE i.provider_user_id = '${TG.id}'`);
    assert.equal(p.level, 5);
  });
});
