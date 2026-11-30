// Runs the Prisma CLI for the npm db:* scripts and scripts/repair.sh.
//
//   node scripts/prisma.js migrate status        (what `npm run db:status` runs)
//
// Where the CLI comes from:
//   1. backend/node_modules/prisma    development (devDependency, `npm install`)
//   2. backend/db-tools/node_modules  servers: the API is installed with
//      `npm ci --omit=dev`, so it has no CLI. `npm run db:tools:install`
//      installs only the pinned CLI there, without touching the API's
//      node_modules and without a second checkout.
// Both must be the version pinned in db-tools/package.json, so production
// migrations always run with the CLI the migrations were generated with.
// Docs: docs/DEVELOPMENT_GUIDE.md ("Database tools on the server").
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const PINNED = readJson(join(BACKEND, 'db-tools', 'package.json')).dependencies.prisma;

const candidates = [join(BACKEND, 'node_modules', 'prisma'), join(BACKEND, 'db-tools', 'node_modules', 'prisma')];
const found = candidates.filter((dir) => existsSync(join(dir, 'package.json')));
const cli = found.find((dir) => readJson(join(dir, 'package.json')).version === PINNED);

if (!cli) {
  const seen = found.map((dir) => `${dir} (${readJson(join(dir, 'package.json')).version})`);
  console.error(`Prisma CLI ${PINNED} is not installed${seen.length ? `; found only ${seen.join(', ')}` : ''}.`);
  console.error('On a server, install the database tools (only the CLI, not the API\'s dev dependencies):');
  console.error(`  cd ${BACKEND} && npm run db:tools:install`);
  console.error('In development: npm install');
  process.exit(127);
}

const bin = join(cli, readJson(join(cli, 'package.json')).bin.prisma);
// JITI_FS_CACHE=false: Prisma loads prisma.config.js through jiti, which by
// default caches into the nearest node_modules/.cache/jiti, i.e. the API's own
// backend/node_modules. Run as another user (e.g. root), that left files the
// deploy user can't delete, and deploys failed with "Permission denied" on
// node_modules/.cache/jiti. The config is a small plain JS file: nothing worth caching.
const res = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], {
  cwd: BACKEND, stdio: 'inherit', env: { PRISMA_HIDE_UPDATE_MESSAGE: '1', ...process.env, JITI_FS_CACHE: 'false' },
});
if (res.error) { console.error(res.error.message); process.exit(1); }
process.exit(res.status ?? 1);
