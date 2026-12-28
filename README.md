<!-- @format -->

# Xernerx Panel

**Headless Docker Manager, Git Deployment Engine & Xernerx Pulse Slave Node.**

- **Projects → Services with Shared Docker Networks (`:4060`):** Easypanel-style projects where every service inside a project shares an isolated Docker bridge network and internal DNS, plus 1-click launchers for **App**, **PostgreSQL**, **MySQL**, **MariaDB**, **MongoDB**, **Redis**, and **Docker Compose**.
- **GitHub / Git / Upload / Dockerfile Deployments:** Server-wide encrypted Git PAT with live GitHub repository & branch pickers, GitHub Commit Status reporting, monorepo build paths, smart JS/TS/Python runtime auto-detection, live `@xernerx/terminal`-styled Process & Deployment logs, and HMAC webhooks.
- **Cloudflare Tunnels & Direct DNS (`A` + `SRV`):** Route HTTPS domains through `xernerx-cloudflared` or publish DNS-only `A` / `SRV` records for raw TCP/UDP services (e.g. game servers), with a global domains & used-ports overview.
- **Vercel-style Environment Variables & VS Code File Browser:** AES-256-GCM encrypted secrets, `.env` import/export, and a multi-tab syntax-highlighted workspace & container file browser with zip/tar archive support.
- **Xernerx Pulse Master/Slave + Companion Pulse Headless (`:4050`):** Link to **Xernerx Pulse Cloud** (`pulse.xernerx.com`) for remote multi-server management with SSO and per-project access control, plus built-in status, restart, and remote self-update controls for `@xernerx/pulse-headless` (`:4050`).

---

## Install on a Linux Server (Recommended)

Works on Ubuntu / Debian servers with `systemd` (run as `root` or via `sudo`):

```bash
curl -fsSL https://raw.githubusercontent.com/Xernerx/panel/main/deploy/install.sh | sudo bash
```

What [`deploy/install.sh`](./deploy/install.sh) does automatically:

1. Installs **Docker Engine** + Compose plugin (if missing).
2. Installs **Node.js** + **pnpm** via Corepack (if missing).
3. Clones and builds **Xernerx Pulse Headless** into `/opt/xernerx-pulse` and registers `xernerx-pulse-headless.service` on port `:4050`.
4. Clones and builds **Xernerx Panel** into `/opt/xernerx-panel`, stores persistent state in `/var/lib/xernerx-panel`, and registers `xernerx-panel.service` on port `:4060`.
5. Enables and starts both services on boot.

### Customizing the Installer

You can override paths or ports before piping to `bash`:

```bash
curl -fsSL https://raw.githubusercontent.com/Xernerx/panel/main/deploy/install.sh | sudo PANEL_PORT=4060 PULSE_WEB_PORT=4050 bash
```

| Variable | Default | Description |
| --- | --- | --- |
| `PANEL_INSTALL_DIR` | `/opt/xernerx-panel` | Install directory for Xernerx Panel |
| `PULSE_INSTALL_DIR` | `/opt/xernerx-pulse` | Install directory for Pulse Headless |
| `PANEL_PORT` | `4060` | HTTP port for Xernerx Panel UI & API |
| `PULSE_WEB_PORT` | `4050` | HTTP port for Pulse Headless Companion |

---

## Alternative Install Methods

### Docker Compose

```bash
git clone https://github.com/Xernerx/panel.git
cd panel
docker compose up -d --build
```

This builds and runs both `xernerx-panel` (`:4060`, mounted to `/var/run/docker.sock`) and `xernerx-pulse-headless` (`:4050`) with persistent Docker volumes (`panel_data` and `pulse_headless_config`).

### Windows (PowerShell)

```powershell
git clone https://github.com/Xernerx/panel.git
cd panel
.\deploy\install.ps1
```

---

## First-Time Setup

