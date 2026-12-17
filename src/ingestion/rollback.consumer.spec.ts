import { Writable } from 'node:stream';
import { Nack } from '@golevelup/nestjs-rabbitmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { LoggerModule } from 'nestjs-pino';
import { ScoringService } from '../scoring/scoring.service';
import { RollbackConsumer } from './rollback.consumer';

describe('RollbackConsumer logging', () => {
  let moduleRef: TestingModule;
  let lines: string[];
  const rollback = jest.fn();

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
      providers: [RollbackConsumer, { provide: ScoringService, useValue: { rollback } }],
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

  it('logs the database cause, not the query params, when rollback fails', async () => {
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
    const log = lines.join('');
    expect(log).toContain('player_scores_points_check');
    expect(log).toContain('23514');
    expect(log).not.toContain('secret-param-777');
    expect(log).not.toContain('sensitive-777');
  });
});
