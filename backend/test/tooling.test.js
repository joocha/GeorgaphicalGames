// Guards for the production database tooling: the Prisma CLI used on the
// server (db-tools/) must stay the version the migrations are made with, the
// Prisma config must load without the `prisma` package next to it, the npm
// db:* scripts must use the wrapper, and the health check must know every
// migration. Docs: docs/DEVELOPMENT_GUIDE.md ("Database tools on the server").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { migrationNames } from './helpers.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));

test('the server CLI (db-tools) is pinned to the same Prisma as development, as a regular dependency', () => {
  const tools = json('db-tools/package.json');
  const app = json('package.json');
  assert.match(tools.dependencies.prisma, /^\d+\.\d+\.\d+$/, 'exact version, no range');
  assert.equal(tools.dependencies.prisma, app.devDependencies.prisma);
  assert.equal(app.dependencies.prisma, undefined, 'the API itself never installs the CLI');
  const lock = json('db-tools/package-lock.json');
  const entry = lock.packages['node_modules/prisma'];
  assert.equal(entry.version, tools.dependencies.prisma);
  assert.notEqual(entry.dev, true, '`npm ci --omit=dev` must still install it');
  assert.equal(entry.integrity, json('package-lock.json').packages['node_modules/prisma'].integrity);
});

