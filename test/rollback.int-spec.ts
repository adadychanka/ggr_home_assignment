import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { Pool } from 'pg';
import * as events from '../src/ingestion/events';
import { BETS_EXCHANGE, CHANNELS, dlqName, QUEUES, ROUTING_KEYS } from '../src/messaging/topology';
import { ScoringService } from '../src/scoring/scoring.service';
import {
  expectLedgerInvariants,
  type StartedPostgres,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

describe('Ingestion of bet.rollback', () => {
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

  const settled = (betId: string) => ({
    betId,
    playerId: `p-${betId}`,
    currency: 'EUR',
    stake: '50',
    winAmount: '100',
    settledAt: '2026-12-16T10:00:00Z',
  });
  const rollback = (betId: string) => ({ betId, rolledBackAt: '2026-12-16T12:00:00Z' });
  const newBetId = (): string => `rb-${String(++seq)}`;

  const publish = (routingKey: string, body: Buffer | object): Promise<boolean> =>
    amqp().publish(BETS_EXCHANGE, routingKey, body);

  const betRow = async (betId: string) =>
    (
      await db().query<{
        points: string;
        rate: string | null;
        settled_at: Date | null;
        rolled_back_at: Date | null;
      }>('SELECT points, rate, settled_at, rolled_back_at FROM bets WHERE bet_id = $1', [betId])
    ).rows[0];
  const playerPoints = async (playerId: string): Promise<string | undefined> =>
    (
      await db().query<{ points: string }>(
        'SELECT points FROM player_scores WHERE player_id = $1',
        [playerId],
      )
    ).rows[0]?.points;

  const messageCount = async (queue: string): Promise<number> =>
    (await amqp().channel.checkQueue(queue)).messageCount;

  /** Waits for one message in the rollback DLQ and takes it out, so tests stay independent. */
  const takeDeadLetter = (): Promise<string> =>
    waitFor(async () => {
      const msg = await amqp().channel.get(dlqName(QUEUES.rollback), { noAck: true });
      return msg === false ? undefined : msg.content.toString();
    }, 'a message in the rollback DLQ');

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

  afterEach(async () => {
    await expectLedgerInvariants(db());
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('rolls back a settled bet and acks on the rollback channel', async () => {
    const channel = amqp().channels[CHANNELS.rollback];
    if (!channel) throw new Error('no rollback channel');
    const ack = jest.spyOn(channel, 'ack');
    const betId = newBetId();
    await publish(ROUTING_KEYS.settled, settled(betId));
    await waitFor(async () => (await betRow(betId)) ?? undefined, 'the settled bet');
    await publish(ROUTING_KEYS.rollback, rollback(betId));
    await waitFor(
      async () => ((await betRow(betId))?.rolled_back_at ? true : undefined),
      'rolled_back_at',
    );
    await waitFor(
      () =>
        Promise.resolve(
          ack.mock.calls.some(([msg]) => msg.content.toString().includes(betId)) || undefined,
        ),
      'the ack of the rollback message',
    );
    expect(await playerPoints(`p-${betId}`)).toBe('0');
    expect(await messageCount(QUEUES.rollback)).toBe(0);
    expect(await messageCount(dlqName(QUEUES.rollback))).toBe(0);
  });

  it('marks a bet when rollback comes first, then settles it with 0 points', async () => {
    const betId = newBetId();
    await publish(ROUTING_KEYS.rollback, rollback(betId));
    await waitFor(async () => (await betRow(betId)) ?? undefined, 'the rollback mark');
    expect((await betRow(betId))?.settled_at).toBeNull();
    await publish(ROUTING_KEYS.settled, settled(betId));
    await waitFor(
      async () => ((await betRow(betId))?.settled_at ? true : undefined),
      'the late settled',
    );
    expect(await betRow(betId)).toMatchObject({ points: '0', rate: '1.08' });
    expect(await playerPoints(`p-${betId}`)).toBeUndefined();
  });

  it('sends invalid JSON to the rollback DLQ', async () => {
    await publish(ROUTING_KEYS.rollback, Buffer.from('not json'));
    expect(await takeDeadLetter()).toBe('not json');
  });

  it('sends a rollback without rolledBackAt to the rollback DLQ', async () => {
    const betId = newBetId();
    await publish(ROUTING_KEYS.rollback, { betId });
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId });
    expect(await betRow(betId)).toBeUndefined();
  });

  it('sends a rollback to the DLQ when scoring throws, without requeue', async () => {
    const spy = jest
      .spyOn(getApp().get(ScoringService), 'rollback')
      .mockRejectedValueOnce(new Error('boom'));
    const betId = newBetId();
    await publish(ROUTING_KEYS.rollback, rollback(betId));
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId });
    // A requeue would call rollback again and store the mark.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await betRow(betId)).toBeUndefined();
  });

  it('dead-letters an error thrown out of the rollback handler, without requeue', async () => {
    // Bypasses the handler's own catch: only the module's defaultSubscribeErrorBehavior decides here.
    const decode = jest.spyOn(events, 'decodeRollback').mockImplementationOnce(() => {
      throw new Error('bug in the handler');
    });
    const betId = newBetId();
    await publish(ROUTING_KEYS.rollback, rollback(betId));
    expect(JSON.parse(await takeDeadLetter())).toMatchObject({ betId });
    // A requeue would decode again (the mock is one-off) and store the mark.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(decode).toHaveBeenCalledTimes(1);
    expect(await betRow(betId)).toBeUndefined();
  });
});
