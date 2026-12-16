You are reviewing iteration 1 of a NestJS + PostgreSQL + RabbitMQ service in this repository. Read-only review: do not edit, create or delete any file, do not run git commands that change state, do not install anything.

## What to review

The diff since the base commit: `git diff 5b26bc1`.

## Sources of truth

Read before judging the code:

- `AGENTS.md`: rules and domain invariants.
- `docs/plans/2026-12-16-iteration-1.md`: the plan this diff implements.
- `docs/roadmap.md`, section «И1»: scope and the mocks that are intentionally left in place.
- `DECISIONS.md`, `docs/tech-design.md`, `docs/data-model.md`: decisions and design (in Russian).

Mocks listed in the roadmap for iteration 1 are intentional. Do not report them: no rollback consumer, every processing error goes to the DLQ, no `.retry` queues, a single Postgres and RabbitMQ user, migrations run at app start, no rate limit.

## What to look for

Most important first:

1. Lost or double-counted points: idempotency by `betId`, the transaction around `bets`, `score_entries`, `player_scores`, ack only after commit, races between parallel events.
2. Money precision: any `number`, `Number()`, `parseFloat`, float types, or wrong rounding (`ROUND_DOWN` to 2 places in the API).
3. Message handling: an invalid event, unknown currency or thrown error must be nacked without requeue and end up in the DLQ. No hot requeue loop.
4. Leaderboard: never touches the database on request, ranking order `points DESC, updated_at ASC, player_id ASC`, only `points > 0`, correct 400/503 cases.
5. Divergence from `DECISIONS.md` or `docs/tech-design.md`, and tests that do not actually prove what their name says.

Skip style nits that ESLint or Prettier would catch.

## Output format

Markdown. One section per finding, most severe first:

```
### <short title>
- Severity: critical | important | minor
- Location: path/to/file.ts:LINE
- Problem: what is wrong and the concrete input or sequence of events that breaks it.
- Suggested fix: one or two sentences.
```

End with a section `### Verdict` with one line: `ready`, `ready after fixes` or `not ready`.
If there are no findings, say so explicitly and still give the verdict.
