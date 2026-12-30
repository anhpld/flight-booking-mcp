# An idempotency key never returns a booking of different content

## Problem
`createBooking` returns the stored booking for any `idempotencyKey` it has seen, without looking at the request.
Callers pick keys such as `chat-vj926-eco-1`, so two customers (or two chats) that choose the same key get the
first customer's booking back: run 11 returned run 10's PNR `7L8MDR`, run 12 returned run 7's `6CK2DV`. The replay
also skips the dry-run rule, so it looks like a booking made without confirmation, and it shows one person's
passenger data to another.

## Rule
- When a booking is made with an `idempotencyKey`, the service stores the key together with a fingerprint of the request:
  segments (flightId, fareCode), passengers as sent, contact. `dryRun` and the key are not part of it.
- A key replays only when the new request has the same fingerprint. The check stays in the existing replay branch at the
  top of `createBooking`, so a replay never depends on today's availability or on a flight that has closed since.
- Same key, different fingerprint: fail with `IDEMPOTENCY_KEY_REUSED` (not retryable). Nothing is booked. The message
  tells the caller to use a new key for a new booking.
- A replay of the same request still needs no new dry run and returns `idempotentReplay: true`.
- Keys stored before this change have no fingerprint: they replay as before (no migration, old state files load).

## Contract and docs
- `contract/error-codes.json`: add `IDEMPOTENCY_KEY_REUSED`.
- `registry_docs/create_booking.md`: error table row; the key must be new for every new booking.
- The `idempotencyKey` field description says the key is tied to the booking content.

## Tests
- Same key and same content: replay, same PNR, `idempotentReplay`.
- Same key, other passenger: `IDEMPOTENCY_KEY_REUSED`, nothing stored.
- Same key, other flight: `IDEMPOTENCY_KEY_REUSED`.
- A key stored without a fingerprint (older state) still replays.
- The contract test triggers the new error code.
