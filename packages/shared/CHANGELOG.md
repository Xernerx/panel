# @xernerx/panel-shared

## 0.5.0

### Minor Changes

- 8319da5: Migrate Xernerx Panel UI fully to published `@xernerx/*` packages, add optimistic deployments with automatic rollback and rich toasts, stream Docker lifecycle restarts into a Process Runs drawer, add per-service URL routing, and persist sidebar state in `localStorage`.

    - **UI & Packages:** Migrated all views and components to published `@xernerx/{styles,react-providers,react-ui,react-components}` (including `AppShell`, `RefreshProvider`, `LoadingState` auto-masking without mock skeletons, `Heading`, `Button variant="link"`, `Terminal`, `FileTree`, `Drawer`, `Progress`, `Graph`, and `SidebarProvider` `persistState`), and removed local `vendor/` tarballs plus unused legacy pages (`ContainersSection`, `ResourcesSection`).
    - **Optimistic Deploys & Auto-Rollback:** Single-container deploys start a verification candidate alongside the running container, keep the previous container alive and mark the deploy `rolled_back` with captured error + stack trace if startup crashes, stamp `xernerx.panel.deployment` on containers, highlight only the active instance as `Running` / `Current`, and emit Xernerx toasts (with Error Inspector Stack) for deploy outcomes and live critical container crashes.
    - **Process Runs Drawer & Routing:** Stream Docker Engine start/exit/crash/OOM/restart events into segmented Process Runs with an Error & Stack inspector drawer, and route every service and tab under `/<project>/<service>[/<tab>]` (plus `/projects/<project>/files` and `/settings`).

## 0.4.0

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

### Minor Changes

- 4d3eb8a: - **Server-wide Git PAT & Easypanel-style Source/Build tab**: store an encrypted default Git Personal Access Token (`hasDefaultGitToken`, optional `defaultGitUsername`) in Server Settings with a one-click GitHub PAT verifier (`POST /api/v1/system/git/test`), live GitHub repository & branch pickers (`GET /api/v1/system/git/github/repos`, `/branches`), switchable service source types (`Upload`, `GitHub`, `Docker Image`, `Git`, `Dockerfile`), monorepo `Build Path` normalization, optional GitHub **Commit Status** reporting during deployments, and a Build strategy + smart JS/TS/Python runtime & scripts configuration (`runtimeEngine`, `runtimeVersion`, `packageManager`, `installCommand`, `buildCommand`, `startCommand`).
    - **Service & Database Launcher**: add an Easypanel-inspired New Service launcher (`App`, `Postgres`, `MySQL`, `MariaDB`, `Mongo`, `Redis`, `Compose`) with version/image selectors, auto-generated strong passwords, copyable internal connection URLs on the shared project Docker network, and a Database Connection strip on the service Overview tab.
    - **Domains, Direct DNS & Used Ports**: rename the Server Settings Cloudflare tab to **Domains** with a global **Active Domains** overview, **Used Ports** conflict table, Direct DNS (DNS-only `A` + optional `SRV` presets such as Minecraft and TeamSpeak) with auto-detected public IPv4/override, and rename the General card to **Identity & Location**.
    - **VS Code File Browser, `@xernerx/terminal` Logs & Suite UI**: upgrade `FileBrowser` to a VS Code-style multi-tab workbench powered by `@xernerx/react-components/code`, integrate app-wide Xernerx Suite `dirtyState` (`ToastProvider` `remind` bar + `PreventLossConfirmation`) and `DialogProvider` modals, convert Users/Deployments/Env into responsive tables, redesign the service header into a sleek action card bar, unify `@xernerx/terminal`-styled **Process Logs** and **Deployment Logs** with smart auto-switching, live cross-tab sync, and same-call line grouping.
    - **Container lifecycle & static serving**: enable Docker `HostConfig.Init = true` (`tini` PID 1) with a 3s stop/restart fallback timeout and action button loading states for instant service pause/restart, and enable `@fastify/static` wildcard serving for instant web-only updates.

## 0.2.0

### Minor Changes

- 209365d: Add direct Cloudflare Tunnels (zero-Traefik) with per-service Domains tab and automated DNS/ingress reconciliation, editable Service Settings with structured Port Mapping and Volume Mount editors and dirty-config detection, Inline Dockerfile/Compose services without a Git repo, and secure archive upload/extract (`.zip`, `.tar.gz`, `.tar`) and `.tar.gz` folder downloads in the Files browser.
- 6a5141b: ## Initial Xernerx Panel Release

    Headless Docker manager with a Xernerx Suite local UI, Projects -> Services shared Docker networking, Pulse Master/Slave integration, RBAC & per-project visibility, and 1-click self-updater.

    ### Added
    - Projects -> Services model with automatic shared Docker bridge networks (`xernerx-proj-<slug>`) and internal service DNS aliases
    - Git repository deployments (Dockerfile & Docker Compose auto-detection, live streaming build logs, HMAC-SHA256 webhooks) and Docker image / database templates
    - Vercel-style AES-256-GCM encrypted environment variables with secret masking, bulk `.env` paste/import, and export
    - Sandboxed per-project & per-service file browser with path-traversal protection
    - 3-step first-run Setup Wizard (Linux `/etc/shadow` SSH password verification, Local or Pulse Owner account, server & Pulse Headless `:4050` configuration)
    - Automatic Pulse SSO embed mode (`?embed=1`), per-project visibility & Server Admin management, and 1-click self-updater

### Patch Changes

- cb6a90e: Enforce per-project ACLs, secret file blocklist, auth rate-limiting, HTTPS session cookies, embed origin validation, and fix Pulse SSO handshake for Electron (`app://pulse`) and Pulse-linked local-owner nodes.
