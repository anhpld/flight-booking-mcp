# Data

There is no database. The whole state is one JSON document, `{bookings, customFlights, flightOverrides, idempotency, ticketSeq}`, written after every change to a file or an S3 object (`src/storage.ts`). Generated flights are not stored.

The document holds passenger names, birth dates and document numbers. Run one replica only: two would overwrite each other's bookings.

Session ids are in memory only, dropped 24 hours after their last use.
