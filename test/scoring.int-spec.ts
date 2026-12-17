import { createServer } from 'node:net';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import Decimal from 'decimal.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { LoggerModule } from 'nestjs-pino';
import { Pool } from 'pg';
import { validateEnv } from '../src/config/env.schema';
import { DB, DbModule } from '../src/db/db.module';
import * as schema from '../src/db/schema';
import { TransientError, UnknownCurrencyError } from '../src/scoring/errors';
import { ScoringModule } from '../src/scoring/scoring.module';
import { ScoringService } from '../src/scoring/scoring.service';
import type { RollbackResult, SettledBet } from '../src/scoring/types';
import { describeError } from '../src/shared/log-error';
import { expectLedgerInvariants, type StartedPostgres, startPostgres } from './support/containers';

describe('ScoringService', () => {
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

  const entries = async (betId: string) =>
    (
      await db().query<{ kind: string; points: string }>(
        'SELECT kind, points FROM score_entries WHERE bet_id = $1 ORDER BY id',
        [betId],
      )
    ).rows;
  const fullBetRow = async (betId: string) =>
    (
      await db().query<{
        player_id: string | null;
        currency: string | null;
        stake: string | null;
        win_amount: string | null;
        rate: string | null;
        points: string;
        settled_at: Date | null;
        rolled_back_at: Date | null;
        updated_at: Date;
      }>('SELECT * FROM bets WHERE bet_id = $1', [betId])
    ).rows[0];
  const rolledBackAt = new Date('2026-12-16T12:00:00Z');
  const rollback = (betId: string, at = rolledBackAt): Promise<RollbackResult> =>
    scoring().rollback({ betId, rolledBackAt: at });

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
  describe('rollback', () => {
    it('rolls back a settled bet: −108 entry, player back to 0', async () => {
      const b = bet();
      await scoring().settle(b);
      const result = await rollback(b.betId);
      expect(result).toMatchObject({ kind: 'rolledBack', playerId: b.playerId });
      expect(result.kind === 'rolledBack' && result.points.toFixed()).toBe('108');
      expect(await entries(b.betId)).toEqual([
        { kind: 'settle', points: '108' },
        { kind: 'rollback', points: '-108' },
      ]);
      expect((await fullBetRow(b.betId))?.rolled_back_at?.toISOString()).toBe(
        rolledBackAt.toISOString(),
      );
      expect((await playerRow(b.playerId))?.points).toBe('0');
    });

    it('keeps other bets of the player', async () => {
      const playerId = uniq('p');
      const first = bet({ playerId });
      await scoring().settle(first);
      await scoring().settle(bet({ playerId, winAmount: new Decimal('200') }));
      await rollback(first.betId);
      expect((await playerRow(playerId))?.points).toBe('216');
    });

    it('subtracts stored points after the rate changed', async () => {
      const b = bet();
      await scoring().settle(b);
      // DECISIONS.md #12: config changed to EUR = 1.10 and the service restarted.
      const previous = process.env.CURRENCY_RATES;
      let restarted: TestingModule;
      process.env.CURRENCY_RATES = '{"EUR":"1.10"}';
      try {
        restarted = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
            LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
            DbModule,
            ScoringModule,
          ],
        }).compile();
      } finally {
        process.env.CURRENCY_RATES = previous;
      }
      try {
        await restarted.init();
        const other = bet();
        await restarted.get(ScoringService).settle(other);
        // Guard: the restarted service really uses the new rate.
        expect((await betRow(other.betId))?.rate).toBe('1.1');
        await restarted.get(ScoringService).rollback({ betId: b.betId, rolledBackAt });
      } finally {
        await restarted.close();
      }
      expect(await entries(b.betId)).toEqual([
        { kind: 'settle', points: '108' },
        { kind: 'rollback', points: '-108' },
      ]);
      expect((await playerRow(b.playerId))?.points).toBe('0');
    });

    it('rolls back a lost bet without an entry or a player row', async () => {
      const b = bet({ winAmount: new Decimal('0') });
      await scoring().settle(b);
      const result = await rollback(b.betId);
      expect(result).toMatchObject({ kind: 'rolledBack' });
      expect(result.kind === 'rolledBack' && result.points.toFixed()).toBe('0');
      expect(await entries(b.betId)).toEqual([]);
      expect(await playerRow(b.playerId)).toBeUndefined();
      expect((await fullBetRow(b.betId))?.rolled_back_at).not.toBeNull();
    });

    it('rolls back an out-of-window bet without an entry', async () => {
      const b = bet({ settledAt: new Date('2027-02-01T00:00:00Z') });
      await scoring().settle(b);
      expect(await rollback(b.betId)).toMatchObject({ kind: 'rolledBack' });
      expect(await entries(b.betId)).toEqual([]);
      expect(await playerRow(b.playerId)).toBeUndefined();
    });

    it('leaves a mark when rollback comes first', async () => {
      const betId = uniq('b');
      expect(await rollback(betId)).toEqual({ kind: 'marked' });
      expect(await fullBetRow(betId)).toMatchObject({
        player_id: null,
        rate: null,
        settled_at: null,
        points: '0',
        rolled_back_at: rolledBackAt,
      });
    });

    it('settles on a mark with 0 points and every settlement field', async () => {
      const b = bet();
      await rollback(b.betId);
      expect(await scoring().settle(b)).toEqual({ kind: 'settledAfterRollback' });
      expect(await fullBetRow(b.betId)).toMatchObject({
        player_id: b.playerId,
        currency: 'EUR',
        stake: '50',
        win_amount: '100',
        rate: '1.08',
        points: '0',
        settled_at: b.settledAt,
        rolled_back_at: rolledBackAt,
      });
      expect(await entries(b.betId)).toEqual([]);
      expect(await playerRow(b.playerId)).toBeUndefined();
    });

    it('keeps the mark when a late settled has an unknown currency', async () => {
      const b = bet({ currency: 'DOGE' });
      await rollback(b.betId);
      await expect(scoring().settle(b)).rejects.toBeInstanceOf(UnknownCurrencyError);
      expect(await fullBetRow(b.betId)).toMatchObject({ settled_at: null, rate: null });
    });

    it('ignores a second rollback of a settled bet', async () => {
      const b = bet();
      await scoring().settle(b);
      await rollback(b.betId);
      expect(await rollback(b.betId, new Date('2026-12-16T13:00:00Z'))).toEqual({
        kind: 'duplicate',
      });
      expect(await entries(b.betId)).toHaveLength(2);
      expect((await playerRow(b.playerId))?.points).toBe('0');
      expect((await fullBetRow(b.betId))?.rolled_back_at).toEqual(rolledBackAt);
    });

    it('ignores a second rollback on a mark', async () => {
      const betId = uniq('b');
      await rollback(betId);
      expect(await rollback(betId)).toEqual({ kind: 'duplicate' });
    });

    it('treats a settled after rollback as a duplicate', async () => {
      const b = bet();
      await scoring().settle(b);
      await rollback(b.betId);
      expect(await scoring().settle(b)).toEqual({ kind: 'duplicate', sameContent: true });
      expect((await playerRow(b.playerId))?.points).toBe('0');
    });

    it('treats a second settled after a mark as a duplicate', async () => {
      const b = bet();
      await rollback(b.betId);
      expect(await scoring().settle(b)).toEqual({ kind: 'settledAfterRollback' });
      expect(await scoring().settle(b)).toEqual({ kind: 'duplicate', sameContent: true });
      expect(await entries(b.betId)).toEqual([]);
      expect(await playerRow(b.playerId)).toBeUndefined();
    });

    it('bumps bets.updated_at on rollback and on settled after a mark', async () => {
      const settledFirst = bet();
      await scoring().settle(settledFirst);
      await db().query(
        "UPDATE bets SET updated_at = now() - interval '1 minute' WHERE bet_id = $1",
        [settledFirst.betId],
      );
      const beforeRollback = (await fullBetRow(settledFirst.betId))?.updated_at;
      await rollback(settledFirst.betId);
      const afterRollback = (await fullBetRow(settledFirst.betId))?.updated_at;
      expect(afterRollback?.getTime()).toBeGreaterThan(beforeRollback?.getTime() ?? Infinity);

      const markFirst = bet();
      await rollback(markFirst.betId);
      await db().query(
        "UPDATE bets SET updated_at = now() - interval '1 minute' WHERE bet_id = $1",
        [markFirst.betId],
      );
      const beforeSettle = (await fullBetRow(markFirst.betId))?.updated_at;
      await scoring().settle(markFirst);
      const afterSettle = (await fullBetRow(markFirst.betId))?.updated_at;
      expect(afterSettle?.getTime()).toBeGreaterThan(beforeSettle?.getTime() ?? Infinity);
    });

    it('bumps player updated_at on rollback', async () => {
      const playerId = uniq('p');
      const first = bet({ playerId });
      await scoring().settle(first);
      await scoring().settle(bet({ playerId }));
      await db().query(
        "UPDATE player_scores SET updated_at = now() - interval '1 minute' WHERE player_id = $1",
        [playerId],
      );
      const before = (await playerRow(playerId))?.updated_at;
      await rollback(first.betId);
      const after = (await playerRow(playerId))?.updated_at;
      expect(after?.getTime()).toBeGreaterThan(before?.getTime() ?? Infinity);
    });

    it('ends at 0 when settled and rollback of one bet race', async () => {
      for (let i = 0; i < 10; i++) {
        const b = bet();
        // Interleaved and alternating who starts first so both commit orders are exercised.
        const results = await Promise.all(
          Array.from({ length: 20 }, (_, n) =>
            (n + i) % 2 === 0 ? scoring().settle(b) : rollback(b.betId),
          ),
        );
        const count = (kind: string): number => results.filter((r) => r.kind === kind).length;
        const settleWon =
          count('settled') === 1 &&
          count('rolledBack') === 1 &&
          count('marked') === 0 &&
          count('settledAfterRollback') === 0;
        const markWon =
          count('marked') === 1 &&
          count('settledAfterRollback') === 1 &&
          count('settled') === 0 &&
          count('rolledBack') === 0;
        expect(settleWon || markWon).toBe(true);
        expect(count('duplicate')).toBe(18);
        const row = await fullBetRow(b.betId);
        expect(row?.settled_at).not.toBeNull();
        expect(row?.rolled_back_at).not.toBeNull();
        const kinds = (await entries(b.betId)).map((e) => e.kind);
        expect(kinds).toEqual(settleWon ? ['settle', 'rollback'] : []);
        expect((await playerRow(b.playerId))?.points ?? '0').toBe('0');
      }
    });

    it('subtracts once for 20 parallel rollbacks', async () => {
      for (let i = 0; i < 10; i++) {
        const b = bet();
        await scoring().settle(b);
        const results = await Promise.all(Array.from({ length: 20 }, () => rollback(b.betId)));
        expect(results.filter((r) => r.kind === 'rolledBack')).toHaveLength(1);
        expect(results.filter((r) => r.kind === 'duplicate')).toHaveLength(19);
        expect((await entries(b.betId)).filter((e) => e.kind === 'rollback')).toHaveLength(1);
        expect((await playerRow(b.playerId))?.points).toBe('0');
      }
    });
  });

  describe('error classification (DECISIONS.md #20)', () => {
    /** Creates a ScoringService backed by a custom Pool so timeouts or dead endpoints are isolated. */
    async function scoringWithPool(customPool: Pool): Promise<{
      service: ScoringService;
      close: () => Promise<void>;
    }> {
      const mod = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
          LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        ],
        providers: [ScoringService, { provide: DB, useValue: drizzle(customPool, { schema }) }],
      }).compile();
      return { service: mod.get(ScoringService), close: () => mod.close() };
    }

    it('wraps Postgres statement_timeout (57014) as TransientError in settle and rollback', async () => {
      const b = bet();
      await scoring().settle(b);

      const shortPool = new Pool({ connectionString: pg?.url, statement_timeout: 50 });
      const isolated = await scoringWithPool(shortPool);
      const lockClient = await db().connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query('SELECT 1 FROM bets WHERE bet_id = $1 FOR UPDATE', [b.betId]);

        const settleErr: unknown = await isolated.service.settle(b).catch((e: unknown) => e);
        expect(settleErr).toBeInstanceOf(TransientError);
        expect(describeError(settleErr)).toMatchObject({ code: '57014' });

        const rollbackErr: unknown = await isolated.service
          .rollback({ betId: b.betId, rolledBackAt })
          .catch((e: unknown) => e);
        expect(rollbackErr).toBeInstanceOf(TransientError);
        expect(describeError(rollbackErr)).toMatchObject({ code: '57014' });
      } finally {
        await lockClient.query('ROLLBACK').catch(() => undefined);
        lockClient.release();
        await isolated.close();
        await shortPool.end();
      }
    });

    it('wraps unreachable Postgres (ECONNREFUSED / AggregateError) as TransientError', async () => {
      // Reserve an ephemeral port and immediately close it so connections reliably fail with ECONNREFUSED.
      const closedPort = await new Promise<number>((resolve, reject) => {
        const srv = createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          if (addr === null || typeof addr === 'string') {
            srv.close();
            reject(new Error('unexpected address'));
            return;
          }
          const { port } = addr;
          srv.close(() => {
            resolve(port);
          });
        });
      });

      const deadPool = new Pool({
        connectionString: `postgres://postgres:postgres@localhost:${String(closedPort)}/postgres`,
        connectionTimeoutMillis: 1000,
      });
      const isolated = await scoringWithPool(deadPool);
      try {
        await expect(isolated.service.settle(bet())).rejects.toBeInstanceOf(TransientError);
      } finally {
        await isolated.close();
        await deadPool.end();
      }
    });

    it('does not wrap permanent Postgres check violations (23514) as TransientError', async () => {
      const err: unknown = await scoring()
        .settle(bet({ winAmount: new Decimal('-1') }))
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(TransientError);
      expect(describeError(err)).toMatchObject({ code: '23514', constraint: 'bets_points_check' });
    });
  });
});
