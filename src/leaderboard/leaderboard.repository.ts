import { Inject, Injectable } from '@nestjs/common';
import { asc, desc, sql } from 'drizzle-orm';
import { DB, type Db } from '../db/db.module';
import { playerScores } from '../db/schema';

export interface RankingRow {
  playerId: string;
  points: string;
}

@Injectable()
export class LeaderboardRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * All ranked players in ranking order: DECISIONS.md #6 order, only points > 0 (#13).
   * Literal `> 0` and plain DESC match the partial index player_scores_ranking_idx.
   */
  ranking(): Promise<RankingRow[]> {
    return this.db
      .select({ playerId: playerScores.playerId, points: playerScores.points })
      .from(playerScores)
      .where(sql`${playerScores.points} > 0`)
      .orderBy(desc(playerScores.points), asc(playerScores.updatedAt), asc(playerScores.playerId));
  }
}
