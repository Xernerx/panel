---
'@xernerx/panel-shared': minor
'@xernerx/panel-daemon': minor
'@xernerx/panel-web': minor
---

Migrate Xernerx Panel UI fully to published `@xernerx/*` packages, add optimistic deployments with automatic rollback and rich toasts, stream Docker lifecycle restarts into a Process Runs drawer, add per-service URL routing, and persist sidebar state in `localStorage`.

- **UI & Packages:** Migrated all views and components to published `@xernerx/{styles,react-providers,react-ui,react-components}` (including `AppShell`, `RefreshProvider`, `LoadingState` auto-masking without mock skeletons, `Heading`, `Button variant="link"`, `Terminal`, `FileTree`, `Drawer`, `Progress`, `Graph`, and `SidebarProvider` `persistState`), and removed local `vendor/` tarballs plus unused legacy pages (`ContainersSection`, `ResourcesSection`).
- **Optimistic Deploys & Auto-Rollback:** Single-container deploys start a verification candidate alongside the running container, keep the previous container alive and mark the deploy `rolled_back` with captured error + stack trace if startup crashes, stamp `xernerx.panel.deployment` on containers, highlight only the active instance as `Running` / `Current`, and emit Xernerx toasts (with Error Inspector Stack) for deploy outcomes and live critical container crashes.
- **Process Runs Drawer & Routing:** Stream Docker Engine start/exit/crash/OOM/restart events into segmented Process Runs with an Error & Stack inspector drawer, and route every service and tab under `/<project>/<service>[/<tab>]` (plus `/projects/<project>/files` and `/settings`).
