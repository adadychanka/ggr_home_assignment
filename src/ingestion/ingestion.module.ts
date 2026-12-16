import { Module } from '@nestjs/common';
import { ScoringModule } from '../scoring/scoring.module';
import { SettledConsumer } from './settled.consumer';

@Module({
  imports: [ScoringModule],
  providers: [SettledConsumer],
})
export class IngestionModule {}
