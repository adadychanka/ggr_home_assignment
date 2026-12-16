import { Pool } from 'pg';
import { type StartedPostgres, startPostgres } from './support/containers';

// docs/data-model.md "Ограничения": the database is the second line of defence.
describe('Database schema', () => {
  let pg: StartedPostgres | undefined;
  let pool: Pool | undefined;

  const db = (): Pool => {
    if (!pool) throw new Error('pool is not started');
    return pool;
  };

  const settledBet = (betId: string): Promise<unknown> =>
    db().query(
      `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, rate, points, settled_at)
       VALUES ($1, 'p1', 'USD', 10, 20, 1, 20, now())`,
      [betId],
    );

  beforeAll(async () => {
    pg = await startPostgres();
    pool = new Pool({ connectionString: pg.url });
  });

  afterAll(async () => {
    await pool?.end();
    await pg?.container.stop();
  });

  it('rejects a settle entry with non-positive points', async () => {
    await settledBet('b-sign');
    await expect(
      db().query(
        `INSERT INTO score_entries (bet_id, player_id, kind, points) VALUES ('b-sign', 'p1', 'settle', 0)`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'score_entries_points_sign_check' });
  });

  it('rejects an unknown entry kind', async () => {
    await settledBet('b-kind');
    await expect(
      db().query(
        `INSERT INTO score_entries (bet_id, player_id, kind, points) VALUES ('b-kind', 'p1', 'bonus', 1)`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'score_entries_kind_check' });
  });

  it('rejects a second settle entry for the same bet', async () => {
    await settledBet('b-dup');
    const insert = `INSERT INTO score_entries (bet_id, player_id, kind, points) VALUES ('b-dup', 'p1', 'settle', 20)`;
    await db().query(insert);
    await expect(db().query(insert)).rejects.toMatchObject({
      code: '23505',
      constraint: 'score_entries_bet_id_kind_key',
    });
  });

  it('rejects an entry for a missing bet', async () => {
    await expect(
      db().query(
        `INSERT INTO score_entries (bet_id, player_id, kind, points) VALUES ('missing', 'p1', 'settle', 1)`,
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects a bet with only some settlement fields', async () => {
    await expect(
      db().query(
        `INSERT INTO bets (bet_id, player_id, settled_at) VALUES ('b-partial', 'p1', now())`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bets_settlement_fields_check' });
  });

  it('rejects a bet without settled_at and rolled_back_at', async () => {
    await expect(db().query(`INSERT INTO bets (bet_id) VALUES ('b-empty')`)).rejects.toMatchObject({
      code: '23514',
      constraint: 'bets_state_check',
    });
  });

  it('rejects a non-positive rate', async () => {
    await expect(
      db().query(
        `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, rate, settled_at)
         VALUES ('b-rate', 'p1', 'USD', 1, 1, 0, now())`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bets_rate_check' });
  });

  it('rejects negative bet points', async () => {
    await expect(
      db().query(`INSERT INTO bets (bet_id, rolled_back_at, points) VALUES ('b-neg', now(), -1)`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'bets_points_check' });
  });

  it('accepts a rollback mark with defaults', async () => {
    const res = await db().query<{ points: string }>(
      `INSERT INTO bets (bet_id, rolled_back_at) VALUES ('b-mark', now()) RETURNING points`,
    );
    expect(res.rows[0]?.points).toBe('0');
  });

  it('rejects negative player points', async () => {
    await expect(
      db().query(`INSERT INTO player_scores (player_id, points) VALUES ('p-neg', -1)`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'player_scores_points_check' });
  });

  it('has the partial ranking index', async () => {
    const res = await db().query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'player_scores_ranking_idx'`,
    );
    const def = res.rows[0]?.indexdef ?? '';
    expect(def).toContain('(points DESC, updated_at, player_id)');
    expect(def).toContain('WHERE (points > ');
  });
});
