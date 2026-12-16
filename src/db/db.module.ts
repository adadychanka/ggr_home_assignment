import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, NodePgDatabase } from 'drizzle-orm/node-postgres';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { Pool } from 'pg';
import type { Env } from '../config/env.schema';
import * as schema from './schema';

export const PG_POOL = Symbol('PG_POOL');
export const DB = Symbol('DB');
export type Db = NodePgDatabase<typeof schema>;

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new Pool({ connectionString: config.get('DATABASE_URL', { infer: true }) }),
    },
    {
      provide: DB,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Db => drizzle(pool, { schema }),
    },
  ],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @InjectPinoLogger(DbModule.name) logger: PinoLogger,
  ) {
    // An idle client dies when Postgres restarts. Without a listener the 'error' event crashes the process,
    // and DECISIONS.md #18 wants the service to keep serving the last leaderboard snapshot.
    this.pool.on('error', (err) => {
      logger.warn({ err: err.message }, 'Idle Postgres connection lost');
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
