import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { type ChannelModel, type ConfirmChannel, connect } from 'amqplib';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { BETS_EXCHANGE } from '../../src/messaging/topology';

const rootDir = join(__dirname, '..', '..');
const migrationsFolder = join(rootDir, 'drizzle');
const postgresInitFile = join(rootDir, 'infra', 'postgres', 'init.sql');
const rabbitConfDir = join(rootDir, 'infra', 'rabbitmq');

export interface StartedPostgres {
  container: StartedPostgreSqlContainer;
  /** Least-privilege role used by the service (DECISIONS.md #19). */
  url: string;
  /** Schema owner role used by migrations (DECISIONS.md #17). */
  migratorUrl: string;
  /** Container superuser URL. */
  adminUrl: string;
}

export interface StartedRabbit {
  container: StartedRabbitMQContainer;
  serviceUrl: string;
  producerUrl: string;
  adminUrl: string;
  guestUrl: string;
  managementUrl: string;
  /** Publishes to `bets` as bet-producer and awaits broker confirm (DECISIONS.md #19). */
  publish: (routingKey: string, body: Buffer | object) => Promise<void>;
  stop: () => Promise<void>;
}

/** Postgres initialized with infra/postgres/init.sql and migrated as tournament_migrator (DECISIONS.md #17, #19). */
export async function startPostgres(): Promise<StartedPostgres> {
  const container = await new PostgreSqlContainer('postgres:18-alpine')
    .withCopyFilesToContainer([
      { source: postgresInitFile, target: '/docker-entrypoint-initdb.d/01-init.sql' },
    ])
    .start();
  const host = container.getHost();
  const port = String(container.getMappedPort(5432));
  const database = container.getDatabase();
  const adminUrl = container.getConnectionUri();
  const migratorUrl = `postgres://tournament_migrator:tournament_migrator@${host}:${port}/${database}`;
  const url = `postgres://tournament_app:tournament_app@${host}:${port}/${database}`;
  const pool = new Pool({ connectionString: migratorUrl });
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
  return { container, url, migratorUrl, adminUrl };
}

/** RabbitMQ loaded with infra/rabbitmq/rabbitmq.conf and definitions.json (DECISIONS.md #19, #21). */
export async function startRabbit(): Promise<StartedRabbit> {
  const container = await new RabbitMQContainer('rabbitmq:4-management-alpine')
    .withCopyFilesToContainer([
      { source: join(rabbitConfDir, 'rabbitmq.conf'), target: '/etc/rabbitmq/rabbitmq.conf' },
      { source: join(rabbitConfDir, 'definitions.json'), target: '/etc/rabbitmq/definitions.json' },
    ])
    .start();

  const host = container.getHost();
  const amqpPort = String(container.getMappedPort(5672));
  const mgmtPort = String(container.getMappedPort(15672));
  const serviceUrl = `amqp://tournament-service:tournament-service@${host}:${amqpPort}`;
  const producerUrl = `amqp://bet-producer:bet-producer@${host}:${amqpPort}`;
  const adminUrl = `amqp://admin:admin@${host}:${amqpPort}`;
  const guestUrl = `amqp://guest:guest@${host}:${amqpPort}`;
  const managementUrl = `http://${host}:${mgmtPort}`;

  let producerConn: ChannelModel | undefined;
  let producerChannel: ConfirmChannel | undefined;

  const publish = async (routingKey: string, body: Buffer | object): Promise<void> => {
    if (!producerChannel) {
      producerConn = await connect(producerUrl);
      producerChannel = await producerConn.createConfirmChannel();
    }
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    producerChannel.publish(BETS_EXCHANGE, routingKey, payload, {
      persistent: true,
      contentType: 'application/json',
    });
    await producerChannel.waitForConfirms();
  };

  const stop = async (): Promise<void> => {
    await producerChannel?.close().catch(() => undefined);
    await producerConn?.close().catch(() => undefined);
    await container.stop();
  };

  return { container, serviceUrl, producerUrl, adminUrl, guestUrl, managementUrl, publish, stop };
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
