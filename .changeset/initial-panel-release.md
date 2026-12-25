---
'@xernerx/panel-shared': minor
'@xernerx/panel-daemon': minor
'@xernerx/panel-web': minor
---

## Initial Xernerx Panel Release

Headless Docker manager with a Xernerx Suite local UI, Projects -> Services shared Docker networking, Pulse Master/Slave integration, RBAC & per-project visibility, and 1-click self-updater.

### Added

- Projects -> Services model with automatic shared Docker bridge networks (`xernerx-proj-<slug>`) and internal service DNS aliases
- Git repository deployments (Dockerfile & Docker Compose auto-detection, live streaming build logs, HMAC-SHA256 webhooks) and Docker image / database templates
- Vercel-style AES-256-GCM encrypted environment variables with secret masking, bulk `.env` paste/import, and export
- Sandboxed per-project & per-service file browser with path-traversal protection
- 3-step first-run Setup Wizard (Linux `/etc/shadow` SSH password verification, Local or Pulse Owner account, server & Pulse Headless `:4050` configuration)
- Automatic Pulse SSO embed mode (`?embed=1`), per-project visibility & Server Admin management, and 1-click self-updater
