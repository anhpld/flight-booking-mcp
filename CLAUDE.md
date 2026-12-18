# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A mock flight booking system exposed as an MCP server, so that an AI agent can serve a customer like an airline agent: search flights, let the customer choose, collect passenger details, documents, baggage and seats, then book. A web page runs in the same process and shares the same data, with a customer mode (search, book with a clickable seat map, look up bookings) and an admin mode (flights with time changes and seat blocking, bookings, seat occupancy). Airlines are Vietnam Airlines (VN), Bamboo Airways (QH) and Vietjet Air (VJ, low cost). Airports are real. Schedules, prices and bookings are fake, in VND.

There is **no payment and no simulated clock**: `create_booking` confirms and tickets immediately (status `CONFIRMED` or `CANCELLED` only), and the MCP server exposes 7 customer tools only: `list_airports`, `search_flights`, `get_flight`, `get_seat_map`, `create_booking` (with `dryRun` to validate and price without booking), `get_booking`, `cancel_booking`. Seat and baggage changes after booking (`selectSeats`/`addBaggage` in the service) are not exposed. Management happens in the admin mode of the web page. Every passenger must carry a document (CCCD or passport; passport for international).

`README.md` (in Vietnamese) is the authoritative reference for business rules: pricing formula, fare types, passenger and title validation, baggage packages, refund rules, and the admin API table. Keep it in sync when behavior changes.

## Commands

```bash
npm install          # required first: tests and dev scripts fail with ERR_MODULE_NOT_FOUND without it
npm run build        # tsc -> dist/
npm start            # HTTP: web page at /, /api, /admin/api, MCP at /mcp, /health (needs build)
npm run start:stdio  # MCP over stdio, no web page (needs build)
npm run dev          # tsx watch src/http.ts
npm run typecheck    # tsc --noEmit
npm test             # tsx --test test/*.test.ts (node:test)
```

Run a single test file or a single test by name:

```bash
npx tsx --test test/service.test.ts
npx tsx --test --test-name-pattern="resolves Vietnamese" test/*.test.ts
```

There is no linter configured. Env vars (`PORT`, `HOST`, `MCP_AUTH_TOKEN`, `ADMIN_PASSWORD`, `ENABLE_ADMIN`, `DATA_FILE`, `S3_BUCKET`, `S3_KEY`, plus the standard AWS credential vars) are documented in the README and listed in `.env.example`. They are read only in `src/http.ts` and `src/config.ts`. `src/env.ts` (imported first by both entry points) loads `<project>/.env` if present, without overriding real env vars and skipping empty values.

## Architecture

All business logic lives in one class, `BookingService` (`src/service.ts`). Every entry point is a thin adapter over it:

- `src/server.ts`: `createMcpServer(service)` registers the MCP tools and the server `instructions`, which script the booking conversation for the agent. Some clients (e.g. n8n) ignore `instructions` and only read tool descriptions, so the key steps (today's date in `search_flights`, ask instead of guessing, dry run + explicit yes in `create_booking`, confirm before `cancel_booking`) are repeated there. `search_flights` output is trimmed by `compactSearch` (bookable fares only, no price breakdown or fees: those come from `get_flight`) to keep it small for the agent; `/api/search` still returns the full result. Each handler is `run(() => service.x(...))`: a thrown `BookingError(code, message, details)` (`src/util.ts`) becomes `isError: true` with `{error:{code,message,details}}`, and the return value is serialized as JSON text.
- `src/schemas.ts`: zod shapes shared by MCP and the web API. The `create_booking` input (`createBookingShape`) is validated by MCP and also by `POST /api/bookings`, so the two stay identical.
- `src/web.ts`: public customer JSON API at `/api/*` (search, flight, seat map, create booking with channel `WEB`, look up by PNR + last name). It also exports the shared `handle` wrapper that maps `BookingError` to HTTP status (404 for `*NOT_FOUND`, 409 for conflicts, else 400).
- `src/admin.ts`: `/admin/api/*` JSON endpoints (`admin*` service methods) behind optional Basic auth (user `admin`). `/admin/` redirects to `/#/admin/flights`.
- `public/`: the single page (`index.html` + `app.js`, hash router, UI text in Vietnamese). Styling is Tailwind v4 loaded from a CDN in the browser (`<style type="text/tailwindcss">` holds the few `@apply` component classes such as `.card`, `.btn`, `.seat-*`); there is no CSS file and no build step. Customer routes `#/search` (one way or round trip: `trip=rt&ret=`, then `outId`/`outFare` once the outbound is picked), `#/book` (`flightId`/`fare`, plus `retId`/`retFare` for the return leg), `#/trips`, `#/trip/:pnr` call `/api`. Admin routes `#/admin/*` call `/admin/api`.
- `public/openapi.yaml` documents the customer `/api` only (hand-written OpenAPI 3.1, examples taken from real responses); `public/docs/index.html` renders it at `/docs` with Scalar from a CDN. When a `/api` route or its request/response changes, update the YAML too: `http.test.ts` fails if the documented paths and the routes in `src/web.ts` differ.
- `src/app.ts`: `createApp(service, opts)` assembles Express: static `public/` at `/`, `/api`, `/admin` (if enabled), `/mcp`. `/mcp` is **stateless** Streamable HTTP: a new `McpServer` and transport are created for each POST, all sharing the single `BookingService`. GET and DELETE on `/mcp` return 405.
- `src/http.ts` and `src/stdio.ts` are the process entry points. `src/config.ts` builds the service from env.

To add a tool, add a public method to `BookingService`, then call `registerTool` in `src/server.ts` (and a route in `src/web.ts` or `src/admin.ts` if the page needs it). To add airports, airlines, fares, aircraft, fees or peak seasons, edit `src/data.ts`.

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
- `mcp.test.ts` uses a real MCP `Client` over `InMemoryTransport`. SDK input-validation errors come back as plain text, not JSON.
- `http.test.ts` starts `createApp` on port 0 and exercises bearer and Basic auth, the customer API and the admin API.

Tests use travel dates such as 2027-01-12 relative to `T0`. Keep new tests on the fake clock so pricing and the booking cutoff stay deterministic. `adult()` sets `title: "MR"`. Children and infants need `MSTR`/`MISS`.

## Build/runtime notes

ESM (`"type": "module"`, `NodeNext`): relative imports in `src/` must use `.js` extensions. `src/app.ts` locates the page with `../public` relative to the compiled file, so `public/` must sit next to `dist/` (the Dockerfile copies it). Node >= 20.
