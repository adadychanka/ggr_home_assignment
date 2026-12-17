import { Writable } from 'node:stream';
import { AmqpConnection, Nack } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { LoggerModule } from 'nestjs-pino';
import { MAX_RETRY_ATTEMPTS, QUEUES, RETRY_OPTIONS, retryName } from '../messaging/topology';
import { TransientError } from '../scoring/errors';
import { ScoringService } from '../scoring/scoring.service';
import { RetryPublisher } from './retry';
import { SettledConsumer } from './settled.consumer';

describe('SettledConsumer error handling and logging', () => {
  let moduleRef: TestingModule;
  let lines: string[];
  const settle = jest.fn();
  const publish = jest.fn();

  beforeEach(async () => {
    lines = [];
    publish.mockReset().mockResolvedValue(true);
    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [{ level: 'info' }, sink] })],
      providers: [
        SettledConsumer,
        RetryPublisher,
        { provide: ScoringService, useValue: { settle } },
        { provide: AmqpConnection, useValue: { publish } },
        { provide: RETRY_OPTIONS, useValue: { ttlMs: 5_000, maxAttempts: MAX_RETRY_ATTEMPTS } },
      ],
    }).compile();
  });

  afterEach(async () => {
    await moduleRef.close();
  });

  const body = Buffer.from(
    JSON.stringify({
      betId: 'b-1',
      playerId: 'secret-player',
      currency: 'EUR',
      stake: '777.77',
      winAmount: '100',
      settledAt: '2026-12-16T10:00:00Z',
    }),
  );

  it('logs the database cause, not the event fields, on permanent failure', async () => {
    const cause = Object.assign(new Error('violates check constraint "bets_rate_check"'), {
      code: '23514',
      constraint: 'bets_rate_check',
    });
    settle.mockRejectedValueOnce(
      new DrizzleQueryError('insert into "bets"', ['b-1', 'secret-player', 'EUR', '777.77'], cause),
    );

    const result = await moduleRef.get(SettledConsumer).handle(body);

    expect(result).toBeInstanceOf(Nack);
    expect(publish).not.toHaveBeenCalled();
    const log = lines.join('');
    expect(log).toContain('"errorClass":"permanent"');
    expect(log).toContain('bets_rate_check');
    expect(log).toContain('23514');
    expect(log).not.toContain('777.77');
  });

  it('schedules a retry and acks on TransientError', async () => {
    const cause = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    settle.mockRejectedValueOnce(new TransientError('Transient database error', { cause }));

    const result = await moduleRef.get(SettledConsumer).handle(body);

    expect(result).toBeUndefined();
    expect(publish).toHaveBeenCalledWith('', retryName(QUEUES.settled), body, {
      persistent: true,
      contentType: undefined,
      headers: { 'x-attempt': 1 },
    });
    const log = lines.join('');
    expect(log).toContain('"errorClass":"transient"');
    expect(log).toContain('40P01');
    expect(log).not.toContain('777.77');
  });
});
