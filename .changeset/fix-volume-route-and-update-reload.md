---
'@xernerx/panel-daemon': patch
'@xernerx/panel-web': patch
---

Fix volume autocomplete endpoint in `VolumeMountEditor` (`/api/v1/volumes`) and make post-update auto-reload track the daemon's `bootId` from `/api/v1/health` with live update log polling instead of a blind 15s timeout.
