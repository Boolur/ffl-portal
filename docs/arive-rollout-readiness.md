# Phase 1 rollout preview

Open **Arive Integration** as an active Admin III. Pilot mode is optional for the preview. The settings below the report are separate operational tools. Leave staff collection, application, and enrollment off during this phase.

## Reading the report

- **Refresh preview** compares current BISU records with the last complete Pilot observations. It never queues work or requests anything from Arive. Each filter, page, or refresh reads a new consistent snapshot. Check the displayed time when comparing results.
- The population includes staff Pipeline and Restructures, plus Fundings in the last 90 days and undated Fundings. Archived staff records are outside this comparison. Practice registrations, shared test submissions, and explicit exclusions appear only in the Excluded filter. Match totals can therefore differ from unfiltered Pilot counts.
- Select an intersection to inspect a folder change or the unmatched count to investigate missing or unsafe links. Every proposed move requires review. A return from a manual restructure needs separate confirmation. A projected destination never authorizes a restoration, archive, or financial change.
- **Would change** denotes visible Pilot differences on a verified file with no hold. Field counts overlap. Loan comparisons describe the effect of showing Pilot data to staff. They are not an execution plan for the previous staff writer. In particular, keep loan purpose and lender product distinct before enabling shared updates.
- **On hold** includes identity, funding, routing, and operator exceptions, plus stale data. A failed check, a future timestamp, or a check older than 60 seconds (one hour for Pilot Fundings or archives) holds a comparison. The last good result can be shown for context. Staff Pipeline coverage always uses the 60-second threshold regardless of the projected destination.
- The field selector distinguishes stage changes from date changes. Personal contact details, property addresses, amounts and free text are masked. The notes group covers only changes to the three mapped pipeline fields. The collector retains all eight structured headers.
- The request panel counts Pilot request starts, including retries, across raw and compacted history. Cadence describes the latest interval per matched staff Pipeline loan. Only valid source-to-screen note samples measure delivery time. Missing samples give no assurance about a one-minute target.

## Isolation and validation

The Pilot and staff workers use the same complete loan read sequence and structured note mapping. Their storage and publication rules remain separate. Pilot owns scheduled collection while enabled. The older staff worker checks ownership before reads and again before publication. Pausing Pilot does not enable any staff control.

The report rechecks the active admin and reads one repeatable, database-enforced read-only transaction. There is no apply action, migration, new schedule, data backfill, or external request for this preview. The operator panels mount only when expanded.

Before a later cutover, review unresolved identities, routing, payment protections, and field semantics. Verify source-to-screen timing with synthetic changes. Rehearse a Standard Junior saving an open form during Pilot updates. The isolated PostgreSQL acceptance test covers staff continuity, access revocation, credential rotation, test exclusion and a private funding projection. Reverting this release requires no data reversal.
