import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { connect } from 'amqplib';
import { z } from 'zod';
import { BETS_EXCHANGE, QUEUES, retryName, ROUTING_KEYS } from '../src/messaging/topology';
import {
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

const queueInfoSchema = z.object({
  type: z.string().optional(),
  policy: z.string().nullable().optional(),
  effective_policy_definition: z.record(z.string(), z.unknown()).optional(),
});
type QueueInfo = z.infer<typeof queueInfoSchema>;

describe('RabbitMQ definitions: policies and least-privilege users (DECISIONS.md #19, #21)', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let app: NestFastifyApplication | undefined;

  const getRabbit = (): StartedRabbit => {
    if (!rabbit) throw new Error('rabbit is not started');
    return rabbit;
  };

  const fetchQueueInfo = async (queue: string): Promise<QueueInfo> => {
    const auth = Buffer.from('admin:admin').toString('base64');
    // Management API populates effective_policy_definition asynchronously after queue declaration.
    return waitFor(async () => {
      const res = await fetch(
        `${getRabbit().managementUrl}/api/queues/%2F/${encodeURIComponent(queue)}`,
        { headers: { Authorization: `Basic ${auth}` } },
      );
      if (res.status !== 200) return undefined;
      const parsed = queueInfoSchema.parse(await res.json());
      return parsed.effective_policy_definition ? parsed : undefined;
    }, `effective policy for ${queue}`);
  };

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);
    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.serviceUrl;
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('applies at-least-once, reject-publish and delivery-limit 20 to main queues', async () => {
    for (const queue of Object.values(QUEUES)) {
      const info = await fetchQueueInfo(queue);
      expect(info.type).toBe('quorum');
      expect(info.effective_policy_definition).toEqual({
        'dead-letter-strategy': 'at-least-once',
        overflow: 'reject-publish',
        'delivery-limit': 20,
      });
    }
  });

  it('applies at-least-once and reject-publish to retry queues', async () => {
    for (const queue of Object.values(QUEUES)) {
      const info = await fetchQueueInfo(retryName(queue));
      expect(info.type).toBe('quorum');
      expect(info.effective_policy_definition).toEqual({
        'dead-letter-strategy': 'at-least-once',
        overflow: 'reject-publish',
      });
    }
  });

  it('rejects guest authentication', async () => {
    await expect(connect(getRabbit().guestUrl)).rejects.toThrow(/ACCESS_REFUSED|403|closed/i);
  });

  it('prevents bet-producer from reading queues, declaring queues, or publishing to .retry', async () => {
    const expectAccessRefused = async (
      action: (
        ch: Awaited<ReturnType<Awaited<ReturnType<typeof connect>>['createConfirmChannel']>>,
      ) => Promise<unknown>,
    ): Promise<void> => {
      const conn = await connect(getRabbit().producerUrl);
      const ch = await conn.createConfirmChannel();
      // Swallow channel error event emitted alongside promise rejection on ACCESS_REFUSED.
      ch.on('error', () => undefined);
      try {
        await expect(action(ch)).rejects.toThrow(/ACCESS_REFUSED|403|Channel closed/i);
      } finally {
        await conn.close().catch(() => undefined);
      }
    };

    await expectAccessRefused((ch) => ch.consume(QUEUES.settled, () => undefined));
    await expectAccessRefused((ch) => ch.assertQueue('unauthorized.queue'));
    await expectAccessRefused(async (ch) => {
      ch.publish('', retryName(QUEUES.settled), Buffer.from('{}'));
      await ch.waitForConfirms();
    });

    // amqplib's ch.get() rejects with the raw ChannelClose frame (not an Error) on 403.
    const conn = await connect(getRabbit().producerUrl);
    const ch = await conn.createConfirmChannel();
    ch.on('error', () => undefined);
    try {
      await expect(ch.get(QUEUES.settled)).rejects.toMatchObject({
        fields: { replyCode: 403 },
      });
    } finally {
      await conn.close().catch(() => undefined);
    }
  });

  it('prevents tournament-service from publishing to bets', async () => {
    const conn = await connect(getRabbit().serviceUrl);
    const ch = await conn.createConfirmChannel();
    ch.on('error', () => undefined);
    try {
      await expect(
        (async () => {
          ch.publish(BETS_EXCHANGE, ROUTING_KEYS.settled, Buffer.from('{}'));
          await ch.waitForConfirms();
        })(),
      ).rejects.toThrow(/ACCESS_REFUSED|403|Channel closed/i);
    } finally {
      await conn.close().catch(() => undefined);
    }
  });
});
