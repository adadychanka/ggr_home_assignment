export interface LoggedError {
  message: string;
  code?: string;
  constraint?: string;
}

/**
 * What of an error goes into a log. DECISIONS.md #19: never event data.
 * drizzle wraps a failed query as "Failed query: ...\nparams: <every event field>" and keeps the real
 * pg error in `cause`: log the innermost cause with its SQLSTATE `code` and `constraint` (docs/data-model.md).
 */
export function describeError(err: unknown): LoggedError {
  if (!(err instanceof Error)) {
    return { message: String(err) };
  }
  let inner: Error = err;
  while (inner.cause instanceof Error) {
    inner = inner.cause;
  }
  if (inner === err && 'params' in err) {
    // A wrapped query error without a cause: its message carries the params.
    return { message: 'database query failed' };
  }
  const logged: LoggedError = { message: inner.message };
  if ('code' in inner && typeof inner.code === 'string') logged.code = inner.code;
  if ('constraint' in inner && typeof inner.constraint === 'string')
    logged.constraint = inner.constraint;
  return logged;
}
