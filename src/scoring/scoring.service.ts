import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Decimal from 'decimal.js';
import { eq, sql } from 'drizzle-orm';
import type { Env } from '../config/env.schema';
import { DB, type Db } from '../db/db.module';
import { bets, playerScores, scoreEntries } from '../db/schema';
import { isTransientDbError, TransientError, UnknownCurrencyError } from './errors';
import { computePoints, isInTournament } from './points';
import type {
  BetRollback,
  RollbackResult,
  SettledBet,
  SettleResult,
  TournamentWindow,
} from './types';

type BetRow = typeof bets.$inferSelect;
type DbTransaction = Parameters<Parameters<Db['transaction']>[0]>[0];

@Injectable()
export class ScoringService {
  private readonly rates: Map<string, Decimal>;
  private readonly window: TournamentWindow;

  constructor(
    @Inject(DB) private readonly db: Db,
    config: ConfigService<Env, true>,
  ) {
    this.rates = config.get('CURRENCY_RATES', { infer: true });
    this.window = {
      startsAt: config.get('TOURNAMENT_STARTS_AT', { infer: true }),
      endsAt: config.get('TOURNAMENT_ENDS_AT', { infer: true }),
    };
  }

  /** docs/tech-design.md §6 "bet.settled": bets, score_entries and player_scores in one transaction. */
  async settle(bet: SettledBet): Promise<SettleResult> {
    const rate = this.rates.get(bet.currency);
    if (!rate) {
      // DECISIONS.md #7: checked before the transaction, nothing is stored.
      throw new UnknownCurrencyError(bet.currency);
    }
    const inTournament = isInTournament(bet.settledAt, this.window);
    const points = computePoints(bet.winAmount, rate, bet.settledAt, this.window);

    return this.runTransaction(async (tx): Promise<SettleResult> => {
      // DECISIONS.md #4: betId is the idempotency key. A concurrent insert of the same betId waits here.
      const inserted = await tx
        .insert(bets)
        .values({
          betId: bet.betId,
          playerId: bet.playerId,
          currency: bet.currency,
          // toFixed(): plain notation, never "1e-7".
          stake: bet.stake.toFixed(),
          winAmount: bet.winAmount.toFixed(),
          // DECISIONS.md #12: rate and points are stored, rollback reuses them.
          rate: rate.toFixed(),
          points: points.toFixed(),
          settledAt: bet.settledAt,
        })
        .onConflictDoNothing({ target: bets.betId })
        .returning({ betId: bets.betId });

      if (inserted.length > 0) {
        // DECISIONS.md #13, #15: only non-zero points produce an entry and a player row.
        if (points.gt(0)) {
          await tx.insert(scoreEntries).values({
            betId: bet.betId,
            playerId: bet.playerId,
            kind: 'settle',
            points: points.toFixed(),
          });
          // DECISIONS.md #6: atomic add, updated_at set explicitly (the default only applies on insert).
          await tx
            .insert(playerScores)
            .values({ playerId: bet.playerId, points: points.toFixed() })
            .onConflictDoUpdate({
              target: playerScores.playerId,
              set: { points: sql`${playerScores.points} + excluded.points`, updatedAt: sql`now()` },
            });
        }
        return { kind: 'settled', points, inTournament };
      }

      const [existing] = await tx
        .select()
        .from(bets)
        .where(eq(bets.betId, bet.betId))
        .for('update');
      if (!existing) {
        throw new Error('bet row vanished after an insert conflict');
      }
      if (existing.settledAt === null) {
        // DECISIONS.md #5: a rollback came first. Fill in every settlement field, rate included, with 0 points.
        await tx
          .update(bets)
          .set({
            playerId: bet.playerId,
            currency: bet.currency,
            stake: bet.stake.toFixed(),
            winAmount: bet.winAmount.toFixed(),
            rate: rate.toFixed(),
            points: '0',
            settledAt: bet.settledAt,
            updatedAt: sql`now()`,
          })
          .where(eq(bets.betId, bet.betId));
        return { kind: 'settledAfterRollback' };
      }
      return { kind: 'duplicate', sameContent: sameSettlement(existing, bet) };
    });
  }

  /** docs/tech-design.md §6 "bet.rollback": one transaction on the same bets row as settle (DECISIONS.md #5). */
  async rollback(event: BetRollback): Promise<RollbackResult> {
    return this.runTransaction(async (tx): Promise<RollbackResult> => {
      // DECISIONS.md #5: no bet yet, leave a mark. A concurrent settle of this betId waits here.
      const inserted = await tx
        .insert(bets)
        .values({ betId: event.betId, rolledBackAt: event.rolledBackAt })
        .onConflictDoNothing({ target: bets.betId })
        .returning({ betId: bets.betId });
      if (inserted.length > 0) {
        return { kind: 'marked' };
      }

      const [existing] = await tx
        .select()
        .from(bets)
        .where(eq(bets.betId, event.betId))
        .for('update');
      if (!existing) {
        throw new Error('bet row vanished after an insert conflict');
      }
      if (existing.rolledBackAt !== null) {
        // DECISIONS.md #5: already rolled back or marked, whatever rolledBackAt says.
        return { kind: 'duplicate' };
      }
      if (existing.playerId === null) {
        throw new Error('settled bet has no player');
      }

      await tx
        .update(bets)
        .set({ rolledBackAt: event.rolledBackAt, updatedAt: sql`now()` })
        .where(eq(bets.betId, event.betId));

      // DECISIONS.md #12: subtract the stored points, never recompute with the current rate.
      const points = new Decimal(existing.points);
      if (points.gt(0)) {
        // DECISIONS.md #15: a new negative entry, the settle entry stays as it is.
        await tx.insert(scoreEntries).values({
          betId: event.betId,
          playerId: existing.playerId,
          kind: 'rollback',
          points: points.neg().toFixed(),
        });
        // DECISIONS.md #6: atomic subtract, updated_at set explicitly.
        const updated = await tx
          .update(playerScores)
          .set({ points: sql`${playerScores.points} - ${points.toFixed()}`, updatedAt: sql`now()` })
          .where(eq(playerScores.playerId, existing.playerId))
          .returning({ playerId: playerScores.playerId });
        if (updated.length !== 1) {
          // The settle entry created this row in the same transaction: a missing row is a bug.
          throw new Error('player row missing for a settled bet');
        }
      }
      return { kind: 'rolledBack', playerId: existing.playerId, points };
    });
  }

  /** DECISIONS.md #20: scoring classifies database errors so ingestion never inspects SQLSTATE. */
  private async runTransaction<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction(fn);
    } catch (err) {
      if (isTransientDbError(err)) {
        throw new TransientError('Transient database error', { cause: err });
      }
      throw err;
    }
  }
}

/** DECISIONS.md #8: compare by value, "1.5" equals "1.50", one instant in different offsets is equal. */
function sameSettlement(row: BetRow, bet: SettledBet): boolean {
  return (
    row.playerId === bet.playerId &&
    row.currency === bet.currency &&
    row.stake !== null &&
    new Decimal(row.stake).eq(bet.stake) &&
    row.winAmount !== null &&
    new Decimal(row.winAmount).eq(bet.winAmount) &&
    row.settledAt?.getTime() === bet.settledAt.getTime()
  );
}
