---
'@xernerx/panel-daemon': patch
---

## Fix Self-Updater Tarball-to-Git Migration

Use `git checkout -f -B` and handle unborn `HEAD` when bootstrapping a self-update on servers initially deployed without `.git`.
