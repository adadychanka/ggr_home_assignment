import { Module } from '@nestjs/common';
import { LeaderboardController } from './leaderboard.controller';
import { LeaderboardRepository } from './leaderboard.repository';
import { SnapshotStore } from './snapshot';
import { SnapshotJob } from './snapshot.job';

@Module({
  controllers: [LeaderboardController],
  providers: [LeaderboardRepository, SnapshotStore, SnapshotJob],
  // health reads the snapshot for readiness (DECISIONS.md #18).
  exports: [SnapshotStore],
})
export class LeaderboardModule {}
