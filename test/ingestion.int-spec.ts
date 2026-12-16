import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { Pool } from 'pg';
import * as events from '../src/ingestion/events';
import { BETS_EXCHANGE, dlqName, QUEUES, ROUTING_KEYS } from '../src/messaging/topology';
import { ScoringService } from '../src/scoring/scoring.service';
import { type StartedPostgres, startPostgres, startRabbit } from './support/containers';
import { waitFor } from './support/wait';

describe('Ingestion of bet.settled', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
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

  const event = (overrides: Record<string, unknown> = {}) => ({
    betId: `b-${String(++seq)}`,
    playerId: `p-${String(seq)}`,
    currency: 'EUR',
    stake: '50',
    winAmount: '100',
    settledAt: '2026-12-16T10:00:00Z',
    ...overrides,
  });

  const publishSettled = (body: Buffer | object): Promise<boolean> =>
    amqp().publish(BETS_EXCHANGE, ROUTING_KEYS.settled, body);

  const betExists = async (betId: string): Promise<boolean> =>
    ((await db().query('SELECT 1 FROM bets WHERE bet_id = $1', [betId])).rowCount ?? 0) > 0;

  const messageCount = async (queue: string): Promise<number> =>
    (await amqp().channel.checkQueue(queue)).messageCount;

  /** Waits for one message in the settled DLQ and takes it out, so tests stay independent. */
  const takeDeadLetter = (): Promise<string> =>
    waitFor(async () => {
      const msg = await amqp().channel.get(dlqName(QUEUES.settled), { noAck: true });
      return msg === false ? undefined : msg.content.toString();
    }, 'a message in the settled DLQ');

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    pool = new Pool({ connectionString: pg.url });
    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.getAmqpUrl();
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    // ConfigModule validates env on import, so load the app after env is set.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('declares quorum main queues and DLQs', async () => {
    if (!rabbit) throw new Error('rabbit is not started');
    const { output } = await rabbit.exec([
      'rabbitmqctl',
      'list_queues',
      '-q',
      '--no-table-headers',
      'name',
      'type',
    ]);
    const types = new Map(
      output
        .trim()
        .split('\n')
        .map((line): [string, string] => {
          const [name = '', type = ''] = line.trim().split(/\s+/);
          return [name, type];
        }),
    );
    for (const queue of Object.values(QUEUES)) {
      expect(types.get(queue)).toBe('quorum');
      expect(types.get(dlqName(queue))).toBe('quorum');
    }
  });

  it('settles a valid event and acks it', async () => {
    // The settled consumer runs on the default channel: watch its ack (queue stats lag behind).
    const ack = jest.spyOn(amqp().channel, 'ack');
    const e = event();
    await publishSettled(e);
    await waitFor(async () => ((await betExists(e.betId)) ? true : undefined), 'the bet row');
    await waitFor(
      () =>
        Promise.resolve(
          ack.mock.calls.some(([msg]) => msg.content.toString().includes(e.betId)) || undefined,
        ),
      'the ack of the settled message',
    );
    expect(await messageCount(QUEUES.settled)).toBe(0);
    expect(await messageCount(dlqName(QUEUES.settled))).toBe(0);
  });

  it('sends invalid JSON to the settled DLQ', async () => {
    await publishSettled(Buffer.from('not json'));
    expect(await takeDeadLetter()).toBe('not json');
  });

  it('sends a schema-invalid event to the DLQ', async () => {
    const e = event({ winAmount: '1e5' });
    await publishSettled(e);
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId: e.betId });
    expect(await betExists(e.betId)).toBe(false);
  });

  it('sends an unknown currency to the DLQ', async () => {
    const e = event({ currency: 'DOGE' });
    await publishSettled(e);
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId: e.betId });
    expect(await betExists(e.betId)).toBe(false);
  });

  it('sends an event to the DLQ when scoring throws, without requeue', async () => {
    const settle = jest
      .spyOn(getApp().get(ScoringService), 'settle')
      .mockRejectedValueOnce(new Error('boom'));
    const e = event();
    await publishSettled(e);
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId: e.betId });
    // A requeue would call settle again and store the bet.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(settle).toHaveBeenCalledTimes(1);
    expect(await betExists(e.betId)).toBe(false);
  });

  it('dead-letters an error thrown out of the handler, without requeue', async () => {
    // Bypasses the handler's own catch: only the module's defaultSubscribeErrorBehavior decides here.
    const decode = jest.spyOn(events, 'decodeSettled').mockImplementationOnce(() => {
      throw new Error('bug in the handler');
    });
    const e = event();
    await publishSettled(e);
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId: e.betId });
    // A requeue would decode again (the mock is one-off) and store the bet.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(decode).toHaveBeenCalledTimes(1);
    expect(await betExists(e.betId)).toBe(false);
  });

  it('keeps rollback events in their queue', async () => {
    await amqp().publish(BETS_EXCHANGE, ROUTING_KEYS.rollback, {
      betId: 'r-1',
      rolledBackAt: '2026-12-16T10:00:00Z',
    });
    await waitFor(
      async () => ((await messageCount(QUEUES.rollback)) === 1 ? true : undefined),
      'a rollback message',
    );
    expect(await messageCount(dlqName(QUEUES.rollback))).toBe(0);
  });
});
