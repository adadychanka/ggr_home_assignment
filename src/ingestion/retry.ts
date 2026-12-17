import { AmqpConnection, type MessageDeserializer, Nack } from '@golevelup/nestjs-rabbitmq';
import { Inject, Injectable } from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import { ATTEMPT_HEADER, RETRY_OPTIONS, retryName, type RetryOptions } from '../messaging/topology';
import { TransientError } from '../scoring/errors';
import { describeError } from '../shared/log-error';

/** Raw AMQP delivery shape from @golevelup/nestjs-rabbitmq without importing devDependency amqplib. */
export type AmqpMessage = Parameters<MessageDeserializer>[1];

export interface RetryHandleParams {
  queue: string;
  eventName: 'bet.settled' | 'bet.rollback';
  raw: Buffer;
  msg: Pick<AmqpMessage, 'properties'> | undefined;
  err: unknown;
  context: { betId: string; playerId?: string };
  logger: PinoLogger;
}

/** Reads the x-attempt header; any missing or malformed value is treated as 0 (first delivery). */
export function readAttempt(headers: Record<string, unknown> | undefined): number {
  const value = headers?.[ATTEMPT_HEADER];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return 0;
}

/**
 * DECISIONS.md #16, #20: routes scoring errors to .retry (transient, up to maxAttempts) or DLQ (permanent / exhausted).
 * AmqpConnection.publish runs on a ConfirmChannel and resolves only after broker confirm, so returning undefined acks
 * the original message strictly after the retry copy is durable.
 */
@Injectable()
export class RetryPublisher {
  constructor(
    private readonly amqp: AmqpConnection,
    @Inject(RETRY_OPTIONS) private readonly options: RetryOptions,
  ) {}

  async handleError(params: RetryHandleParams): Promise<Nack | undefined> {
    const { queue, eventName, raw, msg, err, context, logger } = params;
    if (!(err instanceof TransientError)) {
      logger.error(
        { ...context, errorClass: 'permanent', err: describeError(err) },
        `Permanent error processing ${eventName}, event sent to DLQ`,
      );
      return new Nack(false);
    }

    const attempt = readAttempt(msg?.properties.headers);
    if (attempt >= this.options.maxAttempts) {
      logger.error(
        { ...context, errorClass: 'transient', attempt, err: describeError(err) },
        `Retry limit reached for ${eventName}, event sent to DLQ`,
      );
      return new Nack(false);
    }

    const nextAttempt = attempt + 1;
    const rawContentType: unknown = msg?.properties.contentType;
    const contentType = typeof rawContentType === 'string' ? rawContentType : undefined;
    try {
      // DECISIONS.md #16: publish via default exchange "" directly to <queue>.retry, never via bets.
      await this.amqp.publish('', retryName(queue), raw, {
        persistent: true,
        contentType,
        headers: { [ATTEMPT_HEADER]: nextAttempt },
      });
    } catch (publishErr) {
      // Never ack the original when the retry copy was not confirmed; never immediate-requeue.
      logger.error(
        { ...context, errorClass: 'transient', attempt, err: describeError(publishErr) },
        `Failed to publish ${eventName} copy to retry queue, event sent to DLQ`,
      );
      return new Nack(false);
    }

    logger.warn(
      {
        ...context,
        errorClass: 'transient',
        attempt: nextAttempt,
        maxAttempts: this.options.maxAttempts,
        err: describeError(err),
      },
      `Transient error processing ${eventName}, scheduled for retry`,
    );
    return undefined;
  }
}
