import Decimal from 'decimal.js';
import { z } from 'zod';
import { CURRENCY_CODE_PATTERN } from '../shared/currency';

/** Plain positive decimal, no exponent or comma: "1.08", "100000". See DECISIONS.md #8. */
const DECIMAL_RE = /^\d+(\.\d+)?$/;

/** Shared with the producer, which must compute points with the service's rates. */
export const currencyRates = z
  .string()
  .transform((raw, ctx) => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be a JSON object' });
      return z.NEVER;
    }
  })
  .pipe(z.record(z.string(), z.string()))
  .transform((rates, ctx) => {
    const result = new Map<string, Decimal>();
    for (const [rawCode, rawRate] of Object.entries(rates)) {
      // DECISIONS.md #7: a code that events can never carry is a typo, not a rate.
      if (!CURRENCY_CODE_PATTERN.test(rawCode)) {
        ctx.addIssue({
          code: 'custom',
          message: `currency code "${rawCode}" must be 3-10 letters`,
        });
        continue;
      }
      const code = rawCode.toUpperCase();
      if (result.has(code)) {
        // "eur" and "EUR" are one currency: refuse to pick one of two rates silently.
        ctx.addIssue({ code: 'custom', message: `currency ${code} is set more than once` });
        continue;
      }
      if (code === 'USD') {
        ctx.addIssue({ code: 'custom', message: 'USD is always 1, do not set it' });
        continue;
      }
      if (!DECIMAL_RE.test(rawRate) || new Decimal(rawRate).lte(0)) {
        ctx.addIssue({ code: 'custom', message: `rate for ${code} must be a positive decimal` });
        continue;
      }
      result.set(code, new Decimal(rawRate));
    }
    result.set('USD', new Decimal(1));
    return result;
  });

export const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    DATABASE_URL: z.url(),
    RABBITMQ_URL: z.url(),
    TOURNAMENT_STARTS_AT: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
    TOURNAMENT_ENDS_AT: z.iso.datetime({ offset: true }).transform((s) => new Date(s)),
    CURRENCY_RATES: currencyRates,
  })
  .refine((env) => env.TOURNAMENT_STARTS_AT < env.TOURNAMENT_ENDS_AT, {
    error: 'TOURNAMENT_STARTS_AT must be before TOURNAMENT_ENDS_AT',
    path: ['TOURNAMENT_ENDS_AT'],
  });

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule: fail fast on bad config (DECISIONS.md #2, #7). */
export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid config:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
