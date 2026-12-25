# Design

Class: **tool-server**. The tools run in this process. It does not relay to a device.

Pattern: tool-server façade in [`CONTRACT.md`](CONTRACT.md) section 2.

## Server

| Field | Value |
|-------|--------|
| `server_id` | `flight_booking` |
| Upstream | None. Flights are generated in this process and bookings are kept in its own store (file or S3). All data is fake. |
| Auth | None. No tool uses a connected account, so there is no `credentials_json`, no `PROVIDER_API_TOKEN`, and every Audience token is `none`. |

## Layer map

| Responsibility | Path |
|----------------|------|
| Entrypoint | `src/http.ts` (HTTP), `src/stdio.ts` (stdio) |
| Transport | `src/transport/mcp.ts` (HTTP), `src/server.ts` (stdio, MCP SDK) |
| Tools | `src/tools/index.ts`, input shape of `create_booking` in `src/schemas.ts` |
| Services | `src/service.ts`, `src/flights.ts`, `src/data.ts`, `src/storage.ts` |
| Errors | `src/errors/index.ts` |
| Bind | `src/bind/index.ts` |

The same process also serves a web page and its API (`src/web.ts`, `src/admin.ts`, `public/`). They share the service, not the MCP layers.

## Decisions

- Protocol version stays `2024-11-05` and the listen port stays 8000 until Weaver's registry client changes.
- The HTTP transport is hand-written. The registry client needs HTTP 200 for every JSON-RPC error, and the SDK transport answers 400, 404 or 406.
- Sessions live in memory for 24 hours after their last use. After a restart the client gets `-32000` and calls `initialize` again.
- Tool descriptions never contain today's date, because Setup stores them once. `list_airports` and `search_flights` return `today`, and `initialize` instructions carry it.
- Audience is `internal` (staff) for every tool. Bookings hold names, birth dates and document numbers, so they are not `anonymous`.
- `pnr`, and `flightId` in `create_booking`, declare no related tool. Otherwise Deep could make a booking to obtain a PNR, or book the first flight found without the customer choosing it.
- A failed id lookup is `NOT_FOUND`. The web API keeps `FLIGHT_NOT_FOUND` and `BOOKING_NOT_FOUND`.
- No code is retryable: there is no upstream that recovers by itself.
- A `list_airports` query with no match is `UNKNOWN_AIRPORT`, not an empty success.
- Unknown arguments are ignored rather than refused, because some MCP clients add their own fields.
- This server has a store, unlike the template: it is itself the system of record for its mock bookings.

## Non-goals

- Device WebSocket, pairing, edge catalog
- Tools named approve, authorize, or refuse
- A second provider in this repository
- Payment, or seat and baggage changes after booking

## Rollback

Redeploy the previous image and run Setup again, so the stored Docs and schemas match it. The state file format did not change. For a remote origin, sync `GET /register` again.
