import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { type StartedPostgres, startPostgres } from './support/containers';

const migrationsFolder = join(__dirname, '..', 'drizzle');

// DECISIONS.md #15, #17, #19: tournament_migrator owns schema, tournament_app has least privileges.
describe('Postgres roles and grants (DECISIONS.md #15, #17, #19)', () => {
  let pg: StartedPostgres | undefined;
  let appPool: Pool | undefined;

  const db = (): Pool => {
    if (!appPool) throw new Error('appPool is not started');
    return appPool;
  };

  beforeAll(async () => {
    pg = await startPostgres();
    appPool = new Pool({ connectionString: pg.url });
  });

  afterAll(async () => {
    await appPool?.end();
    await pg?.container.stop();
  });

  it('allows tournament_app to insert, select and update bets and player_scores, and insert/select score_entries', async () => {
    await db().query(
      `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, rate, points, settled_at)
       VALUES ('b-role-ok', 'p-role-ok', 'USD', 10, 25, 1, 25, now())`,
    );
    await db().query(
      `UPDATE bets SET rolled_back_at = now(), updated_at = now() WHERE bet_id = 'b-role-ok'`,
    );
    const entry = await db().query<{ id: string }>(
      `INSERT INTO score_entries (bet_id, player_id, kind, points)
       VALUES ('b-role-ok', 'p-role-ok', 'settle', 25)
       RETURNING id`,
    );
    expect(entry.rows[0]?.id).toBeDefined();

    await db().query(`INSERT INTO player_scores (player_id, points) VALUES ('p-role-ok', 25)`);
    await db().query(
      `UPDATE player_scores SET points = points - 25, updated_at = now() WHERE player_id = 'p-role-ok'`,
    );

    const selected = await db().query<{ points: string }>(
      `SELECT points FROM player_scores WHERE player_id = 'p-role-ok'`,
    );
    expect(selected.rows[0]?.points).toBe('0');
  });

  it('denies UPDATE and DELETE on score_entries to tournament_app (DECISIONS.md #15, #19)', async () => {
    await db().query(
      `INSERT INTO bets (bet_id, player_id, currency, stake, win_amount, rate, points, settled_at)
       VALUES ('b-append-only', 'p-append-only', 'USD', 10, 50, 1, 50, now())`,
    );
    await db().query(
      `INSERT INTO score_entries (bet_id, player_id, kind, points)
       VALUES ('b-append-only', 'p-append-only', 'settle', 50)`,
    );

    await expect(
      db().query(`UPDATE score_entries SET points = 999 WHERE bet_id = 'b-append-only'`),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      db().query(`DELETE FROM score_entries WHERE bet_id = 'b-append-only'`),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(db().query(`TRUNCATE score_entries`)).rejects.toMatchObject({ code: '42501' });
  });

  it('denies DELETE on bets and player_scores, DDL, and drizzle metadata access to tournament_app', async () => {
    await expect(db().query(`DELETE FROM bets WHERE bet_id = 'b-role-ok'`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      db().query(`DELETE FROM player_scores WHERE player_id = 'p-role-ok'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(db().query(`CREATE TABLE public.unauthorized_tbl (id int)`)).rejects.toMatchObject(
      { code: '42501' },
    );
    await expect(db().query(`ALTER TABLE bets ADD COLUMN evil text`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(db().query(`SELECT * FROM drizzle.__drizzle_migrations`)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('allows tournament_migrator to re-run migrations idempotently', async () => {
    if (!pg) throw new Error('pg is not started');
    const migratorPool = new Pool({ connectionString: pg.migratorUrl });
    try {
      await expect(migrate(drizzle(migratorPool), { migrationsFolder })).resolves.toBeUndefined();
    } finally {
      await migratorPool.end();
    }
  });
});
