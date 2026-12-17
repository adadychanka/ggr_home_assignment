-- Local development roles (DECISIONS.md #17, #19).
-- Postgres runs /docker-entrypoint-initdb.d scripts only on an empty data volume;
-- after changing roles, recreate the volume with `docker compose down -v`.
-- Passwords here are local placeholders; production uses secret management.

CREATE ROLE tournament_migrator LOGIN PASSWORD 'tournament_migrator';
CREATE ROLE tournament_app LOGIN PASSWORD 'tournament_app';

-- Use current_database() so the same script works in docker-compose ("tournament")
-- and Testcontainers (default "test").
DO $$
BEGIN
  -- tournament_migrator needs CREATE on the database to initialize the "drizzle" schema.
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO tournament_migrator', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO tournament_app', current_database());
END
$$;

ALTER SCHEMA public OWNER TO tournament_migrator;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tournament_app;
