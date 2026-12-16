import Decimal from 'decimal.js';
import { z } from 'zod';
import type { SettledBet } from '../scoring/types';
import { ID_PATTERN } from '../shared/ids';

/** DECISIONS.md #8, #19: plain decimal string, no exponent or comma, at most 40 characters. */
const amount = z
  .string()
  .max(40)
  .regex(/^\d+(\.\d+)?$/)
  .transform((s) => new Decimal(s));

const id = z.string().regex(ID_PATTERN);

/** Shared with the producer (docs/tech-stack.md). Unknown fields are dropped, not rejected (DECISIONS.md #11). */
export const settledEventSchema = z
  .object({
    betId: id,
    playerId: id,
    // DECISIONS.md #7: codes are case-insensitive, rates are keyed in upper case.
    currency: z
      .string()
      .regex(/^[A-Za-z]{3,10}$/)
      .transform((s) => s.toUpperCase()),
    stake: amount,
    winAmount: amount,
    settledAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  })
  .transform((e): SettledBet => e);

export type SettledEventPayload = z.input<typeof settledEventSchema>;

export type DecodeResult =
  { ok: true; bet: SettledBet } | { ok: false; reason: string; betId: string | undefined };

/** Parses and validates a raw message body. Never throws: a broken event goes to the DLQ (DECISIONS.md #8). */
export function decodeSettled(raw: Buffer): DecodeResult {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return { ok: false, reason: 'body is not valid JSON', betId: undefined };
  }
  const parsed = settledEventSchema.safeParse(body);
  if (parsed.success) {
    return { ok: true, bet: parsed.data };
  }
  // DECISIONS.md #19: field names and rule messages only, never the values themselves.
  const reason = parsed.error.issues
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`)
    .join('; ');
  return { ok: false, reason, betId: logBetId(body) };
}

/** betId for logs: only a string, truncated to 64 characters (DECISIONS.md #19). */
function logBetId(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('betId' in body)) return undefined;
  return typeof body.betId === 'string' ? body.betId.slice(0, 64) : undefined;
}
