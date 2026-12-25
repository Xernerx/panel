---
'@xernerx/panel-daemon': minor
'@xernerx/panel-web': minor
---

## Live Docker Container File Browser

Browse, inspect, edit, upload, and download files directly inside running Docker containers (for both Docker Image and Git services).

### Added

- Container filesystem browsing (`container:<serviceId>` root) via `dockerode` exec + tar `putArchive` supporting list, read, write, upload, download, mkdir, rename, and delete
- Quick-jump path shortcuts (`GET /api/v1/files/shortcuts`) for container `WorkingDir` and mounted Docker volumes
- Workspace / Container switcher for Git services and authenticated Bearer-token downloads inside Pulse embed mode

### Changed

- Flattened `FileBrowser` UI to match the Xernerx Suite card-free layout
