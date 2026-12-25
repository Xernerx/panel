# Xernerx Panel

**Headless Docker Manager, Git Deployment Engine & Xernerx Pulse Slave Node.**

- **Local-First Docker Management (`:4060`):** Containers, Images, Volumes, Networks, Live Logs & Host Telemetry via `/var/run/docker.sock`.
- **Git Repo Deployments:** Auto-detects `docker-compose.yml` or `Dockerfile`, streams live build logs, tracks commit history, and supports GitHub/Gitea/GitLab HMAC webhooks.
- **Vercel-style Environment Variables:** Encrypted at rest with AES-256-GCM, bulk `.env` paste/import, masked secrets with reveal toggle, build/runtime scopes, and `.env` export.
- **Sandboxed File Browser:** Inspect, edit, upload, and download project workspace files directly in the browser.
- **Xernerx Pulse Master/Slave + Auto Pulse Headless (`:4050`):** Account-based or self-hosted link to Pulse's **Servers** tab over the outbound WebSocket Relay (`/ws/panel`), while automatically installing and running `@xernerx/pulse-headless` on `:4050` for WOL & LAN discovery.

## Quick Start

```bash
pnpm install
pnpm build
pnpm start
```

Open `http://localhost:4060` for Xernerx Panel and `http://localhost:4050` for Xernerx Pulse Headless.
