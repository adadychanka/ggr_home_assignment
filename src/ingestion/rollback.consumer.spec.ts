import { Writable } from 'node:stream';
import { AmqpConnection, Nack } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { LoggerModule } from 'nestjs-pino';
import { MAX_RETRY_ATTEMPTS, QUEUES, RETRY_OPTIONS, retryName } from '../messaging/topology';
import { TransientError } from '../scoring/errors';
import { ScoringService } from '../scoring/scoring.service';
import { RetryPublisher } from './retry';
import { RollbackConsumer } from './rollback.consumer';

describe('RollbackConsumer error handling and logging', () => {
  let moduleRef: TestingModule;
  let lines: string[];
  const rollback = jest.fn();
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
        RollbackConsumer,
        RetryPublisher,
        { provide: ScoringService, useValue: { rollback } },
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
      rolledBackAt: '2026-12-16T12:00:00Z',
      extraSecret: 'sensitive-777',
    }),
  );

  it('logs the database cause, not the query params, on permanent rollback failure', async () => {
    const cause = Object.assign(
      new Error('violates check constraint "player_scores_points_check"'),
      {
        code: '23514',
        constraint: 'player_scores_points_check',
      },
    );
    rollback.mockRejectedValueOnce(
      new DrizzleQueryError('update "player_scores"', ['secret-param-777', 'b-1'], cause),
    );

    const result = await moduleRef.get(RollbackConsumer).handle(body);

    expect(result).toBeInstanceOf(Nack);
    expect(publish).not.toHaveBeenCalled();
    const log = lines.join('');
    expect(log).toContain('"errorClass":"permanent"');
    expect(log).toContain('player_scores_points_check');
    expect(log).toContain('23514');
    expect(log).not.toContain('secret-param-777');
    expect(log).not.toContain('sensitive-777');
  });

  it('schedules a retry and acks on TransientError', async () => {
    const cause = Object.assign(new Error('query canceled'), { code: '57014' });
    rollback.mockRejectedValueOnce(new TransientError('Transient database error', { cause }));

    const result = await moduleRef.get(RollbackConsumer).handle(body);

    expect(result).toBeUndefined();
    expect(publish).toHaveBeenCalledWith('', retryName(QUEUES.rollback), body, {
      persistent: true,
      contentType: undefined,
      headers: { 'x-attempt': 1 },
    });
    const log = lines.join('');
    expect(log).toContain('"errorClass":"transient"');
    expect(log).toContain('57014');
    expect(log).not.toContain('sensitive-777');
  });
});
