# @xernerx/panel-web

## 0.5.0

### Minor Changes

- 8319da5: Migrate Xernerx Panel UI fully to published `@xernerx/*` packages, add optimistic deployments with automatic rollback and rich toasts, stream Docker lifecycle restarts into a Process Runs drawer, add per-service URL routing, and persist sidebar state in `localStorage`.

    - **UI & Packages:** Migrated all views and components to published `@xernerx/{styles,react-providers,react-ui,react-components}` (including `AppShell`, `RefreshProvider`, `LoadingState` auto-masking without mock skeletons, `Heading`, `Button variant="link"`, `Terminal`, `FileTree`, `Drawer`, `Progress`, `Graph`, and `SidebarProvider` `persistState`), and removed local `vendor/` tarballs plus unused legacy pages (`ContainersSection`, `ResourcesSection`).
    - **Optimistic Deploys & Auto-Rollback:** Single-container deploys start a verification candidate alongside the running container, keep the previous container alive and mark the deploy `rolled_back` with captured error + stack trace if startup crashes, stamp `xernerx.panel.deployment` on containers, highlight only the active instance as `Running` / `Current`, and emit Xernerx toasts (with Error Inspector Stack) for deploy outcomes and live critical container crashes.
    - **Process Runs Drawer & Routing:** Stream Docker Engine start/exit/crash/OOM/restart events into segmented Process Runs with an Error & Stack inspector drawer, and route every service and tab under `/<project>/<service>[/<tab>]` (plus `/projects/<project>/files` and `/settings`).

### Patch Changes

- Updated dependencies [8319da5]
    - @xernerx/panel-shared@0.5.0

## 0.4.0

### Minor Changes

- 8bc1286: Add remote update check and self-update support for the companion **Pulse Headless (:4050)** directly inside **Server Settings → Pulse** (`GET /api/v1/pulse/headless/update` and `POST /api/v1/pulse/headless/update`), running updates asynchronously in the background so Pulse Relay connections never time out, with local git-repo and systemd `Restart` fallback for external headless installations.

### Patch Changes

- @xernerx/panel-shared@0.4.0

## 0.3.1

### Patch Changes

- ed9f8a9: - Add hover per-line **Copy** and multi-line same-call **Copy N lines** buttons to `LiveLogViewer`.
    - Move the `Process | Deploy` switcher directly into the console header (`headerSlot`) and switch the console viewport to pure flex (`flex-1 min-h-0`) with even padding on all sides.
    - Upgrade `ServiceDomainsTab` to Xernerx Suite glass cards with `@xernerx/react-ui` `<Selector>` / `<Toggle>` controls and a responsive routed domains table.
    - Remove duplicate network/image metadata from the service header bar (moving domain/port quick pills to the top right) and remove the redundant telemetry legend bar above the host metrics strip.
- @xernerx/panel-shared@0.3.1

## 0.3.0

### Minor Changes

- 4d3eb8a: - **Server-wide Git PAT & Easypanel-style Source/Build tab**: store an encrypted default Git Personal Access Token (`hasDefaultGitToken`, optional `defaultGitUsername`) in Server Settings with a one-click GitHub PAT verifier (`POST /api/v1/system/git/test`), live GitHub repository & branch pickers (`GET /api/v1/system/git/github/repos`, `/branches`), switchable service source types (`Upload`, `GitHub`, `Docker Image`, `Git`, `Dockerfile`), monorepo `Build Path` normalization, optional GitHub **Commit Status** reporting during deployments, and a Build strategy + smart JS/TS/Python runtime & scripts configuration (`runtimeEngine`, `runtimeVersion`, `packageManager`, `installCommand`, `buildCommand`, `startCommand`).
    - **Service & Database Launcher**: add an Easypanel-inspired New Service launcher (`App`, `Postgres`, `MySQL`, `MariaDB`, `Mongo`, `Redis`, `Compose`) with version/image selectors, auto-generated strong passwords, copyable internal connection URLs on the shared project Docker network, and a Database Connection strip on the service Overview tab.
    - **Domains, Direct DNS & Used Ports**: rename the Server Settings Cloudflare tab to **Domains** with a global **Active Domains** overview, **Used Ports** conflict table, Direct DNS (DNS-only `A` + optional `SRV` presets such as Minecraft and TeamSpeak) with auto-detected public IPv4/override, and rename the General card to **Identity & Location**.
    - **VS Code File Browser, `@xernerx/terminal` Logs & Suite UI**: upgrade `FileBrowser` to a VS Code-style multi-tab workbench powered by `@xernerx/react-components/code`, integrate app-wide Xernerx Suite `dirtyState` (`ToastProvider` `remind` bar + `PreventLossConfirmation`) and `DialogProvider` modals, convert Users/Deployments/Env into responsive tables, redesign the service header into a sleek action card bar, unify `@xernerx/terminal`-styled **Process Logs** and **Deployment Logs** with smart auto-switching, live cross-tab sync, and same-call line grouping.
    - **Container lifecycle & static serving**: enable Docker `HostConfig.Init = true` (`tini` PID 1) with a 3s stop/restart fallback timeout and action button loading states for instant service pause/restart, and enable `@fastify/static` wildcard serving for instant web-only updates.

### Patch Changes

- Updated dependencies [4d3eb8a]
    - @xernerx/panel-shared@0.3.0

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
