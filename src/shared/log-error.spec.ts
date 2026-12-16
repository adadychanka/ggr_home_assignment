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
});
