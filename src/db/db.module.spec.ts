import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import type { Pool } from 'pg';
import { validateEnv } from '../config/env.schema';
import {
  DbModule,
  PG_CONNECTION_TIMEOUT_MS,
  PG_POOL,
  PG_POOL_MAX,
  PG_STATEMENT_TIMEOUT_MS,
} from './db.module';

describe('DbModule pool configuration (docs/tech-design.md §9)', () => {
  it('configures pool max = 17 (settled 10 + rollback 5 + snapshot & spare 2) and timeouts', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: () =>
            validateEnv({
              DATABASE_URL: 'postgres://user:pass@127.0.0.1:5432/db',
              RABBITMQ_URL: 'amqp://user:pass@127.0.0.1:5672',
              TOURNAMENT_STARTS_AT: '2026-01-01T00:00:00Z',
              TOURNAMENT_ENDS_AT: '2028-01-01T00:00:00Z',
              CURRENCY_RATES: '{"EUR":"1.08"}',
            }),
        }),
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        DbModule,
      ],
    }).compile();

    try {
      const pool = moduleRef.get<Pool>(PG_POOL);
      expect(PG_POOL_MAX).toBe(17);
      expect(pool.options.max).toBe(17);
      expect(pool.options.connectionTimeoutMillis).toBe(PG_CONNECTION_TIMEOUT_MS);
      expect(pool.options.statement_timeout).toBe(PG_STATEMENT_TIMEOUT_MS);
    } finally {
      await moduleRef.close();
    }
  });
});
