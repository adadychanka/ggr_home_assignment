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
function describeInner(err: unknown, visited: Set<unknown>): LoggedError {
  if (!(err instanceof Error)) {
    return { message: String(err) };
  }
  if (visited.has(err)) {
    return { message: err.message };
  }
  let inner: Error = err;
  visited.add(inner);
  while (inner.cause instanceof Error && !visited.has(inner.cause)) {
    inner = inner.cause;
    visited.add(inner);
  }
  if ('params' in inner) {
    // A wrapped Drizzle query error without an Error cause: its message carries query params (DECISIONS.md #19).
    const logged: LoggedError = { message: 'database query failed' };
    const plainCause = inner.cause;
    if (typeof plainCause === 'object' && plainCause !== null) {
      if ('code' in plainCause && typeof plainCause.code === 'string')
        logged.code = plainCause.code;
      if ('constraint' in plainCause && typeof plainCause.constraint === 'string')
        logged.constraint = plainCause.constraint;
    }
    return logged;
  }
  if (inner instanceof AggregateError && !inner.message && inner.errors.length > 0) {
    // Node 24 autoSelectFamily throws AggregateError with an empty top-level message.
    const first = describeInner(inner.errors[0], visited);
    if (!first.code && 'code' in inner && typeof inner.code === 'string') {
      first.code = inner.code;
    }
    return first;
  }
  const logged: LoggedError = { message: inner.message };
  if ('code' in inner && typeof inner.code === 'string') logged.code = inner.code;
  if ('constraint' in inner && typeof inner.constraint === 'string')
    logged.constraint = inner.constraint;
  return logged;
}

export function describeError(err: unknown): LoggedError {
  return describeInner(err, new Set());
}