1. Open `http://<your-server-ip>:4060` in your browser.
2. Complete the **Setup Wizard** to create your Owner account (or verify via SSH credentials on Linux).
3. *(Optional)* Go to **Server Settings → Pulse** to link the server to your Xernerx Pulse account — this enrolls both Panel (`Servers` tab) and Pulse Headless (`Devices` tab) in one step.
4. *(Optional)* Go to **Server Settings → General** to add a **Default Git PAT** for private GitHub repositories, and **Server Settings → Domains** to connect a Cloudflare API token for HTTPS Tunnels or Direct DNS.

---

## Updating & Service Management

- **In-UI Self-Update:** Open **Server Settings** and click **Check** → **Update Now** in the top bar (for Xernerx Panel) or inside the **Pulse** tab (for Pulse Headless `:4050`).
- **Systemd commands (Linux):**

```bash
# Check status
sudo systemctl status xernerx-panel xernerx-pulse-headless

# Restart services
sudo systemctl restart xernerx-panel
sudo systemctl restart xernerx-pulse-headless

# Follow live logs
sudo journalctl -u xernerx-panel -f
```

---

## Configuration (Environment Variables)

| Variable | Default | Description |
| --- | --- | --- |
| `PANEL_HOST` | `0.0.0.0` | Bind interface for the daemon |
| `PANEL_PORT` | `4060` | HTTP/WebSocket port for Panel UI & API |
| `PANEL_DATA_DIR` | `/var/lib/xernerx-panel` (root) or `~/.local/share/xernerx-panel` | Persistent data, encrypted vault (`master.key`), and workspaces |
| `PANEL_DOCKER_SOCKET` | `/var/run/docker.sock` | Custom Docker socket path (or set `DOCKER_HOST`) |
| `PANEL_AUTO_PULSE_HEADLESS` | `true` (`false` in systemd) | Whether Panel spawns & supervises Pulse Headless internally |
| `PANEL_PULSE_HEADLESS_PORT` | `4050` | Port of the companion Pulse Headless service |
| `PANEL_PULSE_HEADLESS_URL` | `http://127.0.0.1:4050` | Base URL used by Panel to communicate with Pulse Headless |
| `PANEL_ADMIN_PASSWORD` | *(unset)* | Optional headless seed password to auto-create the initial `admin` owner |
| `PANEL_ENCRYPTION_KEY` | *(auto-generated)* | Optional 64-char hex AES-256 key (otherwise stored in `<dataDir>/master.key`) |

---

## Local Development

```bash
pnpm install
pnpm dev       # Runs daemon + Vite web dev server
pnpm build     # Builds shared, daemon, and web
pnpm test      # Runs shared + daemon Vitest suites
pnpm start     # Starts the built production daemon on :4060
```

> **Security & Operations Notice:** Restrict ports `4060` and `4050` to trusted private networks, VPNs, or TLS/Cloudflare Tunnel—never expose raw HTTP `:4060` directly to the public internet. Because Xernerx Panel manages `/var/run/docker.sock`, grant Panel `operator`/`admin` roles only to trusted users, and maintain independent backups of your Docker volumes, databases, `.env` secrets, and `master.key`.

---

## 📄 License & Legal Policies

Proprietary software governed by the **[Xernerx Studios Proprietary & SaaS License v1.3](https://xernerx.com/license)** (which grants a limited personal and internal self-hosting license exclusively for unmodified local node agents—Xernerx Panel `:4060` and Pulse Headless `:4050`—while keeping Pulse Cloud, Pulse Relay, Suite, and bots strictly Xernerx-hosted and prohibiting commercial/multi-tenant hosting or redistribution). See [`LICENSE`](./LICENSE) for full terms.

- **Terms of Service:** [https://xernerx.com/terms](https://xernerx.com/terms)
- **Privacy Policy:** [https://xernerx.com/privacy](https://xernerx.com/privacy)
- **Cookie & Client Storage Policy:** [https://xernerx.com/cookies](https://xernerx.com/cookies)
- **Security Architecture:** [https://xernerx.com/security](https://xernerx.com/security)
- **Internal Developer Policy:** [https://xernerx.com/developer-policy](https://xernerx.com/developer-policy)
