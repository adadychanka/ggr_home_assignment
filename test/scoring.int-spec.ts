import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import Decimal from 'decimal.js';
import { LoggerModule } from 'nestjs-pino';
import { Pool } from 'pg';
import { validateEnv } from '../src/config/env.schema';
import { DbModule } from '../src/db/db.module';
import { UnknownCurrencyError } from '../src/scoring/errors';
import { ScoringModule } from '../src/scoring/scoring.module';
import { ScoringService } from '../src/scoring/scoring.service';
import type { SettledBet } from '../src/scoring/types';
import { expectLedgerInvariants, type StartedPostgres, startPostgres } from './support/containers';

describe('ScoringService.settle', () => {
  let pg: StartedPostgres | undefined;
  let pool: Pool | undefined;
  let moduleRef: TestingModule | undefined;
  let seq = 0;

  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
  };
  const scoring = (): ScoringService => {
    if (!moduleRef) throw new Error('module is not started');
    return moduleRef.get(ScoringService);
  };
  const uniq = (prefix: string): string => `${prefix}-${String(++seq)}`;

  const bet = (overrides: Partial<SettledBet> = {}): SettledBet => ({
    betId: uniq('b'),
    playerId: uniq('p'),
    currency: 'EUR',
    stake: new Decimal('50'),
    winAmount: new Decimal('100'),
    settledAt: new Date('2026-12-16T10:00:00Z'),
    ...overrides,
  });

  const betRow = async (betId: string) =>
    (
      await db().query<{ points: string; rate: string | null; settled_at: Date | null }>(
        'SELECT points, rate, settled_at FROM bets WHERE bet_id = $1',
        [betId],
      )
    ).rows[0];
  const playerRow = async (playerId: string) =>
    (
      await db().query<{ points: string; updated_at: Date }>(
        'SELECT points, updated_at FROM player_scores WHERE player_id = $1',
        [playerId],
      )
    ).rows[0];
  const entryCount = async (betId: string): Promise<number> =>
    (await db().query('SELECT 1 FROM score_entries WHERE bet_id = $1', [betId])).rowCount ?? 0;

  beforeAll(async () => {
    pg = await startPostgres();
    pool = new Pool({ connectionString: pg.url });
    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = 'amqp://unused:5672';
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08","ETH":"3500"}';
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        DbModule,
        ScoringModule,
      ],
    }).compile();
    await moduleRef.init();
  });

  afterEach(async () => {
    await expectLedgerInvariants(db());
  });

  afterAll(async () => {
    await moduleRef?.close();
    await pool?.end();
    await pg?.container.stop();
  });

  it('settles a winning EUR bet: 100 × 1.08 = 108', async () => {
    const b = bet();
    const result = await scoring().settle(b);
    expect(result).toMatchObject({ kind: 'settled', inTournament: true });
    expect(result.kind === 'settled' && result.points.toFixed()).toBe('108');
    expect(await betRow(b.betId)).toMatchObject({ points: '108', rate: '1.08' });
    expect(await entryCount(b.betId)).toBe(1);
    expect((await playerRow(b.playerId))?.points).toBe('108');
  });

  it('adds points of two bets of one player', async () => {
    const playerId = uniq('p');
    await scoring().settle(bet({ playerId }));
    await scoring().settle(bet({ playerId, winAmount: new Decimal('200') }));
    expect((await playerRow(playerId))?.points).toBe('324');
  });

  it('stores a lost bet with 0 points, no entry, no player row', async () => {
    const b = bet({ winAmount: new Decimal('0') });
    expect(await scoring().settle(b)).toMatchObject({ kind: 'settled' });
    expect(await betRow(b.betId)).toMatchObject({ points: '0', rate: '1.08' });
    expect(await entryCount(b.betId)).toBe(0);
    expect(await playerRow(b.playerId)).toBeUndefined();
  });

  it('stores an out-of-window bet with 0 points and rate', async () => {
    const b = bet({ settledAt: new Date('2026-11-30T23:59:59Z') });
    expect(await scoring().settle(b)).toMatchObject({ kind: 'settled', inTournament: false });
    expect(await betRow(b.betId)).toMatchObject({ points: '0', rate: '1.08' });
    expect(await playerRow(b.playerId)).toBeUndefined();
  });

  it('treats a free bet (stake 0) as a win', async () => {
    const b = bet({ currency: 'USD', stake: new Decimal('0'), winAmount: new Decimal('50') });
    await scoring().settle(b);
    expect((await playerRow(b.playerId))?.points).toBe('50');
  });

  it('keeps 18 decimal places of ETH', async () => {
    const b = bet({ currency: 'ETH', winAmount: new Decimal('0.123456789012345678') });
    await scoring().settle(b);
    expect((await betRow(b.betId))?.points).toBe('432.098761543209873');
  });

  it('throws UnknownCurrencyError and writes nothing', async () => {
    const b = bet({ currency: 'DOGE' });
    await expect(scoring().settle(b)).rejects.toBeInstanceOf(UnknownCurrencyError);
    expect(await betRow(b.betId)).toBeUndefined();
  });

  it('ignores a duplicate with the same content written differently', async () => {
    const b = bet({ stake: new Decimal('10') });
    await scoring().settle(b);
    const again = await scoring().settle({
      ...b,
      stake: new Decimal('10.00'),
      settledAt: new Date('2026-12-16T13:00:00+03:00'),
    });
    expect(again).toEqual({ kind: 'duplicate', sameContent: true });
    expect((await playerRow(b.playerId))?.points).toBe('108');
  });

  it('flags a duplicate with different content', async () => {
    const b = bet();
    await scoring().settle(b);
    const again = await scoring().settle({ ...b, winAmount: new Decimal('999') });
    expect(again).toEqual({ kind: 'duplicate', sameContent: false });
    expect((await playerRow(b.playerId))?.points).toBe('108');
    expect(await entryCount(b.betId)).toBe(1);
  });

  it('rejects a settled on a rollback mark until iteration 2', async () => {
    const b = bet();
    await db().query('INSERT INTO bets (bet_id, rolled_back_at) VALUES ($1, now())', [b.betId]);
    await expect(scoring().settle(b)).rejects.toThrow('rollback mark');
    expect(await entryCount(b.betId)).toBe(0);
  });

  it('bumps player updated_at on a new win', async () => {
    const playerId = uniq('p');
    await scoring().settle(bet({ playerId }));
    // pg returns Date with milliseconds only: backdate instead of racing the clock.
    await db().query(
      "UPDATE player_scores SET updated_at = now() - interval '1 minute' WHERE player_id = $1",
      [playerId],
    );
    const before = (await playerRow(playerId))?.updated_at;
    await scoring().settle(bet({ playerId }));
    const after = (await playerRow(playerId))?.updated_at;
    expect(after?.getTime()).toBeGreaterThan(before?.getTime() ?? Infinity);
  });

  it('settles one betId sent 20 times in parallel exactly once', async () => {
    for (let i = 0; i < 10; i++) {
      const b = bet();
      const results = await Promise.all(Array.from({ length: 20 }, () => scoring().settle(b)));
      expect(results.filter((r) => r.kind === 'settled')).toHaveLength(1);
      expect(results.filter((r) => r.kind === 'duplicate' && r.sameContent)).toHaveLength(19);
      expect(await entryCount(b.betId)).toBe(1);
      expect((await playerRow(b.playerId))?.points).toBe('108');
    }
  });

  it('sums 50 parallel bets of one player correctly', async () => {
    for (let i = 0; i < 10; i++) {
      const playerId = uniq('p');
      await Promise.all(Array.from({ length: 50 }, () => scoring().settle(bet({ playerId }))));
      expect((await playerRow(playerId))?.points).toBe('5400');
    }
  });
});
