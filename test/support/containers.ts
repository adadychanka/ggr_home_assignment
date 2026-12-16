import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

const migrationsFolder = join(__dirname, '..', '..', 'drizzle');

export interface StartedPostgres {
  container: StartedPostgreSqlContainer;
  url: string;
}

/** Postgres with all migrations from ./drizzle applied. */
export async function startPostgres(): Promise<StartedPostgres> {
  const container = await new PostgreSqlContainer('postgres:18-alpine').start();
  const url = container.getConnectionUri();
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
  return { container, url };
}

export function startRabbit(): Promise<StartedRabbitMQContainer> {
  return new RabbitMQContainer('rabbitmq:4-management-alpine').start();
}

/**
 * docs/data-model.md invariants: player points = sum of their entries;
 * sum of entries per bet = bets.points, or 0 if the bet is rolled back.
 */
export async function expectLedgerInvariants(pool: Pool): Promise<void> {
  const players = await pool.query(`
    SELECT player_id, ps.points AS player_points, e.total AS entries_total
    FROM player_scores ps
    FULL OUTER JOIN (
      SELECT player_id, sum(points) AS total FROM score_entries GROUP BY player_id
    ) e USING (player_id)
    WHERE coalesce(ps.points, 0) <> coalesce(e.total, 0)`);
  expect(players.rows).toEqual([]);

  const bets = await pool.query(`
    SELECT bet_id, b.points AS bet_points, e.total AS entries_total
    FROM bets b
    LEFT JOIN (
      SELECT bet_id, sum(points) AS total FROM score_entries GROUP BY bet_id
    ) e USING (bet_id)
    WHERE coalesce(e.total, 0) <> CASE WHEN b.rolled_back_at IS NULL THEN b.points ELSE 0 END`);
  expect(bets.rows).toEqual([]);
}
