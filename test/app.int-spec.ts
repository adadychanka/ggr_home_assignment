import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { dlqName, QUEUES } from '../src/messaging/topology';

describe('App (smoke)', () => {
  // Undefined until beforeAll succeeds: afterAll must not fail on a half-started setup.
  let pg: StartedPostgreSqlContainer | undefined;
  let rabbit: StartedRabbitMQContainer | undefined;
  let app: NestFastifyApplication | undefined;

  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([
      new PostgreSqlContainer('postgres:18-alpine').start(),
      new RabbitMQContainer('rabbitmq:4-management-alpine').start(),
    ]);

    process.env.DATABASE_URL = pg.getConnectionUri();
    process.env.RABBITMQ_URL = rabbit.getAmqpUrl();
    process.env.TOURNAMENT_STARTS_AT = '2026-01-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2028-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'warn';

    // ConfigModule validates env on import, so load the app after env is set.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([pg?.stop(), rabbit?.stop()]);
  });

  it('GET /health returns ok', async () => {
    const res = await getApp().inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('declares main queues and DLQs', async () => {
    const channel = getApp().get(AmqpConnection).channel;
    for (const queue of Object.values(QUEUES)) {
      await expect(channel.checkQueue(queue)).resolves.toBeDefined();
      await expect(channel.checkQueue(dlqName(queue))).resolves.toBeDefined();
    }
  });
});
