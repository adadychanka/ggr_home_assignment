import type Decimal from 'decimal.js';

/** A validated bet.settled event: amounts as Decimal (DECISIONS.md #9), currency uppercased (#7). */
export interface SettledBet {
  betId: string;
  playerId: string;
  currency: string;
  stake: Decimal;
  winAmount: Decimal;
  settledAt: Date;
}

/** A validated bet.rollback event (DECISIONS.md #5). */
export interface BetRollback {
  betId: string;
  rolledBackAt: Date;
}

/** DECISIONS.md #2: a bet counts when settledAt is in [startsAt, endsAt). */
export interface TournamentWindow {
  startsAt: Date;
  endsAt: Date;
}

export type SettleResult =
  | { kind: 'settled'; points: Decimal; inTournament: boolean }
  // DECISIONS.md #5: a rollback mark was there, stored with 0 points.
  | { kind: 'settledAfterRollback' }
  | { kind: 'duplicate'; sameContent: boolean };

export type RollbackResult =
  // DECISIONS.md #5: rollback before settled leaves a mark.
  | { kind: 'marked' }
  // DECISIONS.md #12: points are the stored bets.points, may be 0.
  | { kind: 'rolledBack'; playerId: string; points: Decimal }
  // Already rolled back or already marked.
  | { kind: 'duplicate' };
