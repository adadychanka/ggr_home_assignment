/** DECISIONS.md #7: no rate for the currency, the event goes to the DLQ. */
export class UnknownCurrencyError extends Error {
  override readonly name = 'UnknownCurrencyError';

  constructor(readonly currency: string) {
    super(`No rate for currency ${currency}`);
  }
}

/** DECISIONS.md #20: transient database or connection failure; ingestion schedules a retry. */
export class TransientError extends Error {
  override readonly name = 'TransientError';
}

// DECISIONS.md #20: transaction conflicts, statement timeout, server shutdown/restart.
const TRANSIENT_SQLSTATES = new Set(['40001', '40P01', '57014', '57P01', '57P02', '57P03']);

// DECISIONS.md #20: PostgreSQL SQLSTATE classes 08 (connection exception) and 53 (insufficient resources).
const TRANSIENT_SQLSTATE_CLASSES = ['08', '53'] as const;

// Node socket / DNS errors when Postgres is unreachable or drops the connection.
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ECONNABORTED',
  'EAI_AGAIN',
]);

// node-postgres / pg-pool errors thrown without a SQLSTATE or syscall code.
const TRANSIENT_PG_MESSAGES = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'Client has encountered a connection error',
] as const;

function isTransientCode(code: string): boolean {
  if (TRANSIENT_SQLSTATES.has(code) || TRANSIENT_NETWORK_CODES.has(code)) {
    return true;
  }
  return TRANSIENT_SQLSTATE_CLASSES.some((prefix) => code.startsWith(prefix));
}

function checkError(err: unknown, visited: Set<unknown>): boolean {
  if (typeof err !== 'object' || err === null || visited.has(err)) {
    return false;
  }
  visited.add(err);

  if ('code' in err && typeof err.code === 'string' && isTransientCode(err.code)) {
    return true;
  }
  if (
    err instanceof Error &&
    TRANSIENT_PG_MESSAGES.some((fragment) => err.message.includes(fragment))
  ) {
    return true;
  }
  if (err instanceof AggregateError && err.errors.some((inner) => checkError(inner, visited))) {
    return true;
  }
  if ('cause' in err && err.cause !== undefined && checkError(err.cause, visited)) {
    return true;
  }
  return false;
}

/** DECISIONS.md #20: only connection, transaction conflict and overload/restart errors are retried. */
export function isTransientDbError(err: unknown): boolean {
  return checkError(err, new Set());
}
