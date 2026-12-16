import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { Pool } from 'pg';
import type { LeaderboardResponse } from '../src/leaderboard/leaderboard.controller';
import { type StartedPostgres, startPostgres, startRabbit } from './support/containers';
import { waitFor } from './support/wait';

describe('GET /leaderboard', () => {
  let pg: StartedPostgres | undefined;
  let pgStopped = false;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestFastifyApplication | undefined;

  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };

  const leaderboard = async (
    playerId?: string,
  ): Promise<{ status: number; body: LeaderboardResponse }> => {
    const res = await getApp().inject({
      method: 'GET',
      url: '/leaderboard',
      headers: playerId === undefined ? {} : { 'x-player-id': playerId },
    });
    return { status: res.statusCode, body: res.json<LeaderboardResponse>() };
  };

  // DECISIONS.md #6 example plus a player_id tie-break and a player with 0 points (#13).
  const fixture: [string, string, string][] = [
    ['vova', '90', '2026-12-16T09:00:00Z'],
    ['galya', '80', '2026-12-16T09:30:00Z'],
    ['borya', '100', '2026-12-16T10:05:00Z'],
    ['anya', '100', '2026-12-16T10:00:00Z'],
    ['tie-b', '50', '2026-12-16T11:00:00Z'],
    ['tie-a', '50', '2026-12-16T11:00:00Z'],
    ['zero', '0', '2026-12-16T08:00:00Z'],
  ];

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    const pool = new Pool({ connectionString: pg.url });
    try {
      for (const [playerId, points, updatedAt] of fixture) {
        await pool.query(
          'INSERT INTO player_scores (player_id, points, updated_at) VALUES ($1, $2, $3)',
          [playerId, points, updatedAt],
        );
      }
    } finally {
      await pool.end();
    }
    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.getAmqpUrl();
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    await waitFor(
      async () => ((await leaderboard()).status === 200 ? true : undefined),
      'the first snapshot',
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([pgStopped ? undefined : pg?.container.stop(), rabbit?.stop()]);
  });

  it('ranks by points, then earlier updated_at, then player_id', async () => {
    const { body } = await leaderboard();
    expect(body.top).toEqual([
      { position: 1, playerId: 'anya', points: '100.00' },
      { position: 2, playerId: 'borya', points: '100.00' },
      { position: 3, playerId: 'vova', points: '90.00' },
      { position: 4, playerId: 'galya', points: '80.00' },
      { position: 5, playerId: 'tie-a', points: '50.00' },
      { position: 6, playerId: 'tie-b', points: '50.00' },
    ]);
  });

  it('returns the place of the requested player', async () => {
    expect((await leaderboard('vova')).body.me).toEqual({ position: 3, points: '90.00' });
  });

  it('leaves players with 0 points out of the ranking', async () => {
    expect((await leaderboard('zero')).body.me).toEqual({ position: null, points: '0.00' });
  });

  it('answers 400 to a malformed X-Player-Id', async () => {
    expect((await leaderboard('a b')).status).toBe(400);
  });

  it('serves the last snapshot while the database is down', async () => {
    if (!pg) throw new Error('pg is not started');
    const before = (await leaderboard()).body;
    await pg.container.stop();
    pgStopped = true;
    // Let at least two snapshot ticks fail.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const after = await leaderboard();
    expect(after.status).toBe(200);
    expect(after.body.top).toEqual(before.top);
  });
});
