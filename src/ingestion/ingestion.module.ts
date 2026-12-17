import { Module } from '@nestjs/common';
import { ScoringModule } from '../scoring/scoring.module';
import { RollbackConsumer } from './rollback.consumer';
import { SettledConsumer } from './settled.consumer';

@Module({
  imports: [ScoringModule],
  providers: [SettledConsumer, RollbackConsumer],
})
export class IngestionModule {}
