import { validateEnv } from './env.schema';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
  TOURNAMENT_STARTS_AT: '2026-12-01T00:00:00Z',
  TOURNAMENT_ENDS_AT: '2027-01-01T00:00:00Z',
  CURRENCY_RATES: '{"eur":"1.08","BTC":"100000"}',
};

describe('validateEnv', () => {
  it('parses valid config, uppercases codes, adds USD = 1', () => {
    const env = validateEnv(base);
    expect(env.PORT).toBe(3000);
    expect(env.CURRENCY_RATES.get('EUR')?.toString()).toBe('1.08');
    expect(env.CURRENCY_RATES.get('USD')?.toString()).toBe('1');
  });

  it('accepts the edges of the currency code and port formats', () => {
    const env = validateEnv({
      ...base,
      PORT: '65535',
      CURRENCY_RATES: '{"abc":"1","ABCDEFGHIJ":"2"}',
    });
    expect(env.PORT).toBe(65535);
    expect([...env.CURRENCY_RATES.keys()]).toEqual(['ABC', 'ABCDEFGHIJ', 'USD']);
  });

  it.each([
    ['zero rate', { CURRENCY_RATES: '{"EUR":"0"}' }],
    ['exponent rate', { CURRENCY_RATES: '{"EUR":"1e5"}' }],
    ['USD in config', { CURRENCY_RATES: '{"USD":"1"}' }],
    ['broken JSON', { CURRENCY_RATES: '{EUR:1}' }],
    ['same code in two cases', { CURRENCY_RATES: '{"eur":"1.08","EUR":"1.10"}' }],
    ['code with a digit', { CURRENCY_RATES: '{"US1":"1.08"}' }],
    ['empty code', { CURRENCY_RATES: '{"":"1.08"}' }],
    ['code longer than 10 letters', { CURRENCY_RATES: '{"ABCDEFGHIJK":"1.08"}' }],
    ['PORT above 65535', { PORT: '65536' }],
    ['start >= end', { TOURNAMENT_STARTS_AT: '2027-01-01T00:00:00Z' }],
    ['missing DATABASE_URL', { DATABASE_URL: undefined }],
  ])('rejects %s', (_, override) => {
    expect(() => validateEnv({ ...base, ...override })).toThrow('Invalid config');
  });
});
