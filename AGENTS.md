# AGENTS.md

"Bet tournament" service: NestJS 12 + PostgreSQL + RabbitMQ. Consumes `bet.settled` and `bet.rollback` events, awards points, serves the leaderboard at `GET /leaderboard`.

## Sources of truth

Read what you need before changing code. The documentation is in Russian.

| File | Contents |
|---|---|
| `DECISIONS.md` | All decisions and their reasons. Referenced as `DECISIONS.md #5` (in Russian docs: «Р5») |
| `docs/tech-design.md` | Modules, RabbitMQ topology, settled/rollback/leaderboard flows, invariants |
| `docs/flows.md` | Main flows in plain language, with examples |
| `docs/data-model.md` | Tables, columns, indexes, relations, constraints, grants |
| `docs/tech-stack.md` | Why each library was chosen |
| `docs/roadmap.md` | Implementation iterations and the mocks still in place |

If a task contradicts `DECISIONS.md` or `docs/tech-design.md`, stop and ask. Never change a decision silently.

## Commands

```bash
npm ci                     # dependencies
npm run start:dev          # run locally; needs `docker compose up -d postgres rabbitmq` and .env from .env.example
npm run check              # typecheck + lint + format:check + test:unit + db:check
npm run typecheck          # tsc --noEmit, covers src, test, scripts
npm run lint               # ESLint, warnings fail too
npm run format:check       # Prettier check over src, test, scripts
npx prettier --write <files>  # format your own files only. `npm run format` rewrites all of src, test and scripts: do not run it
npm run test:unit          # src/**/*.spec.ts, no Docker
npm run test:int           # test/**/*.int-spec.ts, Testcontainers, needs Docker
npm test                   # everything
npm run db:generate        # SQL migration from src/db/schema.ts into drizzle/
npm run db:check           # fails if schema.ts has changes without a migration
npm run producer -- normal # end-to-end check against a running stack (also `edge`)
docker compose up --build  # whole environment
```

A Claude Code hook (`.claude/settings.json`) runs Prettier and `eslint --fix` on every file you edit and reports remaining lint errors back to you. Fix them right away.

## Before saying "done"

1. `npm run check` passes.
2. Changed `src/db`, event handling, scoring or the leaderboard: also `npm run test:int`.

Report results as they are. A test fails: show the output. A step was not run: say so.

## Task boundaries

- Do only what was asked. Do not refactor neighbouring code, rename or reformat other files.
- Found a problem outside the task: describe it in the answer, do not fix it.
- Libraries listed in `docs/tech-stack.md` are already approved: install them without asking.
- Any other new dependency only after approval. Then add a line to `docs/tech-stack.md`.
- Do not change event schemas:
  - settled: `{ betId, playerId, currency, stake, winAmount, settledAt }`, given by the assignment;
  - rollback: `{ betId, rolledBackAt }`, #5.
- Do not add anything from `docs/tech-design.md` → "Вне скоупа" (out of scope): Redis, settlement versions, multiple tournaments, authentication, consumer pause.

## Domain invariants

