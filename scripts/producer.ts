// Test producer: publishes bet events like the betting platform would and checks the result through the API.
// Usage: npm run producer -- normal [--count 200]
//        npm run producer -- edge
// Env: RABBITMQ_URL (default amqp://bet-producer:bet-producer@localhost:5672), API_URL (default http://localhost:3000),
//      CURRENCY_RATES for edge (default: the value in docker-compose.yml; must match the service's config).
import { randomInt, randomUUIDv7 } from 'node:crypto';
import { parseArgs } from 'node:util';
import { type ConfirmChannel, connect } from 'amqplib';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { currencyRates } from '../src/config/env.schema';
import {
  type RollbackEventPayload,
  rollbackEventSchema,
  type SettledEventPayload,
  settledEventSchema,
} from '../src/ingestion/events';
import { BETS_EXCHANGE, ROUTING_KEYS } from '../src/messaging/topology';

const RABBITMQ_URL = process.env.RABBITMQ_URL ?? 'amqp://bet-producer:bet-producer@localhost:5672';
const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const PLAYERS = 20;
const WAIT_MS = 15_000;
// Same as docker-compose.yml: the producer computes expected points with the service's rates.
const DEFAULT_RATES = '{"EUR":"1.08","GBP":"1.27","BTC":"100000","ETH":"3500","USDT":"1"}';

type Message =
  | { routingKey: typeof ROUTING_KEYS.settled; body: SettledEventPayload }
  | { routingKey: typeof ROUTING_KEYS.rollback; body: RollbackEventPayload };

const settledMessage = (body: SettledEventPayload): Message => ({
  routingKey: ROUTING_KEYS.settled,
  body,
});
const rollbackMessage = (betId: string): Message => ({
  routingKey: ROUTING_KEYS.rollback,
  body: { betId, rolledBackAt: new Date().toISOString() },
});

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

  return publishAndCheck([events.map(settledMessage)], expected);
}

/**
 * Scenario "edge": duplicates, rollback after and before settled, double rollback, every configured currency,
 * and one player with 50 bets at once. Settled and rollback use different queues, so the service sees them in
 * any order: the expected points do not depend on it (DECISIONS.md #5).
 */
async function edge(): Promise<boolean> {
  const rates = currencyRates.parse(process.env.CURRENCY_RATES ?? DEFAULT_RATES);
  const currencies = [...rates.keys()];
  const run = `run${String(Date.now())}`;
  const players = Array.from({ length: 10 }, (_, i) => `${run}-p${String(i)}`);
  const hot = `${run}-hot`;
  const expected = new Map<string, Decimal>([...players, hot].map((p) => [p, new Decimal(0)]));
  // Rollbacks that must arrive first go out a second ahead: else the busy settled queue often wins anyway.
  const early: Message[] = [];
  const messages: Message[] = [];

  let n = 0;
  const bet = (playerId: string, winAmount = randomAmount()): SettledEventPayload => ({
    betId: randomUUIDv7(),
    playerId,
    currency: currencies[n++ % currencies.length] ?? 'USD',
    stake: '10.00',
    winAmount,
    settledAt: new Date().toISOString(),
  });
  /** The bet counts once: winAmount × rate of its currency. */
  const counts = (b: SettledEventPayload): void => {
    const rate = rates.get(b.currency) ?? new Decimal(0);
    const points = new Decimal(b.winAmount).times(rate);
    expected.set(b.playerId, (expected.get(b.playerId) ?? new Decimal(0)).plus(points));
  };

  for (const playerId of players) {
    // Same bet three times, the last one with amounts written differently (DECISIONS.md #8).
    const dup = bet(playerId);
    const rewritten = { ...dup, stake: `${dup.stake}0`, winAmount: `${dup.winAmount}0` };
    messages.push(settledMessage(dup), settledMessage(dup), settledMessage(rewritten));
    counts(dup);

    const after = bet(playerId);
    messages.push(settledMessage(after), rollbackMessage(after.betId));

    const first = bet(playerId);
    early.push(rollbackMessage(first.betId));
    messages.push(settledMessage(first));

    const twice = bet(playerId);
    messages.push(
      settledMessage(twice),
      rollbackMessage(twice.betId),
      rollbackMessage(twice.betId),
    );

    const lost = bet(playerId, '0');
    messages.push(settledMessage(lost), rollbackMessage(lost.betId));

    // Published after the edge cases so the expected score is only reached once they are ahead in the queue.
    const win = bet(playerId);
    messages.push(settledMessage(win));
    counts(win);
  }
  // Parallel events of one player: the atomic add must not lose any of them (DECISIONS.md #6).
  for (let i = 0; i < 50; i++) {
    const win = bet(hot);
    messages.push(settledMessage(win));
    counts(win);
  }

  return publishAndCheck([early, messages], expected);
}

/**
 * Publishes the batches in order, a second apart, with confirms,
 * then polls the leaderboard until each player's points match.
 */
async function publishAndCheck(
  batches: Message[][],
  expected: Map<string, Decimal>,
): Promise<boolean> {
  const messages = batches.flat();
  const connection = await connect(RABBITMQ_URL);
  try {
    const channel = await connection.createConfirmChannel();
    for (const [i, batch] of batches.entries()) {
      if (i > 0) await sleep(1000);
      publishBatch(channel, batch);
      await channel.waitForConfirms();
    }
    console.log(`Published ${String(messages.length)} events for ${String(expected.size)} players`);
  } finally {
    await connection.close();
  }

  const players = [...expected.keys()];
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
    // Wait one snapshot interval so trailing duplicates and rollbacks have landed, then re-check every player.
    await sleep(1200);
    for (const playerId of players) {
      const me = await fetchMe(playerId);
      if (me?.points !== wanted(expected, playerId)) pending.add(playerId);
      await sleep(120);
    }
  }

  if (pending.size === 0) {
    console.log(`OK: points of all ${String(players.length)} players match`);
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

function publishBatch(channel: ConfirmChannel, batch: Message[]): void {
  for (const message of batch) {
    // The producer sends only what the service accepts.
    if (message.routingKey === ROUTING_KEYS.settled) settledEventSchema.parse(message.body);
    else rollbackEventSchema.parse(message.body);
    channel.publish(BETS_EXCHANGE, message.routingKey, Buffer.from(JSON.stringify(message.body)), {
      persistent: true,
      contentType: 'application/json',
    });
  }
}

const randomAmount = (): string => new Decimal(randomInt(1, 100_000)).div(100).toFixed(2);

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
  let ok: boolean;
  if (scenario === 'normal') {
    // Event count, not money: a plain number is fine here.
    ok = await normal(z.coerce.number().int().min(1).max(100_000).parse(values.count));
  } else if (scenario === 'edge') {
    ok = await edge();
  } else {
    throw new Error(`Unknown scenario "${scenario ?? ''}". Available: normal, edge`);
  }
  process.exitCode = ok ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
