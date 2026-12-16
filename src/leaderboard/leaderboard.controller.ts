import {
  BadRequestException,
  Controller,
  Get,
  Headers,
  ServiceUnavailableException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { ID_PATTERN } from '../shared/ids';
import { type RankedPlayer, SnapshotStore } from './snapshot';

export interface LeaderboardEntry {
  position: number;
  playerId: string;
  points: string;
}

export interface LeaderboardResponse {
  snapshotAt: string;
  top: LeaderboardEntry[];
  me?: { position: number | null; points: string };
}

/** DECISIONS.md #9: two places, rounded down, never more than the player has. */
const formatPoints = (points: Decimal): string => points.toFixed(2, Decimal.ROUND_DOWN);

const toEntry = (p: RankedPlayer): LeaderboardEntry => ({
  position: p.position,
  playerId: p.playerId,
  points: formatPoints(p.points),
});

@Controller('leaderboard')
export class LeaderboardController {
  constructor(private readonly store: SnapshotStore) {}

  /** DECISIONS.md #10. Reads only the in-memory snapshot, never the database (#3, #14). */
  @Get()
  get(@Headers('x-player-id') playerIdHeader: string | string[] | undefined): LeaderboardResponse {
    const snapshot = this.store.current();
    if (!snapshot) {
      // DECISIONS.md #18: not ready until the first snapshot is built.
      throw new ServiceUnavailableException();
    }
    const response: LeaderboardResponse = {
      snapshotAt: snapshot.takenAt.toISOString(),
      top: snapshot.top.map(toEntry),
    };
    if (playerIdHeader === undefined) {
      return response;
    }
    // DECISIONS.md #22: a repeated header arrives as an array or a comma-joined string, both are invalid.
    if (typeof playerIdHeader !== 'string' || !ID_PATTERN.test(playerIdHeader)) {
      throw new BadRequestException('X-Player-Id must match ^[A-Za-z0-9_-]{1,64}$');
    }
    const me = snapshot.byPlayer.get(playerIdHeader);
    // DECISIONS.md #13: a player without points is not ranked.
    response.me = me
      ? { position: me.position, points: formatPoints(me.points) }
      : { position: null, points: '0.00' };
    return response;
  }
}
