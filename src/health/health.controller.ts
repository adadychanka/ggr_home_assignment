import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SnapshotStore } from '../leaderboard/snapshot';

/** DECISIONS.md #18: no database or RabbitMQ checks, status only, no details (#19). */
@Controller('health')
export class HealthController {
  constructor(private readonly snapshots: SnapshotStore) {}

  /** The process answers. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Ready once the first leaderboard snapshot is built; a later database outage does not change it. */
  @Get('ready')
  ready(): { status: 'ok' } {
    if (!this.snapshots.current()) {
      throw new ServiceUnavailableException();
    }
    return { status: 'ok' };
  }
}
