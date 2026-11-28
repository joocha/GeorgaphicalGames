// Discovery review workflow (the approval step for AI drafts).
//
//   npm run discoveries -- list [--status in_review|draft|verified|rejected] [--subject geography]
//   npm run discoveries -- show <code>
//   npm run discoveries -- approve <code> --by <reviewer> [--note "..."]
//   npm run discoveries -- reject  <code> --by <reviewer> --note "why"
//
// Only 'verified' and active items are ever shown to players. Before
// approving, check every sentence against a source, the coordinates, the
// reference link and the image licence (docs/DISCOVERY_SYSTEM.md).
import './env.js';
import { createPool } from '../src/db.js';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const positional = rest.find((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));

const pool = createPool(process.env.DATABASE_URL);
if (!pool) { console.error('DATABASE_URL is not set'); process.exit(1); }

try {
  if (cmd === 'list') {
    const { rows } = await pool.query(
      `SELECT i.code, i.subject, i.content_type, i.verification_status, i.origin, i.lat IS NOT NULL AS on_map,
              (SELECT title FROM discovery_item_translations t WHERE t.item_id = i.id AND t.language = 'en') AS title
         FROM discovery_items i
        WHERE ($1::text IS NULL OR i.verification_status = $1) AND ($2::text IS NULL OR i.subject = $2)
        ORDER BY i.subject, i.code`,
      [flag('status') ?? null, flag('subject') ?? null],
    );
    for (const r of rows) console.log(`${r.verification_status.padEnd(9)} ${r.origin.padEnd(12)} ${r.on_map ? 'map ' : 'card'} ${r.subject.padEnd(10)} ${r.code}  ${r.title ?? ''}`);
    console.log(`${rows.length} item(s)`);
  } else if (cmd === 'show') {
    const { rows } = await pool.query(
      `SELECT i.*, (SELECT json_agg(t ORDER BY t.language) FROM discovery_item_translations t WHERE t.item_id = i.id) AS translations
         FROM discovery_items i WHERE i.code = $1`,
      [positional],
    );
    if (!rows.length) throw new Error(`no Discovery item ${positional}`);
    console.log(JSON.stringify(rows[0], null, 2));
  } else if (cmd === 'approve' || cmd === 'reject') {
    const by = flag('by');
    const note = flag('note');
    if (!positional || !by) throw new Error(`usage: ${cmd} <code> --by <reviewer>${cmd === 'reject' ? ' --note "why"' : ''}`);
    if (cmd === 'reject' && !note) throw new Error('a rejection needs --note');
    const { rowCount } = await pool.query(
      `UPDATE discovery_items
          SET verification_status = $2, reviewed_by = $3, reviewed_at = now(),
              review_note = concat_ws(' | ', review_note, $4::text), updated_at = now()
        WHERE code = $1`,
      [positional, cmd === 'approve' ? 'verified' : 'rejected', by, note ?? null],
    );
    if (!rowCount) throw new Error(`no Discovery item ${positional}`);
    console.log(`${positional}: ${cmd === 'approve' ? 'verified' : 'rejected'} by ${by}`);
  } else {
    console.error('usage: list | show <code> | approve <code> --by <name> | reject <code> --by <name> --note "..."');
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
