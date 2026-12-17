import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import {
  ATTEMPT_HEADER,
  dlqName,
  QUEUES,
  RETRY_OPTIONS,
  ROUTING_KEYS,
} from '../src/messaging/topology';
import { TransientError } from '../src/scoring/errors';
import { ScoringService } from '../src/scoring/scoring.service';
import {
  expectLedgerInvariants,
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

describe('Delayed retries via .retry queues (DECISIONS.md #16, #20)', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let pool: Pool | undefined;
  let app: NestFastifyApplication | undefined;
  let seq = 0;

  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };
  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
  };
  const amqp = (): AmqpConnection => getApp().get(AmqpConnection);

  const nextId = (): string => `retry-${String(++seq)}`;
  const settled = (betId: string) => ({
    betId,
    playerId: `p-${betId}`,
    currency: 'EUR',
    stake: '50',
    winAmount: '100',
    settledAt: '2026-12-16T10:00:00Z',
  });
  const rollback = (betId: string) => ({ betId, rolledBackAt: '2026-12-16T12:00:00Z' });

  const publish = (routingKey: string, body: object): Promise<void> => {
    if (!rabbit) throw new Error('rabbit is not started');
    return rabbit.publish(routingKey, body);
  };

  const betRow = async (betId: string) =>
    (
      await db().query<{ points: string; rolled_back_at: Date | null }>(
        'SELECT points, rolled_back_at FROM bets WHERE bet_id = $1',
        [betId],
      )
    ).rows[0];

  const takeDeadLetter = (queue: string) =>
    waitFor(
      async () => {
        const msg = await amqp().channel.get(dlqName(queue), { noAck: true });
        return msg === false ? undefined : msg;
      },
      `a message in ${dlqName(queue)}`,
    );

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    pool = new Pool({ connectionString: pg.url });
    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.serviceUrl;
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RETRY_OPTIONS)
      .useValue({ ttlMs: 300, maxAttempts: 2 })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
  });

  afterEach(async () => {
    await expectLedgerInvariants(db());
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('retries bet.settled after a TransientError via .retry and succeeds on the next attempt', async () => {
    const scoring = getApp().get(ScoringService);
    const spy = jest.spyOn(scoring, 'settle').mockRejectedValueOnce(new TransientError('deadlock'));

    const betId = nextId();
    await publish(ROUTING_KEYS.settled, settled(betId));

    const row = await waitFor(async () => (await betRow(betId)) ?? undefined, 'retried bet row');
    expect(row.points).toBe('108');
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await amqp().channel.checkQueue(dlqName(QUEUES.settled))).messageCount).toBe(0);
  });

  it('retries bet.rollback after a TransientError via .retry and marks the bet', async () => {
    const scoring = getApp().get(ScoringService);
    const spy = jest
      .spyOn(scoring, 'rollback')
      .mockRejectedValueOnce(new TransientError('connection lost'));

    const betId = nextId();
    await publish(ROUTING_KEYS.rollback, rollback(betId));

    const row = await waitFor(async () => {
      const current = await betRow(betId);
      return current?.rolled_back_at ? current : undefined;
    }, 'retried rollback mark');
    expect(row.rolled_back_at).not.toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);
    expect((await amqp().channel.checkQueue(dlqName(QUEUES.rollback))).messageCount).toBe(0);
  });

  it('sends bet.settled to DLQ once maxAttempts (2) retries are exhausted', async () => {
    const scoring = getApp().get(ScoringService);
    const spy = jest
      .spyOn(scoring, 'settle')
      .mockRejectedValue(new TransientError('database still down'));

    const betId = nextId();
    await publish(ROUTING_KEYS.settled, settled(betId));

    const dlqMsg = await takeDeadLetter(QUEUES.settled);
    expect(JSON.parse(dlqMsg.content.toString())).toMatchObject({ betId });
    expect(dlqMsg.properties.headers?.[ATTEMPT_HEADER]).toBe(2);
    // 1 initial attempt + 2 delayed retries.
    expect(spy).toHaveBeenCalledTimes(3);
    expect(await betRow(betId)).toBeUndefined();
  });

  it('sends a permanent error directly to DLQ without retrying', async () => {
    const scoring = getApp().get(ScoringService);
    const spy = jest.spyOn(scoring, 'settle').mockRejectedValueOnce(new Error('permanent bug'));

    const betId = nextId();
    await publish(ROUTING_KEYS.settled, settled(betId));

    const dlqMsg = await takeDeadLetter(QUEUES.settled);
    expect(JSON.parse(dlqMsg.content.toString())).toMatchObject({ betId });
    expect(dlqMsg.properties.headers?.[ATTEMPT_HEADER]).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await betRow(betId)).toBeUndefined();
  });
});
