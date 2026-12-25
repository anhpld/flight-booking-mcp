# Workflows

## Install

See `CONTRACT.md` section 7. Dockerfile path `./Dockerfile`. After every change to a tool or a guide: deploy, then run Setup or remote Sync again.

## Book

1. `search_flights`. The customer picks a flight and a fare for each direction.
2. Optional: `get_flight` for fare rules, `get_seat_map` for seats.
3. The agent asks for each passenger's details, document, extra baggage and seats, and a contact phone.
4. `create_booking` with `dryRun: true`. The agent reads back passengers, flights and total.
5. After an explicit yes, `create_booking` again without `dryRun` and with an `idempotencyKey`.

## Cancel

1. `get_booking` with the PNR and a passenger's full name.
2. The customer confirms.
3. `cancel_booking`. The agent tells the refund.
