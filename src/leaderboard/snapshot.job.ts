import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { LeaderboardRepository } from './leaderboard.repository';
import { buildSnapshot, SnapshotStore } from './snapshot';

/** DECISIONS.md #3: one database query per second per instance, whatever the number of readers. */
@Injectable()
export class SnapshotJob implements OnApplicationBootstrap {
  private building = false;

  constructor(
    private readonly repository: LeaderboardRepository,
    private readonly store: SnapshotStore,
    @InjectPinoLogger(SnapshotJob.name) private readonly logger: PinoLogger,
  ) {}

  /** DECISIONS.md #18: first build right away, without blocking startup on the database. */
  onApplicationBootstrap(): void {
    void this.tick();
  }

  @Interval(1000)
  async tick(): Promise<void> {
    // setInterval does not wait for the previous build: skip the tick instead of piling queries up.
    if (this.building) return;
    this.building = true;
    try {
      const takenAt = new Date();
      const rows = await this.repository.ranking();
      this.store.replace(buildSnapshot(rows, takenAt));
    } catch (err) {
      // DECISIONS.md #18: keep serving the previous snapshot.
      this.logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'Leaderboard snapshot build failed',
      );
    } finally {
      this.building = false;
    }
  }
}
