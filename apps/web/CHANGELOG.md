# @xernerx/panel-web

## 0.2.0

### Minor Changes

- 209365d: Add direct Cloudflare Tunnels (zero-Traefik) with per-service Domains tab and automated DNS/ingress reconciliation, editable Service Settings with structured Port Mapping and Volume Mount editors and dirty-config detection, Inline Dockerfile/Compose services without a Git repo, and secure archive upload/extract (`.zip`, `.tar.gz`, `.tar`) and `.tar.gz` folder downloads in the Files browser.
- cbbd447: ## Live Docker Container File Browser

    Browse, inspect, edit, upload, and download files directly inside running Docker containers (for both Docker Image and Git services).

    ### Added
    - Container filesystem browsing (`container:<serviceId>` root) via `dockerode` exec + tar `putArchive` supporting list, read, write, upload, download, mkdir, rename, and delete
    - Quick-jump path shortcuts (`GET /api/v1/files/shortcuts`) for container `WorkingDir` and mounted Docker volumes
    - Workspace / Container switcher for Git services and authenticated Bearer-token downloads inside Pulse embed mode

    ### Changed
    - Flattened `FileBrowser` UI to match the Xernerx Suite card-free layout

- 6a5141b: ## Initial Xernerx Panel Release

    Headless Docker manager with a Xernerx Suite local UI, Projects -> Services shared Docker networking, Pulse Master/Slave integration, RBAC & per-project visibility, and 1-click self-updater.

    ### Added
    - Projects -> Services model with automatic shared Docker bridge networks (`xernerx-proj-<slug>`) and internal service DNS aliases
    - Git repository deployments (Dockerfile & Docker Compose auto-detection, live streaming build logs, HMAC-SHA256 webhooks) and Docker image / database templates
    - Vercel-style AES-256-GCM encrypted environment variables with secret masking, bulk `.env` paste/import, and export
    - Sandboxed per-project & per-service file browser with path-traversal protection
    - 3-step first-run Setup Wizard (Linux `/etc/shadow` SSH password verification, Local or Pulse Owner account, server & Pulse Headless `:4050` configuration)
    - Automatic Pulse SSO embed mode (`?embed=1`), per-project visibility & Server Admin management, and 1-click self-updater

- 3a208bd: Persist the 5-column live Status Overview strip when drilling into a service, and add a dual-layer concentric progress ring and overlaid sparkline graph showing the selected service's live CPU, Memory, Disk, and Network contribution via `GET /api/v1/services/:serviceId/metrics`.

### Patch Changes

- cb6a90e: Enforce per-project ACLs, secret file blocklist, auth rate-limiting, HTTPS session cookies, embed origin validation, and fix Pulse SSO handshake for Electron (`app://pulse`) and Pulse-linked local-owner nodes.
- dd27175: Fix volume autocomplete endpoint in `VolumeMountEditor` (`/api/v1/volumes`) and make post-update auto-reload track the daemon's `bootId` from `/api/v1/health` with live update log polling instead of a blind 15s timeout.
- bba6511: ## Split Server Settings into Dedicated Tabs

    Split the Server Settings view into four focused underline tabs so server configuration and integrations are easier to scan and manage.

    ### Changed
    - Split Server Settings into **General** (Server Identity & Domain, Panel Updates, Local Password), **Cloudflare** (Cloudflare Tunnels), **Pulse** (Xernerx Pulse Master Link & Headless Companion `:4050`), and **Users** tabs with live status indicators.

- 35ee33e: Sync Panel `cloudflareDomain` / `exposePanelHost` and `serverName` automatically to Xernerx Pulse (`panelPublicUrl` on Relay hello & Cloud sync), and allow Pulse Desktop (`app://pulse`) as a trusted embed parent origin for SSO over public HTTPS domains.
- Updated dependencies [209365d]
- Updated dependencies [cb6a90e]
- Updated dependencies [6a5141b]
    - @xernerx/panel-shared@0.2.0
