<!-- @format -->

# Xernerx Panel

**Headless Docker Manager, Git Deployment Engine & Xernerx Pulse Slave Node.**

- **Local-First Docker Management (`:4060`):** Containers, Images, Volumes, Networks, Live Logs & Host Telemetry via `/var/run/docker.sock`.
- **Git Repo Deployments:** Auto-detects `docker-compose.yml` or `Dockerfile`, streams live build logs, tracks commit history, and supports GitHub/Gitea/GitLab HMAC webhooks.
- **Vercel-style Environment Variables:** Encrypted at rest with AES-256-GCM, bulk `.env` paste/import, masked secrets with reveal toggle, build/runtime scopes, and `.env` export.
- **Sandboxed File Browser:** Inspect, edit, upload, and download project workspace files directly in the browser.
- **Xernerx Pulse Master/Slave + Auto Pulse Headless (`:4050`):** Optional link to the official **Xernerx Pulse Cloud** (`pulse.xernerx.com` / `relay.pulse.xernerx.com/ws/panel`) **Servers** tab for multi-server Master/Slave management, while automatically installing and running `@xernerx/pulse-headless` on `:4050` for WOL & LAN discovery.

## Quick Start

```bash
pnpm install
pnpm build
pnpm start
```

Open `http://localhost:4060` for Xernerx Panel and `http://localhost:4050` for Xernerx Pulse Headless.

> **Security & Operations Notice:** Restrict ports `4060` and `4050` to trusted private networks, VPNs, or TLS/Cloudflare Access—never expose raw HTTP `:4060` directly to the public internet. Because Xernerx Panel manages `/var/run/docker.sock`, grant Panel `operator`/`admin` roles only to trusted users, and maintain independent backups of your Docker volumes, databases, `.env` secrets, and `master.key`.

---

## 📄 License & Legal Policies

Proprietary software governed by the **[Xernerx Studios Proprietary & SaaS License v1.3](https://xernerx.com/license)** (which grants a limited personal and internal self-hosting license exclusively for unmodified local node agents—Xernerx Panel `:4060` and Pulse Headless `:4050`—while keeping Pulse Cloud, Pulse Relay, Suite, and bots strictly Xernerx-hosted and prohibiting commercial/multi-tenant hosting or redistribution). See [`LICENSE`](./LICENSE) for full terms.

- **Terms of Service:** [https://xernerx.com/terms](https://xernerx.com/terms)
- **Privacy Policy:** [https://xernerx.com/privacy](https://xernerx.com/privacy)
- **Cookie & Client Storage Policy:** [https://xernerx.com/cookies](https://xernerx.com/cookies)
- **Security Architecture:** [https://xernerx.com/security](https://xernerx.com/security)
- **Internal Developer Policy:** [https://xernerx.com/developer-policy](https://xernerx.com/developer-policy)
