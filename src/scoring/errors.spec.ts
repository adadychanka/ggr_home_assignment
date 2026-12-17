import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describeError } from '../shared/log-error';
import { isTransientDbError, TransientError } from './errors';

describe('isTransientDbError (DECISIONS.md #20)', () => {
  it.each([
    '08000',
    '08003',
    '08006',
    '40001',
    '40P01',
    '53000',
    '53300',
    '57014',
    '57P01',
    '57P02',
    '57P03',
  ])('treats PostgreSQL SQLSTATE %s as transient', (code) => {
    expect(isTransientDbError(Object.assign(new Error('pg error'), { code }))).toBe(true);
  });

  it.each([
    'ECONNREFUSED',
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'ENOTFOUND',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ECONNABORTED',
    'EAI_AGAIN',
  ])('treats network error code %s as transient', (code) => {
    expect(isTransientDbError(Object.assign(new Error('network error'), { code }))).toBe(true);
  });

  it.each([
    'Connection terminated unexpectedly',
    'Connection terminated due to connection timeout',
    'timeout exceeded when trying to connect',
    'Client has encountered a connection error and is not queryable',
  ])('treats pg disconnect message "%s" as transient', (message) => {
    expect(isTransientDbError(new Error(message))).toBe(true);
  });

  it('unwraps DrizzleQueryError cause chain', () => {
    const cause = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const wrapped = new DrizzleQueryError('insert into "bets"', ['secret-param'], cause);
    expect(isTransientDbError(wrapped)).toBe(true);
  });

  it('recognizes Node 24 AggregateError containing ECONNREFUSED', () => {
    const agg = new AggregateError([
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('connect ECONNREFUSED ::1:5432'), { code: 'ECONNREFUSED' }),
    ]);
    expect(isTransientDbError(agg)).toBe(true);
  });

  it('handles cyclic cause chains without infinite recursion', () => {
    const a: Error & { cause?: unknown } = new Error('cycle');
    a.cause = a;
    expect(isTransientDbError(a)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['23505 unique_violation', Object.assign(new Error('dup'), { code: '23505' })],
    ['23514 check_violation', Object.assign(new Error('check'), { code: '23514' })],
    ['42501 insufficient_privilege', Object.assign(new Error('priv'), { code: '42501' })],
    ['22003 numeric_value_out_of_range', Object.assign(new Error('num'), { code: '22003' })],
    ['TypeError bug', new TypeError('cannot read property')],
    ['plain unknown Error', new Error('something went wrong')],
    ['non-Error value', 'boom'],
    ['null', null],
  ])('treats %s as permanent', (_label, err) => {
    expect(isTransientDbError(err)).toBe(false);
  });

  it('TransientError preserves cause for describeError without leaking Drizzle params', () => {
    const cause = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const drizzleErr = new DrizzleQueryError('insert into "bets"', ['secret-777'], cause);
    const err = new TransientError('Transient database error', { cause: drizzleErr });

    expect(err).toBeInstanceOf(TransientError);
    expect(err.name).toBe('TransientError');
    expect(describeError(err)).toEqual({ message: 'deadlock detected', code: '40P01' });
  });
});
