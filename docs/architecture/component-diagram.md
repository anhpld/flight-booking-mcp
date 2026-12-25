# Components

```text
src/http.ts
  -> src/transport/mcp.ts    routes, sessions, JSON-RPC
    -> src/tools/index.ts    TOOLS, callTool: schema and envelope
      -> src/service.ts      BookingService
    -> src/bind/index.ts     LISTED_TOOLS: schema + capabilities + guide
src/errors/index.ts          RpcError, errorEnvelope <- tools, transport

src/stdio.ts -> src/server.ts (MCP SDK) -> the same TOOLS and LISTED_TOOLS
```

The server does not start when the tool names in code, `contract/tools.json` and `registry_docs/` differ, or when a guide is longer than 24 000 characters.
