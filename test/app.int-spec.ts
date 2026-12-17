import { AmqpConnection } from '@golevelup/nestjs-rabbitmq';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { configureHttp } from '../src/http';
import { dlqName, QUEUES, retryName } from '../src/messaging/topology';
import {
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

describe('App (smoke)', () => {
  // Undefined until beforeAll succeeds: afterAll must not fail on a half-started setup.
  let pg: StartedPostgres | undefined;
  let rabbit: StartedRabbit | undefined;
  let app: NestFastifyApplication | undefined;

  const getApp = (): NestFastifyApplication => {
    if (!app) throw new Error('app is not started');
    return app;
  };

  beforeAll(async () => {
    [pg, rabbit] = await Promise.all([startPostgres(), startRabbit()]);

    process.env.DATABASE_URL = pg.url;
    process.env.RABBITMQ_URL = rabbit.serviceUrl;
    process.env.TOURNAMENT_STARTS_AT = '2026-01-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2028-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'warn';

    // ConfigModule validates env on import, so load the app after env is set.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureHttp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('GET /health/live returns ok', async () => {
    const res = await getApp().inject({ method: 'GET', url: '/health/live' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('GET /health/ready returns ok once the first snapshot is built', async () => {
    const status = await waitFor(async () => {
      const res = await getApp().inject({ method: 'GET', url: '/health/ready' });
      return res.statusCode === 200 ? res.json<unknown>() : undefined;
    }, 'readiness');
    expect(status).toEqual({ status: 'ok' });
  });

  it('GET /health returns 404', async () => {
    const res = await getApp().inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(404);
  });

  it('declares main, retry and DLQ queues', async () => {
    const channel = getApp().get(AmqpConnection).channel;
    for (const queue of Object.values(QUEUES)) {
      await expect(channel.checkQueue(queue)).resolves.toBeDefined();
      await expect(channel.checkQueue(retryName(queue))).resolves.toBeDefined();
      await expect(channel.checkQueue(dlqName(queue))).resolves.toBeDefined();
    }
  });
});
