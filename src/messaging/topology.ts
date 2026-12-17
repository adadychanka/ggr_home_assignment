import type {
  QueueOptions,
  RabbitMQExchangeConfig,
  RabbitMQQueueConfig,
} from '@golevelup/nestjs-rabbitmq';

/**
 * One topic exchange, one queue per event type, one DLQ per queue (DECISIONS.md #11, docs/tech-design.md §4).
 * Invalid events and unknown currencies are nacked without requeue and land in the DLQ (#7, #8).
 */
export const BETS_EXCHANGE = 'bets';
export const BETS_DLX = 'bets.dlx';

export const ROUTING_KEYS = {
  settled: 'bet.settled',
  rollback: 'bet.rollback',
} as const;

// Final names and type: a queue's name and type cannot change without deleting it (docs/tech-design.md §4).
export const QUEUES = {
  settled: 'tournament.bet-settled',
  rollback: 'tournament.bet-rollback',
} as const;

/** One channel per consumer, so each queue has its own prefetch (docs/tech-design.md §4). */
export const CHANNELS = {
  settled: 'settled',
  rollback: 'rollback',
} as const;

// DECISIONS.md #3: settled events are processed in parallel. #11: rollback is rare.
export const PREFETCH = {
  settled: 10,
  rollback: 5,
} as const;

export const dlqName = (queue: string): string => `${queue}.dlq`;
export const retryName = (queue: string): string => `${queue}.retry`;

// DECISIONS.md #16: 5 s delay, up to 60 retries (~5 min) before DLQ.
export const RETRY_TTL_MS = 5_000;
export const MAX_RETRY_ATTEMPTS = 60;
export const ATTEMPT_HEADER = 'x-attempt';

export const RETRY_OPTIONS = Symbol('RETRY_OPTIONS');
export interface RetryOptions {
  ttlMs: number;
  maxAttempts: number;
}

// DECISIONS.md #21: at-least-once dead-lettering works only on quorum queues.
const QUORUM = { 'x-queue-type': 'quorum' } as const;

/** Shared by the module topology and @RabbitSubscribe: re-asserting a queue with other arguments fails. */
export const mainQueueOptions = (routingKey: string): QueueOptions => ({
  durable: true,
  arguments: QUORUM,
  deadLetterExchange: BETS_DLX,
  deadLetterRoutingKey: routingKey,
});

// DECISIONS.md #19: exchanges are declared in infra/rabbitmq/definitions.json; tournament-service only checks them.
export const exchanges: RabbitMQExchangeConfig[] = [
  {
    name: BETS_EXCHANGE,
    type: 'topic',
    createExchangeIfNotExists: false,
    options: { durable: true },
  },
  { name: BETS_DLX, type: 'direct', createExchangeIfNotExists: false, options: { durable: true } },
];

const mainQueue = (name: string, routingKey: string): RabbitMQQueueConfig => ({
  name,
  exchange: BETS_EXCHANGE,
  routingKey,
  options: mainQueueOptions(routingKey),
});

// DECISIONS.md #16: TTL expires and dead-letters via default exchange "" straight back to the main queue.
const retryQueue = (name: string, ttlMs: number): RabbitMQQueueConfig => ({
  name: retryName(name),
  options: {
    durable: true,
    arguments: QUORUM,
    messageTtl: ttlMs,
    deadLetterExchange: '',
    deadLetterRoutingKey: name,
  },
});

const deadLetterQueue = (name: string, routingKey: string): RabbitMQQueueConfig => ({
  name: dlqName(name),
  exchange: BETS_DLX,
  routingKey,
  options: { durable: true, arguments: QUORUM },
});

export const buildQueues = (retryTtlMs: number = RETRY_TTL_MS): RabbitMQQueueConfig[] => [
  mainQueue(QUEUES.settled, ROUTING_KEYS.settled),
  retryQueue(QUEUES.settled, retryTtlMs),
  deadLetterQueue(QUEUES.settled, ROUTING_KEYS.settled),
  mainQueue(QUEUES.rollback, ROUTING_KEYS.rollback),
  retryQueue(QUEUES.rollback, retryTtlMs),
  deadLetterQueue(QUEUES.rollback, ROUTING_KEYS.rollback),
];

export const queues: RabbitMQQueueConfig[] = buildQueues();
