// Prisma CLI configuration (Prisma 7+). The schema no longer carries the
// connection URL; it is read here from DATABASE_URL.
//
// In production DATABASE_URL comes from the environment (systemd
// EnvironmentFile). Locally it is loaded from backend/.env if present.
//
// A plain object, deliberately without `import { defineConfig } from
// 'prisma/config'`: on servers the CLI lives in db-tools/node_modules (the
// API is installed without dev dependencies), where that import could not be
// resolved from this file. The CLI validates and fills in defaults itself.
import { existsSync } from 'node:fs';

if (!process.env.DATABASE_URL && existsSync('.env')) {
  process.loadEnvFile('.env');
}

export default {
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
};
