### `edge` producer can mark players as passed before their duplicates and rollbacks are processed
- Severity: minor
- Location: scripts/producer.ts:169
- Problem: In `edge()` ([producer.ts](file:///Users/artsiom/Work/ggr_home_assignment/scripts/producer.ts#L103-L130)), each of the 10 players has their two counting events (`win` and the first `dup`) published first, followed by 10 non-counting events (two duplicate `dup` events, `after` settled+rollback, `first` settled-after-mark, `twice` settled+double rollback, and `lost` settled+rollback). Immediately after just `win` and the first `dup` commit, the player's score already equals `wanted(expected, playerId)`. Because `publishAndCheck` removes a player from `pending` on the first matching poll (`if (me?.points === wanted(expected, playerId)) pending.delete(playerId)`) and never polls them again, a snapshot firing between `dup` and the player's subsequent rollback/duplicate events will permanently accept that player even if a later duplicate, rollback, or settled-after-mark event corrupts their score.
- Suggested fix: After `pending` empties (once even the trailing `hot` batch is reflected in a snapshot), wait one snapshot interval (~1.1 s) and run a final verification pass over all `players` confirming every player still matches `wanted(expected, playerId)`. Alternatively, publish each player's `win` event last and require a full pass with zero mismatches before exiting.

### Verdict
ready
