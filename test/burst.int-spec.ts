import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { type ConfirmChannel, connect } from 'amqplib';
import Decimal from 'decimal.js';
import { Pool } from 'pg';
import { buildBurst, DEFAULT_BURST_COUNT, DEFAULT_BURST_PLAYERS } from '../scripts/burst';
import { currencyRates } from '../src/config/env.schema';
import { configureHttp } from '../src/http';
import type { LeaderboardResponse } from '../src/leaderboard/leaderboard.controller';
import { BETS_EXCHANGE, dlqName, QUEUES, retryName, ROUTING_KEYS } from '../src/messaging/topology';
import {
  expectLedgerInvariants,
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

const RATES_JSON = '{"EUR":"1.08","GBP":"1.27","BTC":"100000","ETH":"3500","USDT":"1"}';
const PUBLISH_CHUNK = 500;

async function publishChunked(channel: ConfirmChannel, payloads: object[]): Promise<void> {
  for (let i = 0; i < payloads.length; i += PUBLISH_CHUNK) {
    const chunk = payloads.slice(i, i + PUBLISH_CHUNK);
    for (const payload of chunk) {
      const ok = channel.publish(
        BETS_EXCHANGE,
        ROUTING_KEYS.settled,
        Buffer.from(JSON.stringify(payload)),
        { persistent: true, contentType: 'application/json' },
      );
      if (!ok) {
        await new Promise<void>((resolve) => {
          channel.once('drain', resolve);
        });
      }
    }
    await channel.waitForConfirms();
  }
}

describe('Burst load (DECISIONS.md #3)', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let pool: Pool | undefined;
  let app: NestFastifyApplication | undefined;

  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };
  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
  };
  const amqp = (): AmqpConnection => getApp().get(AmqpConnection);

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    pool = new Pool({ connectionString: pg.url });

    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.serviceUrl;
    process.env.TOURNAMENT_STARTS_AT = '2026-01-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2028-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = RATES_JSON;
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureHttp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('processes a 5000-event burst with exact leaderboard scores, DB invariants, and empty DLQ/retry', async () => {
    if (!rabbit) throw new Error('rabbit is not started');

    const rates = currencyRates.parse(RATES_JSON);
    const { events, expected } = buildBurst({
      count: DEFAULT_BURST_COUNT,
      players: DEFAULT_BURST_PLAYERS,
      rates,
      settledAt: '2026-12-17T00:00:00Z',
    });

    expect(events).toHaveLength(5_000);
    expect(expected.size).toBe(100);

    const conn = await connect(rabbit.producerUrl);
    try {
      const channel = await conn.createConfirmChannel();
      await publishChunked(channel, events);
      await channel.close();
    } finally {
      await conn.close();
    }

    // Wait for all 5000 bets to be persisted before polling the snapshot.
    await waitFor(
      async () => {
        const res = await db().query<{ count: string }>('SELECT count(*)::text AS count FROM bets');
        return res.rows[0]?.count === String(DEFAULT_BURST_COUNT) ? true : undefined;
      },
      'all 5000 bets to settle',
      60_000,
    );

    const expectedFormatted = new Map<string, string>(
      [...expected.entries()].map(([id, pts]) => [id, pts.toFixed(2, Decimal.ROUND_DOWN)]),
    );

    let pollSeq = 0;
    const leaderboard = await waitFor(
      async () => {
        pollSeq += 1;
        const res = await getApp().inject({
          method: 'GET',
          url: '/leaderboard',
          remoteAddress: `10.1.${String(Math.floor(pollSeq / 250))}.${String(pollSeq % 250)}`,
        });
        if (res.statusCode !== 200) return undefined;
        const body = res.json<LeaderboardResponse>();
        if (body.top.length !== expectedFormatted.size) return undefined;
        const allMatch = body.top.every(
          (entry) => expectedFormatted.get(entry.playerId) === entry.points,
        );
        return allMatch ? body : undefined;
      },
      'leaderboard snapshot matching all 100 burst players',
      15_000,
    );

    // Ranking positions are 1..100 in non-increasing point order.
    expect(leaderboard.top.map((e) => e.position)).toEqual(
      Array.from({ length: expectedFormatted.size }, (_, i) => i + 1),
    );
    for (let i = 1; i < leaderboard.top.length; i += 1) {
      const prev = leaderboard.top[i - 1];
      const curr = leaderboard.top[i];
      if (!prev || !curr) throw new Error('missing leaderboard entry');
      expect(new Decimal(prev.points).gte(curr.points)).toBe(true);
    }

    // Spot-check X-Player-Id agreement with top-100 (DECISIONS.md #3, #10).
    for (const idx of [0, 49, 99]) {
      const entry = leaderboard.top[idx];
      if (!entry) throw new Error('missing sample entry');
      const res = await getApp().inject({
        method: 'GET',
        url: '/leaderboard',
        headers: { 'x-player-id': entry.playerId },
        remoteAddress: `10.2.0.${String(idx + 1)}`,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<LeaderboardResponse>().me).toEqual({
        position: entry.position,
        points: entry.points,
      });
    }

    // Wait for consumer acks to settle, then verify DB invariants and empty queues.
    await expectLedgerInvariants(db());
    const dbCount = await db().query<{ count: string }>('SELECT count(*)::text AS count FROM bets');
    expect(dbCount.rows[0]?.count).toBe('5000');

    for (const queue of Object.values(QUEUES)) {
      await waitFor(
        async () =>
          (await amqp().channel.checkQueue(queue)).messageCount === 0 ? true : undefined,
        `${queue} to drain`,
        5_000,
      );
      expect((await amqp().channel.checkQueue(retryName(queue))).messageCount).toBe(0);
      expect((await amqp().channel.checkQueue(dlqName(queue))).messageCount).toBe(0);
    }
  });
});
