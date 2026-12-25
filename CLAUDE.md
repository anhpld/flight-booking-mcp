# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A mock flight booking system exposed as an MCP server, so that an AI agent can serve a customer like an airline agent: search flights, let the customer choose, collect passenger details, documents, baggage and seats, then book. A web page runs in the same process and shares the same data, with a customer mode (search, book with a clickable seat map, look up bookings) and an admin mode (flights with time changes and seat blocking, bookings, seat occupancy). Airlines are Vietnam Airlines (VN), Bamboo Airways (QH) and Vietjet Air (VJ, low cost). Airports are real. Schedules, prices and bookings are fake, in VND.

The MCP side follows the **Weaver contract** (`CONTRACT.md`, copied unchanged from the Weaver template, like `contract/envelope.schema.json` and `scripts/check_contract.py`): do not edit those copies.

There is **no payment and no simulated clock**: `create_booking` confirms and tickets immediately (status `CONFIRMED` or `CANCELLED` only), and the MCP server exposes 7 customer tools only: `list_airports`, `search_flights`, `get_flight`, `get_seat_map`, `create_booking` (with `dryRun` to validate and price without booking), `get_booking`, `cancel_booking`. Seat and baggage changes after booking (`selectSeats`/`addBaggage` in the service) are not exposed. Management happens in the admin mode of the web page. Every passenger must carry a document (CCCD or passport; passport for international).

`README.md` (in Vietnamese) is the authoritative reference for business rules: pricing formula, fare types, passenger and title validation, baggage packages, refund rules, and the admin API table. Keep it in sync when behavior changes. `design.md` and `docs/` hold the design documents Weaver asks for; record user-visible changes in `docs/changelog/CHANGELOG.md`.

## Commands

```bash
npm install          # required first: tests and dev scripts fail with ERR_MODULE_NOT_FOUND without it
npm run build        # tsc -> dist/
npm start            # HTTP on port 8000: web page at /, /api, /admin/api, MCP at /mcp, /register, /health (needs build)
npm run start:stdio  # MCP over stdio, no web page (needs build)
npm run dev          # tsx watch src/http.ts
npm run typecheck    # tsc --noEmit
npm test             # tsx --test test/*.test.ts (node:test)
python3 scripts/check_contract.py --publish   # Weaver publish gate (Windows: py -3)
```

Run a single test file or a single test by name:

```bash
npx tsx --test test/service.test.ts
npx tsx --test --test-name-pattern="resolves Vietnamese" test/*.test.ts
```

There is no linter configured. Env vars (`PORT`, `HOST`, `MCP_AUTH_TOKEN`, `ADMIN_PASSWORD`, `ENABLE_ADMIN`, `DATA_FILE`, `S3_BUCKET`, `S3_KEY`, plus the standard AWS credential vars) are documented in the README and listed in `.env.example`. They are read only in `src/http.ts` and `src/config.ts`. `src/env.ts` (imported first by both entry points) loads `<project>/.env` if present, without overriding real env vars and skipping empty values.

## Architecture

All business logic lives in one class, `BookingService` (`src/service.ts`). Every entry point is a thin adapter over it:

- `src/tools/index.ts`: `TOOLS` defines the 7 MCP tools (description, zod schema, documented `outputs`, annotations, `run`) and `callTool` runs one. Success becomes `{success: true, ..., paging: 1, total_page: 1}`. A thrown `BookingError(code, message, details)` (`src/util.ts`) becomes `isError: true` with the failure envelope from `src/errors/index.ts`. Unknown tool, bad arguments and bugs throw `RpcError` (-32601, -32602, -32603) instead of an envelope. Never log arguments: they hold personal data.
  - Descriptions must be **static** (Weaver stores them once at Setup), so today's date is in the `today` field of `list_airports` / `search_flights` and in `instructions`, never in a description.
  - Some clients (e.g. n8n) ignore `instructions` and only read tool descriptions, so the key steps (ask instead of guessing, dry run + explicit yes in `create_booking`, confirm before `cancel_booking`) are repeated there.
  - `search_flights` output is trimmed by `compactLeg` (bookable fares only, no price breakdown or fees: those come from `get_flight`) to keep it small for the agent; `/api/flights` still returns the full result.
  - `x-datumbridge-related-tool` tells the Weaver planner where an argument comes from. It is left out on purpose for `pnr` and for `flightId` in `create_booking`, so the planner cannot book by itself.
