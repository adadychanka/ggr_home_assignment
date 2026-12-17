import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { connect } from 'amqplib';
import { Pool } from 'pg';
import { PG_POOL, PG_POOL_MAX } from '../src/db/db.module';
import { SHUTDOWN_TIMEOUT_MS } from '../src/messaging/shutdown.service';
import { CHANNELS, PREFETCH, QUEUES, ROUTING_KEYS } from '../src/messaging/topology';
import { ScoringService } from '../src/scoring/scoring.service';
import {
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

describe('Graceful shutdown, pool size and prefetch (docs/tech-design.md §4, §9)', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let pool: Pool | undefined;
  let seq = 0;

  const getPg = (): StartedPostgres => {
    if (!pg) throw new Error('postgres is not started');
    return pg;
  };
  const getRabbit = (): StartedRabbit => {
    if (!rabbit) throw new Error('rabbit is not started');
    return rabbit;
  };
  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
  };

  async function startApp(shutdownTimeoutMs?: number): Promise<NestFastifyApplication> {
    process.env.DATABASE_URL = getPg().url;
    process.env.RABBITMQ_URL = getRabbit().serviceUrl;
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const builder = Test.createTestingModule({ imports: [AppModule] });
    if (shutdownTimeoutMs !== undefined) {
      builder.overrideProvider(SHUTDOWN_TIMEOUT_MS).useValue(shutdownTimeoutMs);
    }
    const moduleRef = await builder.compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    return app;
  }

  const settled = (betId: string) => ({
    betId,
    playerId: `p-${betId}`,
    currency: 'EUR',
    stake: '50',
    winAmount: '100',
    settledAt: '2026-12-16T10:00:00Z',
  });

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    pool = new Pool({ connectionString: pg.url });
  });

  afterAll(async () => {
    await pool?.end();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('drains an in-flight transaction and acks before closing, with pool max=17 and configured prefetch', async () => {
    const app = await startApp();
    let closed = false;
    try {
      const appPool = app.get<Pool>(PG_POOL);
      expect(appPool.options.max).toBe(PG_POOL_MAX);
      expect(PG_POOL_MAX).toBe(17);

      const channels = app.get(AmqpConnection).configuration.channels;
      expect(channels[CHANNELS.settled]?.prefetchCount).toBe(PREFETCH.settled);
      expect(channels[CHANNELS.rollback]?.prefetchCount).toBe(PREFETCH.rollback);

      const scoring = app.get(ScoringService);
      const originalSettle = scoring.settle.bind(scoring);
      let markStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });

      jest.spyOn(scoring, 'settle').mockImplementationOnce(async (bet) => {
        markStarted?.();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return originalSettle(bet);
      });

      const betId = `drain-${String(++seq)}`;
      await getRabbit().publish(ROUTING_KEYS.settled, settled(betId));
      await started;

      // Start shutdown while settle() is still in flight.
      await app.close();
      closed = true;

      const row = (
        await db().query<{ points: string }>('SELECT points FROM bets WHERE bet_id = $1', [betId])
      ).rows[0];
      expect(row?.points).toBe('108');

      // Message was acked before the channel closed, so the queue is empty.
      const conn = await connect(getRabbit().adminUrl);
      const ch = await conn.createChannel();
      try {
        expect((await ch.checkQueue(QUEUES.settled)).messageCount).toBe(0);
      } finally {
        await ch.close();
        await conn.close();
      }
    } finally {
      if (!closed) await app.close();
    }
  });

  it('exits within the shutdown timeout when a handler hangs and leaves the unacked message redeliverable', async () => {
    const app = await startApp(400);
    let closed = false;
    let releaseHung: (() => void) | undefined;
    try {
      const scoring = app.get(ScoringService);
      let markStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });

      jest.spyOn(scoring, 'settle').mockImplementationOnce(async () => {
        markStarted?.();
        await new Promise<void>((resolve) => {
          releaseHung = resolve;
        });
        return { kind: 'settledAfterRollback' };
      });

      const betId = `hung-${String(++seq)}`;
      await getRabbit().publish(ROUTING_KEYS.settled, settled(betId));
      await started;

      const t0 = Date.now();
      await app.close();
      closed = true;
      const elapsed = Date.now() - t0;

      // Bounded by the 400 ms timeout rather than hanging forever.
      expect(elapsed).toBeLessThan(2_000);

      // Unacked message was returned to the queue when the connection dropped.
      const conn = await connect(getRabbit().adminUrl);
      const ch = await conn.createChannel();
      try {
        const redelivered = await waitFor(async () => {
          const msg = await ch.get(QUEUES.settled, { noAck: true });
          return msg === false ? undefined : msg.content.toString();
        }, 'redelivered unacked message');
        expect(JSON.parse(redelivered)).toMatchObject({ betId });
      } finally {
        await ch.close();
        await conn.close();
      }
    } finally {
      releaseHung?.();
      if (!closed) await app.close();
    }
  });
});
