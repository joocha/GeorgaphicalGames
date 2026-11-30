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
