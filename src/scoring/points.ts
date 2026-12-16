import Decimal from 'decimal.js';
import type { TournamentWindow } from './types';

/**
 * Points = winAmount in USD (DECISIONS.md #1), 0 outside the tournament window (#2).
 * Exact, no rounding: the API rounds down only for display (#9).
 */
export function computePoints(
  winAmount: Decimal,
  rate: Decimal,
  settledAt: Date,
  window: TournamentWindow,
): Decimal {
  const inTournament = settledAt >= window.startsAt && settledAt < window.endsAt;
  return inTournament ? winAmount.times(rate) : new Decimal(0);
}
