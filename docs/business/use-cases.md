# Use cases

| Id | Actor | Goal | Tools |
|----|-------|------|-------|
| UC-1 | Operator | Install this server on the Tool Registry | Publish, Setup |
| UC-2 | Customer | Find an airport or the routes from it | `list_airports` |
| UC-3 | Customer | Compare flights and fares | `search_flights`, then `get_flight` |
| UC-4 | Customer | Choose a seat | `get_seat_map` |
| UC-5 | Customer | Book | `create_booking` with `dryRun: true`, then without |
| UC-6 | Customer | Check a booking | `get_booking` |
| UC-7 | Customer | Cancel and know the refund | `get_booking`, then `cancel_booking` |
