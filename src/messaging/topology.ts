import type { RabbitMQExchangeConfig, RabbitMQQueueConfig } from '@golevelup/nestjs-rabbitmq';

/**
 * One topic exchange, one queue per event type, one DLQ per queue (DECISIONS.md #11).
 * Invalid events and unknown currencies are nacked without requeue and land in the DLQ (#7, #8).
 */
export const BETS_EXCHANGE = 'bets';
export const BETS_DLX = 'bets.dlx';

export const ROUTING_KEYS = {
  settled: 'bet.settled',
  rollback: 'bet.rollback',
} as const;

export const QUEUES = {
  settled: 'bet.settled',
  rollback: 'bet.rollback',
} as const;

export const dlqName = (queue: string): string => `${queue}.dlq`;

export const exchanges: RabbitMQExchangeConfig[] = [
  { name: BETS_EXCHANGE, type: 'topic', options: { durable: true } },
  { name: BETS_DLX, type: 'direct', options: { durable: true } },
];

const mainQueue = (name: string, routingKey: string): RabbitMQQueueConfig => ({
  name,
  exchange: BETS_EXCHANGE,
  routingKey,
  options: { durable: true, deadLetterExchange: BETS_DLX, deadLetterRoutingKey: routingKey },
});

const deadLetterQueue = (name: string, routingKey: string): RabbitMQQueueConfig => ({
  name: dlqName(name),
  exchange: BETS_DLX,
  routingKey,
  options: { durable: true },
});

export const queues: RabbitMQQueueConfig[] = [
  mainQueue(QUEUES.settled, ROUTING_KEYS.settled),
  deadLetterQueue(QUEUES.settled, ROUTING_KEYS.settled),
  mainQueue(QUEUES.rollback, ROUTING_KEYS.rollback),
  deadLetterQueue(QUEUES.rollback, ROUTING_KEYS.rollback),
];
