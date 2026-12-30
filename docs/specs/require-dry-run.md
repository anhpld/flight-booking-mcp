# Require a dry run before a real booking (MCP channel)

## Problem
Runs 5 and 6 of the chat flow booked for real in the turn where the customer only sent passenger details
(`create_booking` with `dryRun:false`, never `dryRun:true`). The tool docs and INSTRUCTIONS say "call twice, wait for a yes",
but the planner skips the first call. The server is the only place that can enforce it for every client.

## Rule
- A real `create_booking` on the MCP channel needs a successful dry run of the same booking input in the last 30 minutes.
  Without one it fails with `DRY_RUN_REQUIRED` (not retryable) and nothing is booked. The message tells the caller to
  call again with `dryRun: true`, read the total back to the customer and wait for a yes.
- "Same booking input" = same segments (flightId, fareCode), same passengers (type, title, name, dateOfBirth, nationality,
  document, seats, extra baggage) and same contact. `idempotencyKey` and `dryRun` are not part of it.
- The dry-run record is kept in memory by the service, is consumed by the real booking (one dry run, one booking) and
  expires after 30 minutes of the service clock. A restart clears it; the caller then simply dry-runs again.
- An idempotent replay (same `idempotencyKey` already booked) returns the earlier booking and does not need a dry run.
- The WEB channel (admin web form) is not affected.

## Configuration
- `ServiceOptions.requireDryRun` (default `false`, so the service stays usable as a library and tests keep passing).
- `serviceFromEnv` turns it on unless `REQUIRE_DRY_RUN=false`.

## Contract and docs
- `contract/error-codes.json`: add `DRY_RUN_REQUIRED`.
- `registry_docs/create_booking.md`: error table row and the "Always call twice" rule note that the server enforces it.

## Tests
- Real booking without a dry run fails with `DRY_RUN_REQUIRED` and stores nothing.
- Dry run, then the same input for real: succeeds; a second real call with a new key fails again (record consumed).
- Dry run, then changed passenger data: fails.
- Dry run older than 30 minutes: fails.
- Replay with an existing `idempotencyKey` works without a dry run.
- Service with the option off (default) keeps current behaviour; WEB channel is not blocked.
