import { Nack, RabbitSubscribe } from '@golevelup/nestjs-rabbitmq';
import { Injectable } from '@nestjs/common';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import {
  BETS_EXCHANGE,
  CHANNELS,
  mainQueueOptions,
  QUEUES,
  ROUTING_KEYS,
} from '../messaging/topology';
import { ScoringService } from '../scoring/scoring.service';
import { decodeRollback } from './events';
import { type AmqpMessage, RetryPublisher } from './retry';

@Injectable()
export class RollbackConsumer {
  constructor(
    private readonly scoring: ScoringService,
    private readonly retry: RetryPublisher,
    @InjectPinoLogger(RollbackConsumer.name) private readonly logger: PinoLogger,
  ) {}

  /** Returns undefined to ack. Ack only after the transaction committed (AGENTS.md invariant 4). */
  @RabbitSubscribe({
    exchange: BETS_EXCHANGE,
    routingKey: ROUTING_KEYS.rollback,
    queue: QUEUES.rollback,
    // DECISIONS.md #11: own channel, prefetch 5.
    queueOptions: { ...mainQueueOptions(ROUTING_KEYS.rollback), channel: CHANNELS.rollback },
    // Raw bytes: broken JSON must reach decodeRollback and go to the DLQ, not fail inside the library.
    deserializer: (raw: Buffer) => raw,
  })
  async handle(raw: Buffer, msg?: AmqpMessage): Promise<Nack | undefined> {
    const decoded = decodeRollback(raw);
    if (!decoded.ok) {
      // DECISIONS.md #8, #19: reason, size and truncated betId only, never the body.
      this.logger.warn(
        { betId: decoded.betId, size: raw.length, reason: decoded.reason },
        'Invalid bet.rollback event',
      );
      return new Nack(false);
    }
    const { betId } = decoded.bet;
    try {
      const result = await this.scoring.rollback(decoded.bet);
      switch (result.kind) {
        case 'marked':
          // DECISIONS.md #5: a later settled for this bet gets 0 points.
          this.logger.info({ betId }, 'Rollback before settled, bet marked as rolled back');
          return undefined;
        case 'rolledBack':
          // Info, not debug: rare (DECISIONS.md #11) and changes points after the fact, needed for disputes.
          this.logger.info(
            { betId, playerId: result.playerId, points: result.points.toFixed() },
            'Bet rolled back',
          );
          return undefined;
        case 'duplicate':
          this.logger.debug({ betId }, 'Duplicate bet.rollback ignored');
          return undefined;
      }
    } catch (err) {
      // DECISIONS.md #16, #20: transient errors go to .retry, permanent errors go to DLQ.
      return this.retry.handleError({
        queue: QUEUES.rollback,
        eventName: 'bet.rollback',
        raw,
        msg,
        err,
        context: { betId },
        logger: this.logger,
      });
    }
  }
}
