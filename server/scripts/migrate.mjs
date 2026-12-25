import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(__dirname, '..');
const repoRootEnv = resolve(serverDir, '../.env');

function loadEnvIfPresent() {
  if (!existsSync(repoRootEnv)) return;
  const content = readFileSync(repoRootEnv, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvIfPresent();

if (!process.env.DATABASE_URL) {
  const password = process.env.POSTGRES_PASSWORD;
  if (!password) {
    console.error(
      'Error: Set DATABASE_URL or POSTGRES_PASSWORD in environment/.env before running migrations.',
    );
    process.exit(1);
  }
  const host = process.env.POSTGRES_HOST ?? '127.0.0.1';
  const port = process.env.POSTGRES_PORT ?? '5432';
  const db = encodeURIComponent(process.env.POSTGRES_DB ?? 'storefront');
  const user = encodeURIComponent(process.env.POSTGRES_USER ?? 'storefront');
  process.env.DATABASE_URL = `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${db}`;
}

const command = process.argv[2] ?? 'up';
const extraArgs = process.argv.slice(3);

// Support `status` neatly via node-pg-migrate list
const migrateArgs =
  command === 'status'
    ? ['--migrations-dir', 'migrations', '--check-order', 'up', '--dry-run', ...extraArgs]
    : [command, '--migrations-dir', 'migrations', ...extraArgs];

const binPath = resolve(serverDir, '../node_modules/node-pg-migrate/bin/node-pg-migrate.js');
const fallbackBin = resolve(serverDir, 'node_modules/node-pg-migrate/bin/node-pg-migrate.js');
const resolvedBin = existsSync(binPath) ? binPath : fallbackBin;

const result = spawnSync(process.execPath, [resolvedBin, ...migrateArgs], {
  cwd: serverDir,
  stdio: 'inherit',
  env: process.env,
});

process.exit(result.status ?? 1);
