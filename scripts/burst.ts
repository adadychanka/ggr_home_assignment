import { randomInt, randomUUIDv7 } from 'node:crypto';
import Decimal from 'decimal.js';
import type { SettledEventPayload } from '../src/ingestion/events';

export const DEFAULT_BURST_COUNT = 5_000;
export const DEFAULT_BURST_PLAYERS = 100;

// Match src/scoring/points.ts precision so expected totals are exact for any rate (DECISIONS.md #9).
const Exact = Decimal.clone({ precision: 1000 });

export interface BurstOptions {
  count: number;
  players: number;
  rates: ReadonlyMap<string, Decimal>;
  run?: string;
  settledAt?: string;
}

export interface BurstPlan {
  events: SettledEventPayload[];
  expected: Map<string, Decimal>;
}

/**
 * Generates a burst of settled bets across fresh players and all configured currencies (DECISIONS.md #3).
 * Uses UUIDv7 betIds so Postgres primary-key inserts stay sequential at the end of the index.
 */
export function buildBurst(options: BurstOptions): BurstPlan {
  const { count, players: playerCount, rates } = options;
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('count must be a positive integer');
  }
  if (!Number.isInteger(playerCount) || playerCount < 1) {
    throw new Error('players must be a positive integer');
  }
  const currencies = [...rates.keys()];
  if (currencies.length === 0) {
    throw new Error('rates must not be empty');
  }

  const run = options.run ?? `burst${String(Date.now())}`;
  const settledAt = options.settledAt ?? new Date().toISOString();
  const players = Array.from({ length: playerCount }, (_, i) => `${run}-p${String(i)}`);
  const expected = new Map<string, Decimal>(players.map((p) => [p, new Exact(0)]));

  const events: SettledEventPayload[] = Array.from({ length: count }, (_, i) => {
    const playerId = players[i % playerCount] ?? run;
    const currency = currencies[i % currencies.length] ?? 'USD';
    const rate = rates.get(currency) ?? new Exact(0);
    // Every third bet is lost. Amounts are decimal strings (DECISIONS.md #9).
    const winAmount = i % 3 === 0 ? '0' : new Decimal(randomInt(1, 100_000)).div(100).toFixed(2);
    const points = new Exact(winAmount).times(rate);
    expected.set(playerId, (expected.get(playerId) ?? new Exact(0)).plus(points));
    return {
      betId: randomUUIDv7(),
      playerId,
      currency,
      stake: '10.00',
      winAmount,
      settledAt,
    };
  });

  return { events, expected };
}
