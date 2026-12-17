import Decimal from 'decimal.js';
import { z } from 'zod';
import type { BetRollback, SettledBet } from '../scoring/types';
import { CURRENCY_CODE_PATTERN } from '../shared/currency';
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
      .regex(CURRENCY_CODE_PATTERN)
      .transform((s) => s.toUpperCase()),
    stake: amount,
    winAmount: amount,
    settledAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  })
  .transform((e): SettledBet => e);

export type SettledEventPayload = z.input<typeof settledEventSchema>;

/** DECISIONS.md #5: rollback carries only betId and rolledBackAt. Unknown fields are dropped (#11). */
export const rollbackEventSchema = z
  .object({
    betId: id,
    rolledBackAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
  })
  .transform((e): BetRollback => e);

export type RollbackEventPayload = z.input<typeof rollbackEventSchema>;

export type DecodeResult<T> =
  { ok: true; bet: T } | { ok: false; reason: string; betId: string | undefined };

/** Parses and validates a raw bet.settled body. Never throws: a broken event goes to the DLQ (DECISIONS.md #8). */
export function decodeSettled(raw: Buffer): DecodeResult<SettledBet> {
  return decode(settledEventSchema, raw);
}

/** Parses and validates a raw bet.rollback body. Never throws (DECISIONS.md #8). */
export function decodeRollback(raw: Buffer): DecodeResult<BetRollback> {
  return decode(rollbackEventSchema, raw);
}

function decode<T>(schema: z.ZodType<T>, raw: Buffer): DecodeResult<T> {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return { ok: false, reason: 'body is not valid JSON', betId: undefined };
  }
  const parsed = schema.safeParse(body);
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
