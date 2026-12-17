import { decodeRollback, decodeSettled } from './events';

const valid = {
  betId: 'b-1',
  playerId: 'p_1',
  currency: 'eur',
  stake: '10',
  winAmount: '20.5',
  settledAt: '2026-12-16T10:00:00+03:00',
};

const encode = (body: unknown): Buffer =>
  Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));

describe('decodeSettled', () => {
  it('decodes a valid event: uppercases currency, Decimal amounts, Date settledAt', () => {
    const result = decodeSettled(encode(valid));
    if (!result.ok) throw new Error(result.reason);
    expect(result.bet.betId).toBe('b-1');
    expect(result.bet.playerId).toBe('p_1');
    expect(result.bet.currency).toBe('EUR');
    expect(result.bet.stake.eq('10')).toBe(true);
    expect(result.bet.winAmount.eq('20.5')).toBe(true);
    expect(result.bet.settledAt.toISOString()).toBe('2026-12-16T07:00:00.000Z');
  });

  it.each<[string, unknown]>([
    ['not JSON', 'not json'],
    ['JSON array', '[]'],
    ['JSON null', 'null'],
    ['missing winAmount', { ...valid, winAmount: undefined }],
    ['amount as JSON number', { ...valid, stake: 10 }],
    ['exponent amount', { ...valid, winAmount: '1e5' }],
    ['comma amount', { ...valid, winAmount: '1,5' }],
    ['negative amount', { ...valid, stake: '-1' }],
    ['amount with a trailing dot', { ...valid, stake: '1.' }],
    ['41-char amount', { ...valid, winAmount: '1'.repeat(41) }],
    ['empty betId', { ...valid, betId: '' }],
    ['empty playerId', { ...valid, playerId: '' }],
    ['65-char playerId', { ...valid, playerId: 'a'.repeat(65) }],
    ['betId with space', { ...valid, betId: 'b 1' }],
    ['currency with digit', { ...valid, currency: 'US1' }],
    ['2-letter currency', { ...valid, currency: 'US' }],
    ['11-letter currency', { ...valid, currency: 'ABCDEFGHIJK' }],
    ['settledAt not ISO', { ...valid, settledAt: '16.12.2026' }],
    ['settledAt without offset', { ...valid, settledAt: '2026-12-16T10:00:00' }],
  ])('rejects %s', (_, body) => {
    expect(decodeSettled(encode(body)).ok).toBe(false);
  });

  it('accepts a 40-char amount, 64-char ids, winAmount "0" and stake "0"', () => {
    const result = decodeSettled(
      encode({
        ...valid,
        betId: 'b'.repeat(64),
        playerId: 'p'.repeat(64),
        stake: '0',
        winAmount: '1'.repeat(40),
      }),
    );
    expect(result.ok).toBe(true);
    expect(decodeSettled(encode({ ...valid, winAmount: '0' })).ok).toBe(true);
  });

  it('ignores unknown fields', () => {
    expect(decodeSettled(encode({ ...valid, odds: '1.5' })).ok).toBe(true);
  });

  it('returns betId truncated to 64 chars for a rejected event', () => {
    const result = decodeSettled(encode({ ...valid, betId: 'x'.repeat(100), stake: 'abc' }));
    if (result.ok) throw new Error('expected a rejection');
    expect(result.betId).toBe('x'.repeat(64));
  });

  it('returns betId undefined when the body has no string betId', () => {
    const result = decodeSettled(encode({ ...valid, betId: 42 }));
    if (result.ok) throw new Error('expected a rejection');
    expect(result.betId).toBeUndefined();
  });

  it('keeps field values out of the reason', () => {
    const result = decodeSettled(encode({ ...valid, winAmount: 'SECRET-VALUE' }));
    if (result.ok) throw new Error('expected a rejection');
    expect(result.reason).not.toContain('SECRET-VALUE');
    expect(result.reason).toContain('winAmount');
  });
});

describe('decodeRollback', () => {
  const rollback = { betId: 'b-1', rolledBackAt: '2026-12-16T10:00:00+03:00' };

  it('decodes a valid rollback', () => {
    const result = decodeRollback(encode(rollback));
    if (!result.ok) throw new Error(result.reason);
    expect(result.bet.betId).toBe('b-1');
    expect(result.bet.rolledBackAt.toISOString()).toBe('2026-12-16T07:00:00.000Z');
  });

  it.each<[string, unknown]>([
    ['not JSON', 'not json'],
    ['JSON null', 'null'],
    ['missing rolledBackAt', { ...rollback, rolledBackAt: undefined }],
    ['rolledBackAt without offset', { ...rollback, rolledBackAt: '2026-12-16T10:00:00' }],
    ['rolledBackAt not ISO', { ...rollback, rolledBackAt: '16.12.2026' }],
    ['betId as number', { ...rollback, betId: 42 }],
    ['65-char betId', { ...rollback, betId: 'a'.repeat(65) }],
  ])('rejects %s', (_, body) => {
    expect(decodeRollback(encode(body)).ok).toBe(false);
  });

  it('ignores unknown fields', () => {
    const result = decodeRollback(encode({ ...rollback, playerId: 'p1', stake: '1' }));
    if (!result.ok) throw new Error(result.reason);
    expect(Object.keys(result.bet).sort()).toEqual(['betId', 'rolledBackAt']);
  });

  it('returns betId truncated to 64 chars for a rejected rollback', () => {
    const result = decodeRollback(encode({ betId: 'x'.repeat(100), rolledBackAt: 'nope' }));
    if (result.ok) throw new Error('expected a rejection');
    expect(result.betId).toBe('x'.repeat(64));
  });
});
