---
'@xernerx/panel-daemon': minor
'@xernerx/panel-web': minor
---

Add remote update check and self-update support for the companion **Pulse Headless (:4050)** directly inside **Server Settings → Pulse** (`GET /api/v1/pulse/headless/update` and `POST /api/v1/pulse/headless/update`), running updates asynchronously in the background so Pulse Relay connections never time out, with local git-repo and systemd `Restart` fallback for external headless installations.
