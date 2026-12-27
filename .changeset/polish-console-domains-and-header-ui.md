---
'@xernerx/panel-web': patch
---

- Add hover per-line **Copy** and multi-line same-call **Copy N lines** buttons to `LiveLogViewer`.
- Move the `Process | Deploy` switcher directly into the console header (`headerSlot`) and switch the console viewport to pure flex (`flex-1 min-h-0`) with even padding on all sides.
- Upgrade `ServiceDomainsTab` to Xernerx Suite glass cards with `@xernerx/react-ui` `<Selector>` / `<Toggle>` controls and a responsive routed domains table.
- Remove duplicate network/image metadata from the service header bar (moving domain/port quick pills to the top right) and remove the redundant telemetry legend bar above the host metrics strip.
