# System overview

`flight_booking` is a Weaver tool-server with 7 customer tools over a mock airline booking system.

```text
Studio / Deep -> Weaver registry -> this process :8000   POST /mcp, GET /health, GET /register
Browser       -> this process :8000                      /, /api, /admin/api
                      |
                      +-- BookingService (one instance) -> state file or S3 object
```

## Risks

- A guide that drifts from the handler makes Deep send wrong arguments. `scripts/check_contract.py` and `test/contract.test.ts` are the guard.
- The web page and the admin API share the port with `/mcp`. See `docs/architecture/security-architecture.md`.
