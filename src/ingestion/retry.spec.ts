import { Writable } from 'node:stream';
import { AmqpConnection, Nack } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import {
  ATTEMPT_HEADER,
  MAX_RETRY_ATTEMPTS,
  QUEUES,
  RETRY_OPTIONS,
  retryName,
} from '../messaging/topology';
import { TransientError } from '../scoring/errors';
import { type AmqpMessage, readAttempt, RetryPublisher } from './retry';

function msgWithHeaders(headers?: Record<string, unknown>, contentType = 'application/json') {
  const msg: Pick<AmqpMessage, 'properties'> = {
    properties: {
      contentType,
      contentEncoding: undefined,
      headers,
      deliveryMode: undefined,
      priority: undefined,
      correlationId: undefined,
      replyTo: undefined,
      expiration: undefined,
      messageId: undefined,
      timestamp: undefined,
      type: undefined,
      userId: undefined,
      appId: undefined,
      clusterId: undefined,
    },
  };
  return msg;
}

describe('readAttempt', () => {
  it.each<[Record<string, unknown> | undefined, number]>([
    [undefined, 0],
    [{}, 0],
    [{ [ATTEMPT_HEADER]: 0 }, 0],
    [{ [ATTEMPT_HEADER]: 1 }, 1],
    [{ [ATTEMPT_HEADER]: 60 }, 60],
    [{ [ATTEMPT_HEADER]: -1 }, 0],
    [{ [ATTEMPT_HEADER]: 1.5 }, 0],
    [{ [ATTEMPT_HEADER]: '2' }, 0],
    [{ [ATTEMPT_HEADER]: Number.NaN }, 0],
    [{ [ATTEMPT_HEADER]: Number.POSITIVE_INFINITY }, 0],
  ])('reads %j as %d', (headers, expected) => {
    expect(readAttempt(headers)).toBe(expected);
  });
});

describe('RetryPublisher (DECISIONS.md #16, #20)', () => {
  let moduleRef: TestingModule;
  let publisher: RetryPublisher;
  let logger: PinoLogger;
  let lines: string[];
  let publish: jest.Mock<Promise<boolean>, [string, string, unknown, unknown]>;

  beforeEach(async () => {
    lines = [];
    publish = jest
      .fn<Promise<boolean>, [string, string, unknown, unknown]>()
      .mockResolvedValue(true);
    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [{ level: 'info' }, sink] })],
      providers: [
        RetryPublisher,
        { provide: AmqpConnection, useValue: { publish } },
        { provide: RETRY_OPTIONS, useValue: { ttlMs: 5_000, maxAttempts: MAX_RETRY_ATTEMPTS } },
      ],
    }).compile();
    publisher = moduleRef.get(RetryPublisher);
    logger = await moduleRef.resolve(PinoLogger);
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  const raw = Buffer.from(JSON.stringify({ betId: 'b-1', secretAmount: '999.99' }));

  it('publishes copy to .retry with x-attempt=1 and returns undefined (ack) after confirm', async () => {
    const cause = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const err = new TransientError('Transient database error', {
      cause: new DrizzleQueryError('insert into bets', ['999.99'], cause),
    });

    const result = await publisher.handleError({
      queue: QUEUES.settled,
      eventName: 'bet.settled',
      raw,
      msg: msgWithHeaders(undefined),
      err,
      context: { betId: 'b-1', playerId: 'p-1' },
      logger,
    });

    expect(result).toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith('', retryName(QUEUES.settled), raw, {
      persistent: true,
      contentType: 'application/json',
      headers: { [ATTEMPT_HEADER]: 1 },
    });
    const log = lines.join('');
    expect(log).toContain('"errorClass":"transient"');
    expect(log).toContain('40P01');
    expect(log).not.toContain('999.99');
  });

  it('increments x-attempt from 3 to 4 on subsequent transient failure', async () => {
    const result = await publisher.handleError({
      queue: QUEUES.rollback,
      eventName: 'bet.rollback',
      raw,
      msg: msgWithHeaders({ [ATTEMPT_HEADER]: 3 }),
      err: new TransientError('Transient database error'),
      context: { betId: 'b-1' },
      logger,
    });

    expect(result).toBeUndefined();
    expect(publish).toHaveBeenCalledWith('', retryName(QUEUES.rollback), raw, {
      persistent: true,
      contentType: 'application/json',
      headers: { [ATTEMPT_HEADER]: 4 },
    });
  });

  it('returns Nack(false) without publishing when attempt reached maxAttempts (60)', async () => {
    const result = await publisher.handleError({
      queue: QUEUES.settled,
      eventName: 'bet.settled',
      raw,
      msg: msgWithHeaders({ [ATTEMPT_HEADER]: MAX_RETRY_ATTEMPTS }),
      err: new TransientError('Transient database error'),
      context: { betId: 'b-1', playerId: 'p-1' },
      logger,
    });

    expect(result).toBeInstanceOf(Nack);
    expect(result?.requeue).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    expect(lines.join('')).toContain('"errorClass":"transient"');
  });

  it('returns Nack(false) and never acks if publish to .retry rejects', async () => {
    publish.mockRejectedValueOnce(new Error('broker rejected publish'));

    const result = await publisher.handleError({
      queue: QUEUES.settled,
      eventName: 'bet.settled',
      raw,
      msg: msgWithHeaders({ [ATTEMPT_HEADER]: 1 }),
      err: new TransientError('Transient database error'),
      context: { betId: 'b-1', playerId: 'p-1' },
      logger,
    });

    expect(result).toBeInstanceOf(Nack);
    expect(result?.requeue).toBe(false);
    expect(lines.join('')).toContain('broker rejected publish');
  });

  it('returns Nack(false) without publishing on permanent error and logs errorClass="permanent"', async () => {
    const cause = Object.assign(new Error('unique violation'), { code: '23505' });
    const err = new DrizzleQueryError('insert into score_entries', ['999.99'], cause);

    const result = await publisher.handleError({
      queue: QUEUES.settled,
      eventName: 'bet.settled',
      raw,
      msg: msgWithHeaders({ [ATTEMPT_HEADER]: 0 }),
      err,
      context: { betId: 'b-1', playerId: 'p-1' },
      logger,
    });

    expect(result).toBeInstanceOf(Nack);
    expect(result?.requeue).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    const log = lines.join('');
    expect(log).toContain('"errorClass":"permanent"');
    expect(log).toContain('23505');
    expect(log).not.toContain('999.99');
  });
});
