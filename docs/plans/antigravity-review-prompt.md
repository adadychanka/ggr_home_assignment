You are reviewing iteration 2 (rollback) of a NestJS + PostgreSQL + RabbitMQ service in this repository. Read-only review: do not edit, create or delete any file, do not run git commands that change state, do not install anything.

## What to review

The diff since the base commit: `git diff 4189402`.

## Sources of truth

Read before judging the code:

- `AGENTS.md`: rules and domain invariants.
- `docs/plans/2026-12-17-iteration-2.md`: the plan this diff implements.
- `docs/roadmap.md`, section «И2»: scope and the mocks that are intentionally left in place.
- `DECISIONS.md`, `docs/tech-design.md`, `docs/data-model.md`: decisions and design (in Russian).

Mocks listed in the roadmap for iteration 2 are intentional. Do not report them: every processing error goes to the DLQ, no `.retry` queues, a single Postgres and RabbitMQ user, migrations run at app start, no rate limit.

Two deliberate deviations from the plan are already accepted:
- In `scripts/producer.ts`, rollback-before-settled events in `edge` are sent in an earlier batch 1 second before the rest so the mark path actually runs in compose.
- In `test/scoring.int-spec.ts`, the "subtracts stored points after the rate changed" test starts a second Nest module with `EUR=1.10` in env instead of a hand-built `ConfigService`.

## What to look for

Most important first:

1. Rollback correctness: rollback subtracts the stored `bets.points` (never recomputes with the current rate, #12) and does so at most once per bet; settled and rollback of the same bet work in any order and in parallel; rollback before settled leaves a mark and a later settled fills every settlement field with 0 points (#5).
2. Lost or double-counted points: idempotency by `betId`, the transaction around `bets`, `score_entries`, `player_scores`, ack only after commit, races between parallel events.
3. Money precision: any `number`, `Number()`, `parseFloat`, float types, or wrong rounding (`ROUND_DOWN` to 2 places in the API).
4. Message handling: an invalid event, unknown currency or thrown error must be nacked without requeue and end up in the DLQ. No hot requeue loop. Rollback uses its own channel (`rollback`).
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