IMPORTANT: money and points are `decimal.js` in code and `numeric` in Postgres only. Never `number`, `parseFloat`, `Number()`, `float`, `double` (#9). ESLint enforces part of this.

- Drizzle: `numeric` without `mode: 'number'` or `mode: 'bigint'`. The value comes as a string; turn it into `new Decimal(...)` right away.
- Points in the API: `points.toFixed(2, Decimal.ROUND_DOWN)`. decimal.js rounds `ROUND_HALF_UP` by default, which breaks #9.

1. Amounts in events are strings matching `^\d+(\.\d+)?$`, at most 40 characters; a JSON number or `"1e5"` is an invalid event (#8, #19). `betId`, `playerId` and `X-Player-Id` match `^[A-Za-z0-9_-]{1,64}$` (`ID_PATTERN` in `src/shared/ids.ts`, #22).
2. The idempotency key is `betId`. At most one `settle` and one `rollback` entry per bet (#4, #15).
3. `score_entries` is append-only: no `UPDATE` and no `DELETE` (#15).
4. `bets`, `score_entries`, `player_scores` change in one transaction. Ack only after commit or after a confirmed publish of a copy to `.retry` (#16).
5. Player points change atomically: `points = points + $1`. Do not read, compute in code and write back.
   Set `updated_at = now()` explicitly on every `UPDATE` (including `ON CONFLICT DO UPDATE`) of `bets` and `player_scores` (#6).
6. Rollback subtracts the stored `bets.points`. Do not recompute with the current rate (#12).
7. A rollback before settled leaves a mark. A settled after the mark fills in all settlement fields, including the rate, with 0 points (#5).
8. `GET /leaderboard` never queries the database, only the in-memory snapshot (#3, #14).
9. Ranking order: `points DESC, updated_at ASC, player_id ASC`. Only `points > 0` is ranked (#6, #13).
10. RabbitMQ messages:
    - invalid event or unknown currency → `nack` without requeue → DLQ (#7, #8);
    - transient error (connection loss, timeout, transaction conflict) → copy to `.retry`, ack after the publish is confirmed (#16, #20);
    - permanent DB error or a bug in code → `nack` without requeue → DLQ (#20);
    - an immediate `nack` with requeue is forbidden;
    - all queues are quorum, dead-lettering is at-least-once (#21).
11. Do not remove or weaken the CHECK constraints and the foreign key from `docs/data-model.md`. A test fails on a constraint: fix the code, not the constraint.
    Compare a duplicate settled by value (`Decimal`, instant in time), not as strings (#8).

## Security (#19)

- Never log the full body of an incoming event. Only the error reason, size and `betId` truncated to 64 characters.
- Pass caught errors through `describeError(err)` (`src/shared/log-error.ts`) before logging: Drizzle puts query params (event fields) into the error message and hides Postgres `code`/`constraint` in `cause`.
- Passwords and connection strings come from env only. Do not log them or put them in code.
- The service connects to the database as `tournament_app`. Never grant it `UPDATE`, `DELETE` or DDL on `score_entries`.
- Do not expose Postgres and RabbitMQ ports in compose: `127.0.0.1` only.

## Modules

| Module | Does | Must not import |
|---|---|---|
| `scoring` | Conversion, idempotency, rollback, writes to the three tables | RabbitMQ, HTTP, controllers, `messaging` |
| `ingestion` | Subscription, `zod` validation, calls `scoring`, ack/nack/retry | Scoring rules, SQL |
| `leaderboard` | Snapshot once a second (`@Interval`), controller | `scoring`, `ingestion`, `messaging`, RabbitMQ |
| `messaging` | RabbitMQ connection, channels, exchange/queue topology | `scoring`, `ingestion`, `leaderboard`, `db` |
| `config` | Env via `zod`, the service does not start on bad config | — |
| `db` | Connection pool, Drizzle schema | Scoring rules, `messaging` |
| `health` | `/health/live`, `/health/ready` (#18) | Database, RabbitMQ |
| `shared` | Pure cross-module helpers (`ID_PATTERN`, `describeError`) | Domain logic, I/O, other modules |

ESLint (`no-restricted-imports` in `eslint.config.mjs`) enforces most of these boundaries.

Error contract `scoring` → `ingestion` (#20): `scoring` throws `UnknownCurrencyError` or `TransientError` and classifies database errors by SQLSTATE itself. `ingestion` looks only at the type: `TransientError` → `.retry`, anything else → DLQ.

- DB schema lives in `src/db/schema.ts`, including CHECK and FK. `npm run db:generate` creates the migration. Never edit committed migrations; a change is a new file.
- drizzle-kit does not generate `GRANT` for `tournament_app`. A new table also needs a hand-written migration `drizzle-kit generate --custom` with the grants from `docs/data-model.md`.
- A migration must work with the previous code version: add first, remove only in the next release (#17).

## Tests

- Unit tests sit next to the code: `src/**/*.spec.ts`. Integration tests: `test/**/*.int-spec.ts`, real Postgres and RabbitMQ via Testcontainers. Do not mock the database or the broker in integration tests.
- New behaviour comes with tests: the main scenario and the edge cases from the matching decision in `DECISIONS.md`.
- An integration test for writes checks the invariants from `docs/data-model.md`: player points = sum of entries; sum of entries per bet = `bets.points`, or 0 if the bet is rolled back.
- Run race tests many times, not once.

## Code style

- TypeScript `strict`, no `any`, no `as` to bypass types (`as const` is fine).
- Formatting and linting follow `.prettierrc` and `eslint.config.mjs`. Format only your own changes.
- An `eslint-disable` needs a reason after `--`. Unused disables fail lint.
- Language: only documentation is in Russian: `README.md`, `DECISIONS.md`, `docs/` with diagrams. Everything else is in English: code, names, comments (configs and scripts too), error, log and API messages, test names, commit messages, this file.
- Reference documentation from code by number, without quoting Russian text: `DECISIONS.md #12`.
- Logs go through `nestjs-pino`, with `betId` and `playerId`. `console.log` only in one-off scripts (`migrate`, producer).
- A comment explains "why" and references the decision: `// DECISIONS.md #12: rollback uses stored points`.
- Configs: leave a short comment on anything non-obvious.

## Documentation

Changing behaviour: update the docs in the same commit.

- A new decision gets the next number at the end of `DECISIONS.md`. Never renumber existing ones.
- Modules, flows, topology: `docs/tech-design.md`. Tables: `docs/data-model.md`. Externally visible behaviour: `docs/flows.md` as well.
- Diagrams: edit `docs/diagrams/*.d2`, run `docs/diagrams/render.sh`, commit both `.d2` and `.svg`.

## Git

- Commit only when asked. Do not push.
- Message: English, imperative mood, body is a list of changes.
- Never commit `.env` or secrets.

## When to ask

- A requirement is ambiguous or contradicts `DECISIONS.md`.
- An event schema, the public API or a dependency needs to change.
- Tests fail for a reason unrelated to the task.
