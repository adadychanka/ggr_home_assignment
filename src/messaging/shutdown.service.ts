import { AmqpConnection, AmqpConnectionManager } from '@golevelup/nestjs-rabbitmq';
import { type BeforeApplicationShutdown, Inject, Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { describeError } from '../shared/log-error';

// docs/tech-design.md §9: docker stop waits 10 s; drain consumers for at most 8 s.
export const SHUTDOWN_TIMEOUT_MS = Symbol('SHUTDOWN_TIMEOUT_MS');
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 8_000;

/**
 * docs/tech-design.md §9: runs in beforeApplicationShutdown (before HTTP server and Postgres pool close)
 * so consumers stop taking new messages, in-flight transactions commit and ack within the 8 s budget,
 * and a hung handler cannot stall RabbitMQModule.onApplicationShutdown() past docker stop's SIGKILL.
 */
@Injectable()
export class MessagingShutdownService implements BeforeApplicationShutdown {
  private closed = false;

  constructor(
    private readonly amqp: AmqpConnection,
    private readonly connectionManager: AmqpConnectionManager,
    @Inject(SHUTDOWN_TIMEOUT_MS) private readonly timeoutMs: number,
    @InjectPinoLogger(MessagingShutdownService.name) private readonly logger: PinoLogger,
  ) {}

  async beforeApplicationShutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    let timer: NodeJS.Timeout | undefined;
    try {
      // Attach catch handler so a late rejection after timeout never becomes an unhandled rejection.
      const closePromise = this.amqp.close().then(
        () => 'closed' as const,
        (err: unknown) => {
          this.logger.warn(
            { err: describeError(err) },
            'Error while closing RabbitMQ connection during shutdown',
          );
          return 'closed' as const;
        },
      );
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
        }, this.timeoutMs);
      });

      const outcome = await Promise.race([closePromise, timeoutPromise]);
      if (outcome === 'timeout') {
        this.logger.warn(
          { timeoutMs: this.timeoutMs },
          'Timed out waiting for in-flight messages during shutdown, forcing close',
        );
        // managedConnection.close() closes every channel first and then drops the AMQP connection,
        // so RabbitMQ redelivers any unacked messages to another instance.
        await this.amqp.managedConnection.close().catch((err: unknown) => {
          this.logger.warn(
            { err: describeError(err) },
            'Error while force-closing RabbitMQ connection during shutdown',
          );
        });
      }
    } finally {
      if (timer) clearTimeout(timer);
      // Prevent RabbitMQModule.onApplicationShutdown() from re-entering AmqpConnection.close() without a timeout.
      this.connectionManager.clearConnections();
    }
  }
}
