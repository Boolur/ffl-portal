# Pilot request history

The scheduled leadership collector runs log maintenance independently of file reads. It makes no additional Arive calls. A maintenance error leaves uncommitted rows in place and writes a generic warning. The next tick continues from the last committed cursor. The SQL function holds a private maintenance lock only for its own batch. It does not take the provider admission lock or the loan publication lock.

## Data kept

Only new, completed company `PILOT_FAST_GET` requests with status 200, valid timing below five seconds, and expired leases can be summarized. Both start and finish must be more than five minutes old. The live dashboard and health checks read more recent data. Older history, staff requests, retries, long responses, incomplete reads, and errors keep their existing retention.

Each UTC minute keeps the request count, response and elapsed time totals and maxima, and an exact list of request start times for each connection and key fingerprint. A signed two-byte offset plus 30,000 gives the millisecond in the minute. Equal timestamps are separate requests. The summary replaces per-request IDs and individual response times for eligible successes. Only full minutes older than the maximum 365-day allowance window expire.

The shared provider budget counts raw records and compacted minutes in a single database snapshot for windows longer than 180 seconds. Only the first partial minute needs decoding. The local operator budget continues to exclude the fast Pilot lane. A missing or invalid usage result blocks the affected request.

## Release and rollback

The migration starts disabled and places the cursor at installation. Deploy the readers before enabling compaction. Confirm that older workers have drained before relying on shared quotas longer than five minutes. The database owner can set `enabled` on the singleton row of `bisu_pilot_private.compaction_state`. Never move the cursor backward into old activity. The collector runs at most two transactions of 4,000 receipts each per minute. A filled batch resumes at the last processed millisecond.

To pause maintenance without stopping Pilot reads, set only that singleton's `enabled` to false. Preserve both the summary tables and the combined usage reader on rollback. A build that counts only raw records can undercount a long provider window after compaction begins.

Check `last_run_at`, `last_batch`, `cursor_at` and `moved_count` on the singleton. With steady traffic the cursor should trail by around five to seven minutes. Measure logical retained bytes per completed minute separately from the database's allocated disk space. PostgreSQL reuses freed pages over time. Compaction does not reclaim the original file on disk or prevent the initial write and transaction logging.

## Verification

Run `node src/scripts/verifyPilotLogCompaction.mjs <absolute-path-to-pglite>` against the disposable PostgreSQL fixture. It checks duplicate timestamps, quota boundaries, isolation, rollback, replay, access privileges, timing summaries, expiration and pause. After activation compare the usage function against a fixed time window observed before the batch. Confirm the collector's per-loan intervals, error counts and staff sync controls separately.
