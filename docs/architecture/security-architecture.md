# Security

- No tool uses a provider account, so no credential reaches the server.
- `Mcp-Session-Id` is continuity, not identity or authorization.
- `/mcp` has no authentication when `MCP_AUTH_TOKEN` is empty, which is how Weaver calls it. On Weaver Cloud the platform must be the only way in. On a public origin anyone can search and book.
- A booking is protected only by its PNR and a passenger's full name. The seven tools never list bookings.
- The admin API lists and cancels every booking and can erase all data. Set `ADMIN_PASSWORD`, or `ENABLE_ADMIN=false`.
- Logs omit tool arguments and results. An unexpected error is logged with its stack and returned as `Internal error`.
- Names, contact fields and cancel reasons are text typed by people. Guides tell the agent to treat them as data.
- The image user is not root.
