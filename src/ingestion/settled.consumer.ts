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
import { UnknownCurrencyError } from '../scoring/errors';
import { ScoringService } from '../scoring/scoring.service';
import { decodeSettled } from './events';
import { type AmqpMessage, RetryPublisher } from './retry';

@Injectable()
export class SettledConsumer {
  constructor(
    private readonly scoring: ScoringService,
    private readonly retry: RetryPublisher,
    @InjectPinoLogger(SettledConsumer.name) private readonly logger: PinoLogger,
  ) {}

  /** Returns undefined to ack. Ack only after the transaction committed (AGENTS.md invariant 4). */
  @RabbitSubscribe({
    exchange: BETS_EXCHANGE,
    routingKey: ROUTING_KEYS.settled,
    queue: QUEUES.settled,
    queueOptions: { ...mainQueueOptions(ROUTING_KEYS.settled), channel: CHANNELS.settled },
    // Raw bytes: broken JSON must reach decodeSettled and go to the DLQ, not fail inside the library.
    deserializer: (raw: Buffer) => raw,
  })
  async handle(raw: Buffer, msg?: AmqpMessage): Promise<Nack | undefined> {
    const decoded = decodeSettled(raw);
    if (!decoded.ok) {
      // DECISIONS.md #8, #19: reason, size and truncated betId only, never the body.
      this.logger.warn(
        { betId: decoded.betId, size: raw.length, reason: decoded.reason },
        'Invalid bet.settled event',
      );
      return new Nack(false);
    }
    const { betId, playerId } = decoded.bet;
    try {
      const result = await this.scoring.settle(decoded.bet);
      switch (result.kind) {
        case 'settled':
          if (!result.inTournament) {
            // DECISIONS.md #2: stored with 0 points.
            this.logger.info({ betId, playerId }, 'Bet settled outside the tournament window');
          } else {
            this.logger.debug({ betId, playerId, points: result.points.toFixed() }, 'Bet settled');
          }
          return undefined;
        case 'settledAfterRollback':
          // DECISIONS.md #5: the bet was rolled back before it was settled.
          this.logger.info({ betId, playerId }, 'Bet settled after a rollback, 0 points');
          return undefined;
        case 'duplicate':
          if (!result.sameContent) {
            // DECISIONS.md #8: duplicate with other content is ignored, but someone should look.
            this.logger.warn(
              { betId, playerId },
              'Duplicate bet.settled with different content ignored',
            );
          } else {
            this.logger.debug({ betId, playerId }, 'Duplicate bet.settled ignored');
          }
          return undefined;
      }
    } catch (err) {
      if (err instanceof UnknownCurrencyError) {
        // DECISIONS.md #7: wait in the DLQ until the rate is configured.
        this.logger.warn(
          { betId, playerId, currency: err.currency },
          'Unknown currency, event sent to DLQ',
        );
        return new Nack(false);
      }
      // DECISIONS.md #16, #20: transient errors go to .retry, permanent errors go to DLQ.
      return this.retry.handleError({
        queue: QUEUES.settled,
        eventName: 'bet.settled',
        raw,
        msg,
        err,
        context: { betId, playerId },
        logger: this.logger,
      });
    }
  }
}
