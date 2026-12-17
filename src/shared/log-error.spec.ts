import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describeError } from './log-error';

const pgError = (message: string, fields: Record<string, string>): Error =>
  Object.assign(new Error(message), fields);

describe('describeError', () => {
  it('logs the database cause of a failed query, never the query params', () => {
    const cause = pgError(
      'new row for relation "bets" violates check constraint "bets_rate_check"',
      {
        code: '23514',
        constraint: 'bets_rate_check',
      },
    );
    const err = new DrizzleQueryError(
      'insert into "bets" ...',
      ['b-1', 'secret-player', '100'],
      cause,
    );

    const described = describeError(err);

    expect(described).toEqual({
      message: 'new row for relation "bets" violates check constraint "bets_rate_check"',
      code: '23514',
      constraint: 'bets_rate_check',
    });
    expect(JSON.stringify(described)).not.toContain('secret-player');
  });

  it('keeps a connection error code', () => {
    const cause = pgError('connect ECONNREFUSED 127.0.0.1:5432', { code: 'ECONNREFUSED' });
    expect(describeError(new DrizzleQueryError('select 1', [], cause))).toEqual({
      message: 'connect ECONNREFUSED 127.0.0.1:5432',
      code: 'ECONNREFUSED',
    });
  });

  it('describes a plain error by its message', () => {
    expect(describeError(new Error('boom'))).toEqual({ message: 'boom' });
  });

  it('describes a non-error value', () => {
    expect(describeError('oops')).toEqual({ message: 'oops' });
  });

  it('hides the drizzle query text when the cause is missing', () => {
    const described = describeError(
      new DrizzleQueryError('insert ...', ['secret-player'], undefined),
    );
    expect(JSON.stringify(described)).not.toContain('secret-player');
  });

  it('hides drizzle query params when wrapped in an outer error without an Error cause', () => {
    const drizzleErr = new DrizzleQueryError('insert ...', ['secret-player', '777.77'], undefined);
    const wrapped = new Error('Transient database error', { cause: drizzleErr });

    const described = describeError(wrapped);

    expect(described).toEqual({ message: 'database query failed' });
    expect(JSON.stringify(described)).not.toContain('secret-player');
    expect(JSON.stringify(described)).not.toContain('777.77');
  });

  it('hides drizzle query params and preserves code when wrapped with a plain-object cause', () => {
    const drizzleErr = Object.assign(
      new DrizzleQueryError('insert ...', ['secret-player'], undefined),
      { cause: { code: '08006' } },
    );
    const wrapped = new Error('Transient database error', { cause: drizzleErr });

    const described = describeError(wrapped);

    expect(described).toEqual({ message: 'database query failed', code: '08006' });
    expect(JSON.stringify(described)).not.toContain('secret-player');
  });

  it('extracts message and code from Node 24 AggregateError when top-level message is empty', () => {
    const agg = new AggregateError([
      pgError('connect ECONNREFUSED 127.0.0.1:5432', { code: 'ECONNREFUSED' }),
      pgError('connect ECONNREFUSED ::1:5432', { code: 'ECONNREFUSED' }),
    ]);

    expect(describeError(agg)).toEqual({
      message: 'connect ECONNREFUSED 127.0.0.1:5432',
      code: 'ECONNREFUSED',
    });
  });

  it('stops safely on cyclic cause chains', () => {
    const err: Error & { cause?: unknown } = new Error('cyclic failure');
    err.cause = err;

    expect(describeError(err)).toEqual({ message: 'cyclic failure' });
  });
});
