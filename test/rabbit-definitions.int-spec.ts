import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { connect } from 'amqplib';
import { Pool } from 'pg';
import { z } from 'zod';
import { BETS_EXCHANGE, dlqName, QUEUES, retryName, ROUTING_KEYS } from '../src/messaging/topology';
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

const permissionSchema = z.object({
  user: z.string(),
  vhost: z.string(),
  configure: z.string(),
  write: z.string(),
  read: z.string(),
});

describe('RabbitMQ definitions: policies and least-privilege users (DECISIONS.md #19, #21)', () => {
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let pool: Pool | undefined;
  let app: NestFastifyApplication | undefined;

  const getRabbit = (): StartedRabbit => {
    if (!rabbit) throw new Error('rabbit is not started');
    return rabbit;
  };
  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };
  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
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
    pool = new Pool({ connectionString: pg.url });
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
    await pool?.end();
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

  it('enforces exact user permission regexes in definitions.json (DECISIONS.md #19)', async () => {
    const auth = Buffer.from('admin:admin').toString('base64');
    const res = await fetch(`${getRabbit().managementUrl}/api/vhosts/%2F/permissions`, {
      headers: { Authorization: `Basic ${auth}` },
    });
    expect(res.status).toBe(200);
    const permissions = z.array(permissionSchema).parse(await res.json());
    const byUser = new Map(permissions.map((p) => [p.user, p]));

    expect(byUser.get('tournament-service')).toEqual({
      user: 'tournament-service',
      vhost: '/',
      configure: '^tournament\\.',
      write: '^(amq\\.default|bets\\.dlx$|tournament\\.)',
      read: '^(tournament\\.|bets(\\.dlx)?$)',
    });
    expect(byUser.get('bet-producer')).toEqual({
      user: 'bet-producer',
      vhost: '/',
      configure: '^$',
      write: '^bets$',
      read: '^$',
    });
    expect(byUser.get('admin')).toEqual({
      user: 'admin',
      vhost: '/',
      configure: '.*',
      write: '.*',
      read: '.*',
    });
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

  it('rejects messages larger than 16 KB at the broker (DECISIONS.md #19)', async () => {
    // Oversized messages trigger 406 PRECONDITION_FAILED and close the channel: use a dedicated connection.
    const conn = await connect(getRabbit().producerUrl);
    conn.on('error', () => undefined);
    const ch = await conn.createConfirmChannel();
    let channelError: unknown;
    ch.on('error', (err: unknown) => {
      channelError = err;
    });
    try {
      await expect(
        (async () => {
          ch.publish(BETS_EXCHANGE, ROUTING_KEYS.settled, Buffer.alloc(16_385, 'a'), {
            persistent: true,
          });
          await ch.waitForConfirms();
        })(),
      ).rejects.toThrow(/closed/i);
    } finally {
      await conn.close().catch(() => undefined);
    }

    expect(channelError).toBeInstanceOf(Error);
    expect(channelError instanceof Error ? channelError.message : '').toMatch(
      /406.*PRECONDITION_FAILED.*16385.*16384/i,
    );

    const amqpChannel = getApp().get(AmqpConnection).channel;
    expect((await amqpChannel.checkQueue(QUEUES.settled)).messageCount).toBe(0);
    expect((await amqpChannel.checkQueue(dlqName(QUEUES.settled))).messageCount).toBe(0);
  });

  it('accepts a valid 16 KB boundary event and routes an over-40-char amount to DLQ (DECISIONS.md #19)', async () => {
    const base = {
      betId: 'b-size-max',
      playerId: 'p-size-max',
      currency: 'USD',
      stake: '10',
      winAmount: '25',
      settledAt: '2026-12-16T10:00:00Z',
      pad: '',
    };
    const padLen = 16_384 - Buffer.byteLength(JSON.stringify(base));
    const exactPayload = Buffer.from(JSON.stringify({ ...base, pad: 'x'.repeat(padLen) }));
    expect(exactPayload.byteLength).toBe(16_384);

    await getRabbit().publish(ROUTING_KEYS.settled, exactPayload);
    await waitFor(async () => {
      const row = await db().query('SELECT 1 FROM bets WHERE bet_id = $1', ['b-size-max']);
      return (row.rowCount ?? 0) > 0 ? true : undefined;
    }, 'exact 16 KB bet stored');

    await getRabbit().publish(ROUTING_KEYS.settled, {
      betId: 'b-long-amount',
      playerId: 'p-long-amount',
      currency: 'USD',
      stake: '10',
      winAmount: '9'.repeat(41),
      settledAt: '2026-12-16T10:00:00Z',
    });

    const amqpChannel = getApp().get(AmqpConnection).channel;
    const deadLetter = await waitFor(async () => {
      const msg = await amqpChannel.get(dlqName(QUEUES.settled), { noAck: true });
      return msg === false ? undefined : msg.content.toString();
    }, 'overlong amount in settled DLQ');
    expect(JSON.parse(deadLetter)).toMatchObject({ betId: 'b-long-amount' });

    const row = await db().query('SELECT 1 FROM bets WHERE bet_id = $1', ['b-long-amount']);
    expect(row.rowCount).toBe(0);
  });
});
