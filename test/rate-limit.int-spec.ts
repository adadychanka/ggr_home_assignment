import { createConnection } from 'node:net';
import { Controller, Get } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { configureHttp, LEADERBOARD_RATE_LIMIT } from '../src/http';
import {
  type StartedPostgres,
  type StartedRabbit,
  startPostgres,
  startRabbit,
} from './support/containers';
import { waitFor } from './support/wait';

@Controller('test-boom')
class BoomController {
  @Get()
  fail(): never {
    throw new Error('secret-db-details');
  }
}

/** Sends a raw HTTP/1.1 request over TCP so URL fragments and absolute-form URIs reach Fastify verbatim. */
function rawHttpStatus(port: number, requestTarget: string, method = 'GET'): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(
        `${method} ${requestTarget} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`,
      );
    });
    let response = '';
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
    });
    socket.on('error', reject);
    socket.on('end', () => {
      const match = /^HTTP\/1\.1 (\d{3})/.exec(response);
      if (!match?.[1]) {
        reject(new Error(`Unexpected raw HTTP response: ${response.slice(0, 120)}`));
        return;
      }
      resolve(match[1]);
    });
  });
}

describe('HTTP rate limit and error hiding (DECISIONS.md #19)', () => {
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
    process.env.TOURNAMENT_STARTS_AT = '2026-12-01T00:00:00Z';
    process.env.TOURNAMENT_ENDS_AT = '2027-01-01T00:00:00Z';
    process.env.CURRENCY_RATES = '{"EUR":"1.08"}';
    process.env.LOG_LEVEL = 'fatal';

    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [BoomController],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureHttp(app);
    await app.listen(0, '127.0.0.1');

    // Wait for first snapshot via /health/ready so /leaderboard starts with an empty rate-limit bucket.
    await waitFor(async () => {
      const res = await getApp().inject({ method: 'GET', url: '/health/ready' });
      return res.statusCode === 200 ? true : undefined;
    }, 'readiness');
  });

  afterAll(async () => {
    await app?.close();
    await Promise.all([pg?.container.stop(), rabbit?.stop()]);
  });

  it('limits /leaderboard to 10 requests/s per IP, blocks bypass variants, isolates IPs, and resets after window', async () => {
    const ipA = '10.0.0.1';
    const ipB = '10.0.0.2';

    for (let i = 0; i < LEADERBOARD_RATE_LIMIT.max; i++) {
      const res = await getApp().inject({
        method: 'GET',
        url: '/leaderboard',
        remoteAddress: ipA,
      });
      expect(res.statusCode).toBe(200);
    }

    const eleventh = await getApp().inject({
      method: 'GET',
      url: '/leaderboard',
      remoteAddress: ipA,
    });
    expect(eleventh.statusCode).toBe(429);
    expect(eleventh.json()).toEqual({ statusCode: 429, message: 'Too Many Requests' });
    expect(eleventh.headers['retry-after']).toBeDefined();

    // Query string, percent-encoding, HEAD, and spoofed X-Forwarded-For must not bypass the limit.
    const bypassCases = [
      { method: 'GET' as const, url: '/leaderboard?bypass=1' },
      { method: 'GET' as const, url: '/leader%62oard' },
      { method: 'GET' as const, url: '/%6ceaderboard' },
      { method: 'HEAD' as const, url: '/leaderboard' },
      { method: 'HEAD' as const, url: '/leader%62oard' },
      {
        method: 'GET' as const,
        url: '/leaderboard',
        headers: { 'x-forwarded-for': '203.0.113.99' },
      },
    ];
    for (const req of bypassCases) {
      const res = await getApp().inject({ ...req, remoteAddress: ipA });
      expect(res.statusCode).toBe(429);
    }

    const otherIp = await getApp().inject({
      method: 'GET',
      url: '/leaderboard',
      remoteAddress: ipB,
    });
    expect(otherIp.statusCode).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, LEADERBOARD_RATE_LIMIT.timeWindow + 100));

    const afterReset = await getApp().inject({
      method: 'GET',
      url: '/leaderboard',
      remoteAddress: ipA,
    });
    expect(afterReset.statusCode).toBe(200);
  });

  it('blocks raw TCP fragment and absolute-form URI bypasses on /leaderboard', async () => {
    const addr = getApp().getHttpServer().address();
    if (!addr || typeof addr === 'string') {
      throw new Error('expected TCP listening address');
    }
    const { port } = addr;

    for (let i = 0; i < LEADERBOARD_RATE_LIMIT.max; i++) {
      expect(await rawHttpStatus(port, '/leaderboard')).toBe('200');
    }
    expect(await rawHttpStatus(port, '/leaderboard#frag')).toBe('429');
    expect(await rawHttpStatus(port, `http://127.0.0.1:${String(port)}/leaderboard`)).toBe('429');
    expect(await rawHttpStatus(port, '/leader%62oard')).toBe('429');
  });

  it('does not rate-limit /health/live or /health/ready', async () => {
    const probeIp = '10.0.0.3';
    for (let i = 0; i < LEADERBOARD_RATE_LIMIT.max * 2; i++) {
      const live = await getApp().inject({
        method: 'GET',
        url: '/health/live',
        remoteAddress: probeIp,
      });
      expect(live.statusCode).toBe(200);

      const ready = await getApp().inject({
        method: 'GET',
        url: '/health/ready',
        remoteAddress: probeIp,
      });
      expect(ready.statusCode).toBe(200);
    }
  });

  it('hides internal error details on unhandled 500 responses', async () => {
    const res = await getApp().inject({ method: 'GET', url: '/test-boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ statusCode: 500, message: 'Internal server error' });
    expect(res.body).not.toContain('secret-db-details');
  });
});
