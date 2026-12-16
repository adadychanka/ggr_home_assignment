### "Settles a valid event and acks it" does not verify acknowledgment
- Severity: important
- Location: [test/ingestion.int-spec.ts:106](file:///Users/artsiom/Work/ggr_home_assignment/test/ingestion.int-spec.ts#L102-L108)
- Problem: `checkQueue(QUEUES.settled).messageCount` only reports ready messages (`messages_ready`), not unacknowledged messages (`messages_unacknowledged`). As soon as RabbitMQ delivers the message to the consumer—before `handle()` finishes and even if `channel.ack()` were never sent—`messageCount` is already `0`. Because `waitFor` exits as soon as the `bets` row commits in Postgres, this test passes even if the message remains permanently unacked in flight.
- Suggested fix: Poll `rabbitmqctl list_queues -q --no-table-headers name messages_ready messages_unacknowledged` (already used in the same file at [test/ingestion.int-spec.ts:79](file:///Users/artsiom/Work/ggr_home_assignment/test/ingestion.int-spec.ts#L79-L86)) until both `messages_ready` and `messages_unacknowledged` for `tournament.bet-settled` are `0`.

### `defaultSubscribeErrorBehavior: NACK` is not exercised by the error test
- Severity: minor
- Location: [test/ingestion.int-spec.ts:129](file:///Users/artsiom/Work/ggr_home_assignment/test/ingestion.int-spec.ts#L129-L140)
- Problem: The test mocks `ScoringService.settle` to reject, which is caught inside `SettledConsumer.handle` ([src/ingestion/settled.consumer.ts:66](file:///Users/artsiom/Work/ggr_home_assignment/src/ingestion/settled.consumer.ts#L66-L81)) and turned into an explicit `return new Nack(false)`. The exception never reaches `@golevelup/nestjs-rabbitmq`, so removing `defaultSubscribeErrorBehavior: MessageHandlerErrorBehavior.NACK` from [src/messaging/messaging.module.ts:21](file:///Users/artsiom/Work/ggr_home_assignment/src/messaging/messaging.module.ts#L21) (reverting to the library's `REQUEUE` hot loop for uncaught handler errors) would not fail any test.
- Suggested fix: Add a test that throws out of `SettledConsumer.handle` itself (e.g., spying on the consumer's `handle` method or `decodeSettled`) and verifies the message still lands in the DLQ once without requeue.

### Flaky millisecond comparison in `bumps player updated_at on a new win`
- Severity: minor
- Location: [test/scoring.int-spec.ts:170](file:///Users/artsiom/Work/ggr_home_assignment/test/scoring.int-spec.ts#L164-L171)
- Problem: Postgres `timestamptz` has microsecond resolution, but `pg` converts it into a JS `Date` with millisecond resolution. Because the two `scoring().settle(...)` calls execute back-to-back with no delay, if both transactions start within the same 1 ms wall-clock tick on a fast machine, `first.getTime()` and `second.getTime()` are equal and `toBeGreaterThan` fails intermittently even though `updated_at` was bumped.
- Suggested fix: Backdate `player_scores.updated_at` in SQL (e.g., `now() - interval '1 minute'`) before the second `settle()`, or insert a short delay (> 1 ms) between the two calls.

### Verdict
ready after fixes
