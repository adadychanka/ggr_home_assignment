import { MessageHandlerErrorBehavior, RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  MessagingShutdownService,
  SHUTDOWN_TIMEOUT_MS,
} from './shutdown.service';
import {
  buildQueues,
  CHANNELS,
  exchanges,
  MAX_RETRY_ATTEMPTS,
  PREFETCH,
  RETRY_OPTIONS,
  RETRY_TTL_MS,
  type RetryOptions,
} from './topology';

/** Holds RETRY_OPTIONS so both RabbitMQModule.forRootAsync and ingestion receive the same (test-overridable) config. */
@Module({
  providers: [
    {
      provide: RETRY_OPTIONS,
      useValue: { ttlMs: RETRY_TTL_MS, maxAttempts: MAX_RETRY_ATTEMPTS } satisfies RetryOptions,
    },
  ],
  exports: [RETRY_OPTIONS],
})
class RetryConfigModule {}

@Global()
@Module({
  imports: [
    RetryConfigModule,
    RabbitMQModule.forRootAsync({
      imports: [RetryConfigModule],
      inject: [ConfigService, RETRY_OPTIONS],
      useFactory: (config: ConfigService<Env, true>, retry: RetryOptions) => ({
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges,
        queues: buildQueues(retry.ttlMs),
        channels: {
          [CHANNELS.settled]: { prefetchCount: PREFETCH.settled, default: true },
          [CHANNELS.rollback]: { prefetchCount: PREFETCH.rollback },
        },
        // No RPC handlers: skip consuming amq.rabbitmq.reply-to so tournament-service needs no permission on it (DECISIONS.md #19).
        enableDirectReplyTo: false,
        // The library default is REQUEUE: an error would loop instantly. AGENTS.md: no immediate requeue.
        defaultSubscribeErrorBehavior: MessageHandlerErrorBehavior.NACK,
        connectionInitOptions: { wait: true, timeout: 10_000 },
      }),
    }),
  ],
  providers: [
    { provide: SHUTDOWN_TIMEOUT_MS, useValue: DEFAULT_SHUTDOWN_TIMEOUT_MS },
    MessagingShutdownService,
  ],
  exports: [RabbitMQModule, RetryConfigModule],
})
export class MessagingModule {}
