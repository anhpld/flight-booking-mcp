# Business rules

Fares, passenger, baggage, seat and refund rules are in `README.md`. These are the rules for tools:

- **BR-1 Tools return data.** No tool approves, refuses or authorizes. Booking and cancelling are the customer's own actions, made after an explicit yes.
- **BR-2 Guides match handlers.** Samples and codes in `registry_docs/` match the code. Codes live in `contract/error-codes.json`.
- **BR-3 Identifiers are earned.** `flightId` comes from `search_flights`, the PNR from `create_booking` or the customer. A failed lookup is `NOT_FOUND`.
- **BR-4 The server declares who can run each tool** in the `## Audience` row: `internal` (staff), token `none`.
- **BR-5 Lists expose pages.** Every success has `paging` and `total_page`. Every list fits on one page, so both are 1 and no tool takes a page argument.
- **BR-6 Dry run first.** `create_booking` with `dryRun: true` validates and prices without booking.
