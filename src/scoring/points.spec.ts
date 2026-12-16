import Decimal from 'decimal.js';
import { computePoints } from './points';

const window = {
  startsAt: new Date('2026-12-01T00:00:00Z'),
  endsAt: new Date('2027-01-01T00:00:00Z'),
};
const inside = new Date('2026-12-16T10:00:00Z');
const d = (v: string): Decimal => new Decimal(v);

describe('computePoints', () => {
  it('converts with the rate exactly', () => {
    expect(computePoints(d('100'), d('1.08'), inside, window).toString()).toBe('108');
  });

  it('keeps all decimal places', () => {
    expect(computePoints(d('0.123456789012345678'), d('3500'), inside, window).toString()).toBe(
      '432.098761543209873',
    );
  });

  it('does not round a 40-digit amount', () => {
    // decimal.js keeps 20 significant digits by default: DECISIONS.md #9 needs the exact product.
    expect(computePoints(d('9'.repeat(40)), d('1.08'), inside, window).toFixed()).toBe(
      '10799999999999999999999999999999999999998.92',
    );
  });

  it('counts settledAt equal to startsAt', () => {
    expect(computePoints(d('10'), d('1'), window.startsAt, window).toString()).toBe('10');
  });

  it('gives 0 for settledAt equal to endsAt', () => {
    // DECISIONS.md #2: the window is [startsAt, endsAt).
    expect(computePoints(d('10'), d('1'), window.endsAt, window).isZero()).toBe(true);
  });

  it('gives 0 before the tournament', () => {
    expect(computePoints(d('10'), d('1'), new Date('2026-11-30T23:59:59Z'), window).isZero()).toBe(
      true,
    );
  });

  it('gives 0 for a lost bet', () => {
    expect(computePoints(d('0'), d('1.08'), inside, window).isZero()).toBe(true);
  });
});
