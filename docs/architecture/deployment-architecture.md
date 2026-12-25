# Deployment

`./Dockerfile` builds one image that listens on port 8000 as the non-root user `node` (uid 1000). It contains `contract/` and `registry_docs/`. The build installs packages from the public npm registry.

| Probe | Path |
|-------|------|
| Health | `GET /health` |
| Install on Weaver Cloud | `POST /mcp` `initialize`, then `tools/list` |
| Install as a remote gateway | `GET /register` on a public HTTPS origin |

Run one replica. Keep bookings on a volume or in S3.

## Rollback

Deploy the previous image, then run Setup (or remote Sync) again.
