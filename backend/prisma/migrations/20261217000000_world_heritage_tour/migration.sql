-- World Heritage tour: the first playable tour next to the five levels.
--
-- Additive. Two NULLABLE columns on question_bank (existing questions keep
-- NULL) and two catalog rows (one level, one mode). No player row, result,
-- unlock, score or existing catalog row is read or changed.
--
-- Why number 11 and not 6: user_profiles.level is the highest N with levels
-- 1..N all unlocked and can never be lowered. An always-open level 6 would
-- raise every Level 5 player to 6 for good. 6 also stays free for the planned
-- geography Level 6. Numbers from 11 are for tours.
--
-- Why countsTowardsLifetimeScore = false: levels 2-5 unlock by lifetime score.
-- Tour results are stored and have their own best, but don't move that score
-- (services/progression.js). Modes without the key count, as before.
--
-- Safe to apply before or after the code is deployed. Until
-- `npm run content:import` has run, the tour has no questions and can't start.
-- Docs: docs/DATABASE_SCHEMA.md ("20261217000000").

-- AlterTable
ALTER TABLE "question_bank" ADD COLUMN     "fun_fact" TEXT,
ADD COLUMN     "reference_url" TEXT;

-- CHECK constraints (hand-written), as on discovery_items.
ALTER TABLE "question_bank"
    ADD CONSTRAINT "question_bank_fun_fact_not_blank" CHECK ("fun_fact" IS NULL OR btrim("fun_fact") <> ''),
    ADD CONSTRAINT "question_bank_reference_url_https" CHECK ("reference_url" IS NULL OR "reference_url" ~ '^https://\S+$');

-- Catalog. ON CONFLICT DO NOTHING: never overwrites an administrator's change.
INSERT INTO "game_levels"
    ("number", "code", "name", "short_description", "description", "icon", "score_multiplier",
     "categories", "unlock_rule", "completion_rule", "session_config", "sort_order")
VALUES
    (11, 'world_heritage', 'მსოფლიო მემკვიდრეობა (UNESCO)',
     'World Heritage: remarkable cultural and natural sites around the world.',
     'Explore remarkable cultural and natural heritage sites around the world: ancient cities, great buildings, sacred places and wild landscapes on the UNESCO World Heritage List, including the sites of Georgia.',
     '🏛️', 1,
     $j$[{"code":"georgian_heritage","name":"Georgia"},
         {"code":"ancient_sites","name":"Ancient sites"},
         {"code":"architecture_engineering","name":"Architecture & engineering"},
         {"code":"historic_cities","name":"Historic cities & monuments"},
         {"code":"sacred_places","name":"Sacred places"},
         {"code":"natural_heritage","name":"Natural heritage"},
         {"code":"mixed_heritage","name":"Mixed heritage"}]$j$,
     '{"type":"always"}',
     '{"minCompletedSessions":1,"minScore":0,"minAccuracy":0}',
     '{"defaultRounds":10,"allowedRounds":[10]}', 11)
ON CONFLICT ("code") DO NOTHING;

-- Same engine, scoring rules and repeat window as levels 2-5.
INSERT INTO "game_modes"
    ("game_id", "code", "name", "description", "difficulty", "rounds_per_session", "best_metric", "config", "sort_order", "level_id")
SELECT g."id", l."code", l."name", l."short_description", NULL, 10, 'score',
       $json${
         "engine": "question_engine",
         "countsTowardsLifetimeScore": false,
         "difficulty": {"min": 1, "max": 3},
         "recentQuestionWindow": 30,
         "scoring": {"basePointsDefault": 100, "pointScale": 0.1, "streakBonusPerStep": 1, "streakBonusCap": 5,
                     "partial": "hits_minus_false_picks", "streakNeedsFullyCorrect": true,
                     "timeBonus": null}
       }$json$::jsonb,
       l."number", l."id"
  FROM "games" g
 CROSS JOIN "game_levels" l
 WHERE g."code" = 'explorer_levels' AND l."code" = 'world_heritage'
ON CONFLICT ("game_id", "code") DO NOTHING;
