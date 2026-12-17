import rateLimit from '@fastify/rate-limit';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/** DECISIONS.md #19: 10 requests per second per IP on /leaderboard only. */
export const LEADERBOARD_RATE_LIMIT = {
  max: 10,
  timeWindow: 1_000,
} as const;

export function isLeaderboardPath(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return path === '/leaderboard' || path.startsWith('/leaderboard/');
}

/** Shared Fastify HTTP setup used by main.ts and integration tests. */
export async function configureHttp(app: NestFastifyApplication): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    max: LEADERBOARD_RATE_LIMIT.max,
    timeWindow: LEADERBOARD_RATE_LIMIT.timeWindow,
    // DECISIONS.md #19: limit only /leaderboard; /health/* probes share one orchestrator IP.
    // Match Fastify's resolved route pattern (routeOptions.url) so URL encoding, fragments,
    // and absolute-form URIs cannot bypass the limit.
    allowList: (req) => !isLeaderboardPath(req.routeOptions.url ?? req.url),
    // NestJS's Fastify error handler turns plain Errors into 500; throw HttpException so 429 is preserved.
    errorResponseBuilder: () =>
      new HttpException('Too Many Requests', HttpStatus.TOO_MANY_REQUESTS),
  });
}
