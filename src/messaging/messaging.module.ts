import { MessageHandlerErrorBehavior, RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import { CHANNELS, exchanges, PREFETCH, queues } from './topology';

@Global()
@Module({
  imports: [
    RabbitMQModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges,
        queues,
        channels: {
          [CHANNELS.settled]: { prefetchCount: PREFETCH.settled, default: true },
          [CHANNELS.rollback]: { prefetchCount: PREFETCH.rollback },
        },
        // The library default is REQUEUE: an error would loop instantly. AGENTS.md: no immediate requeue.
        defaultSubscribeErrorBehavior: MessageHandlerErrorBehavior.NACK,
        connectionInitOptions: { wait: true, timeout: 10_000 },
      }),
    }),
  ],
  exports: [RabbitMQModule],
})
export class MessagingModule {}