- `src/errors/index.ts`: reads `contract/error-codes.json`. `FLIGHT_NOT_FOUND` and `BOOKING_NOT_FOUND` become `NOT_FOUND` on MCP. A `BookingError` whose code is not in that file is treated as a bug (-32603).
- `src/bind/index.ts`: joins `TOOLS` with `contract/tools.json` and the guides in `registry_docs/` into `LISTED_TOOLS` (what `tools/list` and `/register` return). The process does not start when the names differ or a guide is too long.
- `src/transport/mcp.ts`: `mcpRouter` serves `GET /register` and `POST /mcp`, written by hand because Weaver needs HTTP 200 for every JSON-RPC error and the SDK transport returns 400/404/406.
- `src/server.ts`: `createMcpServer(service)` puts the same tools on the SDK's `Server` for stdio, and `instructions(service)` scripts the booking conversation for the agent.
- `src/schemas.ts`: zod shapes shared by MCP and the web API. The `create_booking` input (`createBookingShape`) is validated by MCP and also by `POST /api/bookings`, so the two stay identical.
- `src/web.ts`: public customer JSON API at `/api/*` (search, flight, seat map, create booking with channel `WEB`, look up by PNR + last name). It also exports the shared `handle` wrapper that maps `BookingError` to HTTP status (404 for `*NOT_FOUND`, 409 for conflicts, else 400).
- `src/admin.ts`: `/admin/api/*` JSON endpoints (`admin*` service methods) behind optional Basic auth (user `admin`). `/admin/` redirects to `/#/admin/flights`.
- `public/`: the single page (`index.html` + `app.js`, hash router, UI text in Vietnamese). Styling is Tailwind v4 loaded from a CDN in the browser (`<style type="text/tailwindcss">` holds the few `@apply` component classes such as `.card`, `.btn`, `.seat-*`); there is no CSS file and no build step. Customer routes `#/search` (one way or round trip: `trip=rt&ret=`, then `outId`/`outFare` once the outbound is picked), `#/book` (`flightId`/`fare`, plus `retId`/`retFare` for the return leg), `#/trips`, `#/trip/:pnr` call `/api`. Admin routes `#/admin/*` call `/admin/api`.
- `public/openapi.yaml` documents the customer `/api` only (hand-written OpenAPI 3.1, examples taken from real responses); `public/docs/index.html` renders it at `/docs` with Scalar from a CDN. When a `/api` route or its request/response changes, update the YAML too: `http.test.ts` fails if the documented paths and the routes in `src/web.ts` differ.
- `src/app.ts`: `createApp(service, opts)` assembles Express: static `public/` at `/`, `/api`, `/admin` (if enabled), then `mcpRouter`. `/mcp` needs `initialize` first, then the `Mcp-Session-Id` header. Sessions are ids kept in memory (24 h since last use, by `service.now()`), and all share the single `BookingService`. Anything but POST on `/mcp` returns 405. `MCP_AUTH_TOKEN` adds a bearer check (401) and must stay empty for Weaver.
- `src/http.ts` and `src/stdio.ts` are the process entry points. `src/config.ts` builds the service from env.

To add a tool, add a public method to `BookingService` and an entry in `TOOLS` (`src/tools/index.ts`), its name in `contract/tools.json`, any new code in `contract/error-codes.json`, and a guide `registry_docs/<tool>.md` based on `_template.md` (plus a route in `src/web.ts` or `src/admin.ts` if the page needs it). When a tool's arguments, output fields or errors change, update its guide too: `contract.test.ts` compares them. To add airports, airlines, fares, aircraft, fees or peak seasons, edit `src/data.ts`.

### Key design points

