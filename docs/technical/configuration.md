# Configuration

The full list of variables is in `README.md` and `.env.example`. These matter when Weaver runs the image:

| Variable | Default in the image | Purpose |
|----------|----------------------|---------|
| `PORT` | `8000` | Do not change: the registry calls port 8000. |
| `HOST` | `0.0.0.0` | Outside the image the default is `127.0.0.1`. |
| `MCP_AUTH_TOKEN` | empty | Leave empty. The contract has Weaver send no bearer to `/mcp`, so a value here makes every call fail with 401. |
| `ADMIN_PASSWORD` | empty | Set it, or set `ENABLE_ADMIN=false`. Without either, anyone who reaches the port can use the admin API. |
| `ENABLE_ADMIN` | `true` | `false` removes `/admin/api`. |
| `DATA_FILE` | `/app/data/state.json` | Lost with the container unless a volume is mounted, writable by uid 1000. |
| `S3_BUCKET`, `S3_KEY` | empty | Keeps bookings in S3 instead. |

There is no `PROVIDER_API_TOKEN`: this server has no upstream. `contract/tools.json` is read at startup for `server_id` and `display_name`.
