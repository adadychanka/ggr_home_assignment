import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';

export const TOP_SIZE = 100;

export interface RankedPlayer {
  position: number;
  playerId: string;
  points: Decimal;
}

/** DECISIONS.md #3: top-100 and every player's place come from one snapshot, so they always agree. */
export interface Snapshot {
  takenAt: Date;
  top: RankedPlayer[];
  byPlayer: Map<string, RankedPlayer>;
}

/** Rows must already be in ranking order (DECISIONS.md #6): the position is the row number. */
export function buildSnapshot(
  rows: { playerId: string; points: string }[],
  takenAt: Date,
): Snapshot {
  const ranked = rows.map((row, i): RankedPlayer => ({
    position: i + 1,
    playerId: row.playerId,
    points: new Decimal(row.points),
  }));
  return {
    takenAt,
    top: ranked.slice(0, TOP_SIZE),
    byPlayer: new Map(ranked.map((p) => [p.playerId, p])),
  };
}

/** Holds the current snapshot. A new one replaces the old by one reference swap: a reader sees one or the other. */
@Injectable()
export class SnapshotStore {
  private snapshot: Snapshot | undefined;

  current(): Snapshot | undefined {
    return this.snapshot;
  }

  replace(next: Snapshot): void {
    this.snapshot = next;
  }
}
