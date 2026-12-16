import { Module } from '@nestjs/common';
import { LeaderboardModule } from '../leaderboard/leaderboard.module';
import { HealthController } from './health.controller';

@Module({
  imports: [LeaderboardModule],
  controllers: [HealthController],
})
export class HealthModule {}
