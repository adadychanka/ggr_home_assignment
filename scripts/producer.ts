// Test producer: publishes bet events like the betting platform would and checks the result through the API.
// Usage: npm run producer -- normal [--count 200]
// Env: RABBITMQ_URL (default amqp://guest:guest@localhost:5672), API_URL (default http://localhost:3000).
import { randomInt, randomUUIDv7 } from 'node:crypto';
import { parseArgs } from 'node:util';
import { connect } from 'amqplib';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { type SettledEventPayload, settledEventSchema } from '../src/ingestion/events';
import { BETS_EXCHANGE, ROUTING_KEYS } from '../src/messaging/topology';

const RABBITMQ_URL = process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';
const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const PLAYERS = 20;
const WAIT_MS = 15_000;

interface Me {
  position: number | null;
  points: string;
}

/** Scenario "normal": USD settled events for fresh players, then poll the leaderboard until points match. */
async function normal(count: number): Promise<boolean> {
  // Fresh ids per run: data left from earlier runs does not affect the check.
  const run = `run${String(Date.now())}`;
  const players = Array.from({ length: PLAYERS }, (_, i) => `${run}-p${String(i)}`);
  const expected = new Map<string, Decimal>(players.map((p) => [p, new Decimal(0)]));

  const events: SettledEventPayload[] = Array.from({ length: count }, (_, i) => {
    const playerId = players[i % PLAYERS] ?? run;
    // Every third bet is lost. Amounts are strings (DECISIONS.md #9).
    const winAmount = i % 3 === 0 ? '0' : new Decimal(randomInt(1, 100_000)).div(100).toFixed(2);
    expected.set(playerId, (expected.get(playerId) ?? new Decimal(0)).plus(winAmount));
    return {
      // DECISIONS.md #3: UUIDv7 keeps inserts at the end of the bets primary key index.
      betId: randomUUIDv7(),
      playerId,
      currency: 'USD',
      stake: '10.00',
      winAmount,
      settledAt: new Date().toISOString(),
    };
  });

  const connection = await connect(RABBITMQ_URL);
  try {
    const channel = await connection.createConfirmChannel();
    for (const event of events) {
      settledEventSchema.parse(event); // the producer sends only what the service accepts
      channel.publish(BETS_EXCHANGE, ROUTING_KEYS.settled, Buffer.from(JSON.stringify(event)), {
        persistent: true,
        contentType: 'application/json',
      });
    }
    await channel.waitForConfirms();
    console.log(
      `Published ${String(count)} bet.settled events for ${String(PLAYERS)} players (run ${run})`,
    );
  } finally {
    await connection.close();
  }

  const pending = new Set(players);
  const deadline = Date.now() + WAIT_MS;
  while (pending.size > 0 && Date.now() < deadline) {
    for (const playerId of [...pending]) {
      const me = await fetchMe(playerId);
      if (me?.points === wanted(expected, playerId)) pending.delete(playerId);
      // About 8 requests a second: stays under the per-IP limit planned in DECISIONS.md #19.
      await sleep(120);
    }
  }

  if (pending.size === 0) {
    console.log(`OK: points of all ${String(PLAYERS)} players match`);
    return true;
  }
  for (const playerId of pending) {
    const me = await fetchMe(playerId);
    console.log(
      `MISMATCH ${playerId}: expected ${wanted(expected, playerId)}, got ${me?.points ?? 'no answer'}`,
    );
  }
  return false;
}

/** Same rounding as the API (DECISIONS.md #9). */
const wanted = (expected: Map<string, Decimal>, playerId: string): string =>
  (expected.get(playerId) ?? new Decimal(0)).toFixed(2, Decimal.ROUND_DOWN);

async function fetchMe(playerId: string): Promise<Me | undefined> {
  const res = await fetch(`${API_URL}/leaderboard`, { headers: { 'X-Player-Id': playerId } });
  if (!res.ok) return undefined;
  const body: unknown = await res.json();
  if (typeof body !== 'object' || body === null || !('me' in body)) return undefined;
  const { me } = body;
  if (typeof me !== 'object' || me === null || !('points' in me) || typeof me.points !== 'string')
    return undefined;
  return {
    position: 'position' in me && typeof me.position === 'number' ? me.position : null,
    points: me.points,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { count: { type: 'string', default: '200' } },
  });
  const [scenario] = positionals;
  if (scenario !== 'normal') {
    throw new Error(`Unknown scenario "${scenario ?? ''}". Available: normal`);
  }
  // Event count, not money: a plain number is fine here.
  const count = z.coerce.number().int().min(1).max(100_000).parse(values.count);
  process.exitCode = (await normal(count)) ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
