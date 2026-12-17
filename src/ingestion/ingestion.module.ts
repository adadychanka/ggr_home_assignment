import { Module } from '@nestjs/common';
import { ScoringModule } from '../scoring/scoring.module';
import { RetryPublisher } from './retry';
import { RollbackConsumer } from './rollback.consumer';
import { SettledConsumer } from './settled.consumer';

@Module({
  imports: [ScoringModule],
  providers: [RetryPublisher, SettledConsumer, RollbackConsumer],
})
export class IngestionModule {}
