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

/** DECISIONS.md #2: a bet counts when settledAt is in [startsAt, endsAt). */
export interface TournamentWindow {
  startsAt: Date;
  endsAt: Date;
}

export type SettleResult =
  | { kind: 'settled'; points: Decimal; inTournament: boolean }
  | { kind: 'duplicate'; sameContent: boolean };
