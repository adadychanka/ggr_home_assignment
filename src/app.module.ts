import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { type Env, validateEnv } from './config/env.schema';
import { DbModule } from './db/db.module';
import { HealthModule } from './health/health.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { MessagingModule } from './messaging/messaging.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          // Docker healthcheck and orchestrator probes hit /health/* every few seconds: keep them out of logs.
          // Fastify middleware rewrites req.url, the real path is in originalUrl.
          autoLogging: {
            ignore: (req) =>
              'originalUrl' in req &&
              typeof req.originalUrl === 'string' &&
              req.originalUrl.startsWith('/health/'),
          },
        },
      }),
    }),
    DbModule,
    MessagingModule,
    IngestionModule,
    // Drives the leaderboard snapshot timer (DECISIONS.md #3).
    ScheduleModule.forRoot(),
    LeaderboardModule,
    HealthModule,
  ],
})
export class AppModule {}
