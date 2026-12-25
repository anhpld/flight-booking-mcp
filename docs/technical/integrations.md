# Integrations

| System | Direction | Contract |
|--------|-----------|----------|
| Weaver Tool Registry | Inbound | `POST /mcp` on port 8000, or `GET /register` for a remote install |
| Upstream | None | Flights and bookings are produced in this process |
| S3 (optional) | Outbound | One state object, standard AWS credentials |

No upstream means no status mapping: `AUTH_ERROR`, `RATE_LIMIT`, `PROVIDER_ERROR` and `CREDENTIALS_REQUIRED` are never returned. S3 writes run in the background and retry by themselves; a tool call does not wait for them.
