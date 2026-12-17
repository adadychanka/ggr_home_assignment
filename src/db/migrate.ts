// Applies SQL migrations from ./drizzle. Runs as the separate `migrate` service before `app` (DECISIONS.md #17).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { describeError } from '../shared/log-error';

const migrationsFolder = join(__dirname, '..', '..', 'drizzle');

async function main(): Promise<void> {
  // A missing journal means a broken build: fail instead of letting `app` start on an empty database.
  if (!existsSync(join(migrationsFolder, 'meta', '_journal.json'))) {
    throw new Error(`Migration journal not found in ${migrationsFolder}`);
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }
  const pool = new Pool({ connectionString });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
    console.log('Migrations applied');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  // DECISIONS.md #19: log only sanitized error details, never connection strings or query params.
  console.error('Migration failed', describeError(err));
  process.exit(1);
});
