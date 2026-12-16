import Decimal from 'decimal.js';
import type { TournamentWindow } from './types';

/**
 * DECISIONS.md #9: points are exact. decimal.js rounds every result to 20 significant digits by default,
 * a 40-digit amount times a rate needs more. 1000 digits covers any amount (#19) times any sane rate.
 */
const Exact = Decimal.clone({ precision: 1000 });

/** DECISIONS.md #2: a bet counts when settledAt is in [startsAt, endsAt). */
export function isInTournament(settledAt: Date, window: TournamentWindow): boolean {
  return settledAt >= window.startsAt && settledAt < window.endsAt;
}

/** Points = winAmount in USD (DECISIONS.md #1), 0 outside the tournament window (#2). No rounding. */
export function computePoints(
  winAmount: Decimal,
  rate: Decimal,
  settledAt: Date,
  window: TournamentWindow,
): Decimal {
  return isInTournament(settledAt, window) ? new Exact(winAmount).times(rate) : new Decimal(0);
}
