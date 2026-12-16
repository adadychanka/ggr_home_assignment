// Drizzle schema, see docs/data-model.md. `npm run db:generate` turns it into SQL in ./drizzle.
// numeric has no precision or scale: stores any decimal exactly (DECISIONS.md #9).
// Constraint names are explicit: a violation logs the name (docs/data-model.md "Ограничения").
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Bet state: idempotency key and row lock per betId (DECISIONS.md #4, #5). */
export const bets = pgTable(
  'bets',
  {
    betId: text('bet_id').primaryKey(),
    playerId: text('player_id'),
    currency: text('currency'),
    stake: numeric('stake'),
    winAmount: numeric('win_amount'),
    // DECISIONS.md #12: rate at settlement time, rollback reuses stored points.
    rate: numeric('rate'),
    points: numeric('points').notNull().default('0'),
    settledAt: timestamptz('settled_at'),
    rolledBackAt: timestamptz('rolled_back_at'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('bets_points_check', sql`${t.points} >= 0`),
    check('bets_rate_check', sql`${t.rate} > 0`),
    check('bets_state_check', sql`${t.settledAt} IS NOT NULL OR ${t.rolledBackAt} IS NOT NULL`),
    // Settlement fields are all set or all empty: a settled after a rollback mark fills in every one (DECISIONS.md #5).
    check(
      'bets_settlement_fields_check',
      sql`num_nulls(${t.playerId}, ${t.currency}, ${t.stake}, ${t.winAmount}, ${t.rate}, ${t.settledAt}) IN (0, 6)`,
    ),
  ],
);

/** Append-only ledger of point changes (DECISIONS.md #15). */
export const scoreEntries = pgTable(
  'score_entries',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    betId: text('bet_id')
      .notNull()
      .references(() => bets.betId),
    playerId: text('player_id').notNull(),
    kind: text('kind', { enum: ['settle', 'rollback'] }).notNull(),
    points: numeric('points').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('score_entries_bet_id_kind_key').on(t.betId, t.kind),
    check('score_entries_kind_check', sql`${t.kind} IN ('settle', 'rollback')`),
    check(
      'score_entries_points_sign_check',
      sql`(${t.kind} = 'settle' AND ${t.points} > 0) OR (${t.kind} = 'rollback' AND ${t.points} < 0)`,
    ),
  ],
);

/** Current points per player: sum of their entries, source of the leaderboard snapshot (DECISIONS.md #3). */
export const playerScores = pgTable(
  'player_scores',
  {
    playerId: text('player_id').primaryKey(),
    points: numeric('points').notNull(),
    // DECISIONS.md #6: breaks ties; not null, or NULLs would sort last and silently drop a player.
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('player_scores_points_check', sql`${t.points} >= 0`),
    // DECISIONS.md #6, #13: the snapshot reads players in ranking order, only points > 0.
    // nullsFirst: Postgres default for DESC, so a plain `ORDER BY points DESC` can use the index.
    index('player_scores_ranking_idx')
      .on(t.points.desc().nullsFirst(), t.updatedAt.asc(), t.playerId.asc())
      .where(sql`${t.points} > 0`),
  ],
);
