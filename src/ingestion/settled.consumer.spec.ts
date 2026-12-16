import { Writable } from 'node:stream';
import { Nack } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { LoggerModule } from 'nestjs-pino';
import { ScoringService } from '../scoring/scoring.service';
import { SettledConsumer } from './settled.consumer';

describe('SettledConsumer logging', () => {
  let moduleRef: TestingModule;
  let lines: string[];
  const settle = jest.fn();

  beforeEach(async () => {
    lines = [];
    const sink = new Writable({
      write(chunk: Buffer, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ pinoHttp: [{ level: 'info' }, sink] })],
      providers: [SettledConsumer, { provide: ScoringService, useValue: { settle } }],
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

  it('logs the database cause, not the event fields, when scoring fails', async () => {
    const cause = Object.assign(new Error('violates check constraint "bets_rate_check"'), {
      code: '23514',
      constraint: 'bets_rate_check',
    });
    settle.mockRejectedValueOnce(
      new DrizzleQueryError('insert into "bets"', ['b-1', 'secret-player', 'EUR', '777.77'], cause),
    );

    const result = await moduleRef.get(SettledConsumer).handle(body);

    expect(result).toBeInstanceOf(Nack);
    const log = lines.join('');
    expect(log).toContain('bets_rate_check');
    expect(log).toContain('23514');
    expect(log).not.toContain('777.77');
  });
});
