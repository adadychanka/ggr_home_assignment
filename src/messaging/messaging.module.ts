import { RabbitMQModule } from '@golevelup/nestjs-rabbitmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema';
import { exchanges, queues } from './topology';

@Global()
@Module({
  imports: [
    RabbitMQModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        uri: config.get('RABBITMQ_URL', { infer: true }),
        exchanges,
        queues,
        prefetchCount: 50,
        connectionInitOptions: { wait: true, timeout: 10_000 },
      }),
    }),
  ],
  exports: [RabbitMQModule],
})
export class MessagingModule {}