- **Two flight sources.**
  - Generated flights are not stored. `src/flights.ts` builds them deterministically from (route, date) using `seededRandom` and `hash32` (`src/util.ts`). Changing seeds or generation order changes every flight, and tests assert identical results across instances.
  - Admin-added flights are stored as `CustomFlightDef` in state and turned into `Flight` by `buildCustomFlight`. They start with no seats taken, and an optional `basePrice` replaces the pricing formula.
  - `flightOverrides[flightId]` (any flight) holds admin changes: `departureTime`/`durationMinutes` (applied by `applyOverride` inside the lookup wrappers) and `blockedSeats` (counted as occupied).
  - Inside `BookingService`, always use the private `flightsOn` / `findFlight` / `flightsByNumber` / `routeExists` wrappers, which merge both sources. The module functions of the same name in `flights.ts` only know generated flights.
  - `flightId` = `<flightNumber>-<ORIG>-<DEST>-<YYYYMMDD>` for both sources.
- **Seats**: occupancy = a deterministic "baseline" load (`baselineOccupied`) plus admin-blocked seats plus seats of `CONFIRMED` bookings.
- **Atomic booking**: seats and extra baggage requested in `create_booking` (per passenger: `seats[]` in segment order, `extraBaggageKg` on every segment) go through `planSeats` / `planBaggage`, which validate and return lines without mutating. The booking is only pushed and ticket numbers only issued once everything has passed.
- **Persisted state** is `{bookings, customFlights, flightOverrides, idempotency, ticketSeq}`, saved on every mutation via `save()` through a `Storage` (`src/storage.ts`). `storageFromEnv()` in `src/config.ts` picks it:
  - `S3_BUCKET` set: `S3Storage`. The object is downloaded once (`init()`) before the service is built, so `serviceFromEnv()` is async. Each save queues a background PUT of the latest state, and `flushOnExit` waits for it on SIGTERM. Only one server per object.
  - Otherwise `FileStorage`, written atomically (tmp + rename) to `DATA_FILE`, default `<project>/data/state.json` (`DATA_FILE=memory` keeps it in RAM).
  - `BookingService` itself has no default: tests construct it without storage, or with `dataFile` (shorthand for `FileStorage`). `test/storage.test.ts` uses a fake S3 client. `load()` and the constructor drop bookings from older formats or bookings whose flights no longer resolve.
- **Time** goes through `service.now()` (the injected clock in tests, real time otherwise). Never call `Date.now()` in business logic. Flight status (SCHEDULED/BOARDING/DEPARTED/ARRIVED) and the 45-minute booking cutoff are derived from it.
- Flight times are airport-local ISO strings with an offset. Timestamps such as `createdAt` are UTC.

### Tests

`test/helpers.ts` provides `makeService()`, which returns a service with a fake clock fixed at `T0` (2026-12-17 10:00 VN) and an `advance(ms)` function. It also provides `pickFlight` (first fully available VN flight on a route and date), `adult`, `contact` and `tempFile`. Test layers:
- `service.test.ts` calls `BookingService` directly.
- `mcp.test.ts` uses a real MCP `Client` over `InMemoryTransport`. Bad arguments reject with JSON-RPC -32602.
- `contract.test.ts` checks the Weaver transport over HTTP, and that the guides match the code: arguments, success fields, sample calls, and every documented error code really produced.
- `http.test.ts` starts `createApp` on port 0 and exercises bearer and Basic auth, the customer API and the admin API.

Tests use travel dates such as 2027-01-12 relative to `T0`. Keep new tests on the fake clock so pricing and the booking cutoff stay deterministic. `adult()` sets `title: "MR"`. Children and infants need `MSTR`/`MISS`.

## Build/runtime notes

ESM (`"type": "module"`, `NodeNext`): relative imports in `src/` must use `.js` extensions. `src/app.ts` locates the page with `../public` relative to the compiled file, so `public/` must sit next to `dist/`; `contract/` and `registry_docs/` are read the same way at startup (the Dockerfile copies all three). The image runs as `node` (uid 1000), so a volume mounted at `/app/data` must be writable by it. Node >= 20.
