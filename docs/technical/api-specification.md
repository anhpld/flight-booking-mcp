# API

Routes used by Weaver. The customer web API (`/api`) is documented in `public/openapi.yaml`, the admin API in `README.md`.

## `GET /health`

- Auth: none
- Response: `200` `{"status":"ok"}`

## `GET /register`

- Auth: none. Session: none.
- Response: `200` with `server_id`, `name`, `version` and `tools[]`. Each tool is the same object as in `tools/list`, with `x-datumbridge-capabilities` and `x-datumbridge-docs`.

## `POST /mcp`

JSON-RPC 2.0, one message per request, protocol `2024-11-05`, always `application/json`.

| Method | Success | Failure |
|--------|---------|---------|
| `initialize` | Header `Mcp-Session-Id`, `result.protocolVersion`, `capabilities.tools`, `serverInfo`, `instructions` | |
| `tools/list` | `result.tools[]` | `-32000` without a known session |
| `tools/call` | `result.content[0].text` is the JSON envelope, `isError` false | `-32000` session, `-32601` unknown tool, `-32602` bad arguments, `-32603` bug, or the envelope with `isError` true |
| `notifications/*` | `202`, empty body | |
| Anything else | | `-32601` |

Bad JSON is `-32700`. A batch, or a message that is not JSON-RPC 2.0, is `-32600`. All of these are HTTP 200.

Two answers are not HTTP 200: `401` when `MCP_AUTH_TOKEN` is set and the bearer is wrong, and `405` for any verb other than POST.

A failure may carry `details` beside `error`, for example `{"candidates": [...]}` for `UNKNOWN_AIRPORT` or `{"seatsLeft": 1}` for `SOLD_OUT`.

Arguments, samples and the Audience row of each tool are in `registry_docs/`.