test('prisma.config.js loads without the prisma package and points at the schema and migrations', async () => {
  assert.doesNotMatch(read('prisma.config.js'), /from\s+['"](prisma|@prisma)/);
  const { default: config } = await import('../prisma.config.js');
  assert.equal(config.schema, 'prisma/schema.prisma');
  assert.equal(config.migrations.path, 'prisma/migrations');
  assert.ok('url' in config.datasource);
});

test('npm db:* scripts run the CLI through the wrapper', () => {
  const { scripts } = json('package.json');
  for (const name of ['db:validate', 'db:format', 'db:status', 'db:migrate:deploy']) {
    assert.match(scripts[name], /^node scripts\/prisma\.js /, name);
  }
  assert.match(scripts['db:tools:install'], /npm ci --prefix db-tools/);
  assert.doesNotMatch(read('scripts/repair.sh'), /npx|git clone/, 'repair.sh uses the live checkout and the wrapper');
});

test('the health check expects exactly the migrations in the repository', () => {
  const sql = read('prisma/checks/health_check.sql');
  const listed = [...sql.matchAll(/'(\d{14}_[a-z0-9_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)].sort(), migrationNames());
});

// The Mini App appends each layer file's content hash (?v=) to its URL, so a
// rebuilt layer is never read from a stale browser cache against feature ids
// the backend has re-imported. Fails when layers/ changed but index.html was
// not rebuilt (cd tools && npm run build-app). Same algorithm as build-app.js.
test('index.html carries the current content hash of every map layer file', async () => {
  const { createHash } = await import('node:crypto');
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../../layers/', import.meta.url);
  const want = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    want[f] = createHash('sha256').update(readFileSync(new URL(f, dir))).digest('hex').slice(0, 10);
  }
  const html = read('../index.html');
  const m = html.match(/const LAYER_BASE=("[^"]*"),LAYER_HASH=(\{[^}]*\});/);
  assert.ok(m, 'index.html declares LAYER_BASE and LAYER_HASH');
  assert.deepEqual(JSON.parse(m[2]), want);
  // Every layer the content references exists as a file the client can load.
  for (const layer of Object.keys(json('content/layers-index.json')).filter((k) => !k.startsWith('_'))) assert.ok(want[`${layer}.json`], layer);
});

// Background layers built by tools/build-geo-layers.js (Natural Earth). They
// carry no feature ids (nothing in the game refers to them), stay inside the
// 1000×500 map, and every raster tile they name exists with the hash the page
// uses for its URL, so a rebuilt tile is never served from a stale cache.
test('background layer files are well-formed and their terrain tiles match their hashes', async () => {
  const { createHash } = await import('node:crypto');
  const dir = new URL('../../layers/', import.meta.url);
  const inMap = ([x, y]) => x >= 0 && x <= 1000 && y >= 0 && y <= 500;
  const files = ['terrain', 'roads', 'regions', 'cities'];
  // Detail files named in `more` (loaded when the player zooms in) follow the same rules.
  for (const id of [...files]) for (const m of JSON.parse(readFileSync(new URL(`${id}.json`, dir), 'utf8')).more || []) {
    assert.ok(Number.isFinite(m.from) && /^[a-z0-9_-]+\.json$/.test(m.path), `${id} more`);
    files.push(m.path.replace(/\.json$/, ''));
  }
  for (const id of files) {
    const data = JSON.parse(readFileSync(new URL(`${id}.json`, dir), 'utf8'));
    assert.ok(!Array.isArray(data), `${id}: object format, not rivers/lakes features`);
    for (const l of data.lines || []) assert.ok(Number.isFinite(l.t) && /^M/.test(l.d), `${id} line`);
    for (const p of data.points || []) assert.ok(inMap(p) && Number.isFinite(p[2]) && [0, 1, 2].includes(p[3]) && typeof p[4] === 'string' && p[4], `${id} point ${p}`);
    for (const p of data.labels || []) assert.ok(inMap(p) && Number.isFinite(p[2]) && typeof p[3] === 'string' && p[3], `${id} label ${p}`);
    assert.ok((data.lines || []).length + (data.points || []).length + (data.labels || []).length > 0, `${id} has content`);
  }
  const { raster } = JSON.parse(readFileSync(new URL('terrain.json', dir), 'utf8'));
  for (const level of raster.levels) {
    assert.equal(Object.keys(level.tiles).length, level.cols * level.rows);
    for (const [k, h] of Object.entries(level.tiles)) {
      const buf = readFileSync(new URL(`${level.path}${k}.png`, dir));
      assert.equal(createHash('sha256').update(buf).digest('hex').slice(0, 10), h, `${level.path}${k}.png`);
    }
  }
  // Rivers and lakes keep their v2.0 format: the backend refers to their feature ids.
  for (const id of ['rivers', 'lakes']) assert.ok(Array.isArray(JSON.parse(readFileSync(new URL(`${id}.json`, dir), 'utf8'))));
});

// Deploy permissions (2026-12-01): a root-owned node_modules/.cache/jiti (written by
// the Prisma CLI run as root) made `rm -rf node_modules` fail and left the API stopped.
test('the Prisma wrapper never writes a jiti cache into the API\'s node_modules', () => {
  assert.match(read('scripts/prisma.js'), /JITI_FS_CACHE: 'false'/);
});

test('repair.sh refuses to run as root on a checkout root does not own', () => {
  const sh = read('scripts/repair.sh');
  assert.match(sh, /id -u\)" -eq 0 \] && \[ "\$OWNER" != "root" \]/);
  assert.match(sh, /sudo -u \$OWNER bash/);
});

test('deploy.yml installs and checks before stopping the API, swaps node_modules, and rolls back', () => {
  const yml = read('../.github/workflows/deploy.yml');
  const at = (s) => { const i = yml.indexOf(s); assert.ok(i >= 0, `deploy.yml contains ${s}`); return i; };
  const ci = at('npm ci --omit=dev --no-audit --no-fund');
  const check = at("await import('./src/app.js')");
  const stop = at('sudo systemctl stop "$SERVICE_NAME"');
  assert.ok(ci < stop && check < stop, 'install and checks happen while the old API still runs');
  assert.ok(at('git reset --hard "$NEW_REV"') > stop && at('mv "$STAGE/node_modules" "$BACKEND_PATH/node_modules"') > stop);
  at('rollback()'); at('git reset --hard "$OLD_REV"');
  // Commands only: comments and echoed instructions for admins don't count.
  const cmds = yml.split('\n').filter((l) => !/^\s*(#|echo\s)/.test(l)).join('\n');
  assert.doesNotMatch(cmds, /rm -rf node_modules\b/, 'node_modules is renamed, never deleted in place before the switch');
  assert.doesNotMatch(cmds, /chmod\s+(-R\s+)?777/, 'no world-writable files');
  assert.doesNotMatch(cmds, /git clean/, 'never git clean (it would delete backend/.env)');
  assert.doesNotMatch(cmds, /sudo (npm|node|git|rm|mv|chown)\b/, 'only systemctl/journalctl run with sudo');
});
