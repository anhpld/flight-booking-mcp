# Changelog

## 2026-12-28

### Changed

- The tool descriptions, guides and `instructions` tell the agent how to run the chat: show flights as a numbered list with the flight number, let the customer pick by number or flight number plus fare, pass the full `flightId` to the tools, then ask about seats and extra baggage before the passenger details. Run Setup again on Weaver to apply it.

## 2026-12-25

### Changed

- The Docker build installs packages from the public npm registry (was the VPBank npm proxy).
- The Audience of all 7 tools is `internal` (staff), was `external`. Staff can call them, including with the Test button in Weaver Studio. Run Setup again on Weaver to apply it.

### Fixed

- MCP tools accept top-level argument names in any letter case. Weaver sends them in lowercase (`departuredate`, `flightid`, `dryrun`), which failed with `-32602` or was silently ignored: `create_booking` with `dryrun: true` made a real booking. The published schemas are unchanged.

## 2026-12-24

### Changed

- MCP tools follow the Weaver contract (tool contract version 4.0.0).
  - Default port 8000 (was 3000). The image runs as uid 1000 (was root).
  - `/mcp` needs `initialize` first, then `Mcp-Session-Id`. JSON-RPC errors are HTTP 200.
  - Success has `success`, `paging` and `total_page`. Failure is `{success: false, error: {error_code, error_message, retryable, original_provider_error}}`.
  - `FLIGHT_NOT_FOUND` and `BOOKING_NOT_FOUND` are `NOT_FOUND` on MCP. Bad arguments are JSON-RPC `-32602`.
  - `list_airports` with no match returns `UNKNOWN_AIRPORT`. `airline` in `search_flights` accepts `VN`, `QH`, `VJ` only.
  - Today's date moved from the `search_flights` description to the results.

### Added

- `GET /register`, `contract/`, `registry_docs/`, `docs/`, `scripts/check_contract.py`.
