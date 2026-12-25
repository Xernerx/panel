#!/usr/bin/env bash
set -euo pipefail

PANEL_DIR="${PANEL_INSTALL_DIR:-/opt/xernerx-panel}"
PULSE_DIR="${PULSE_INSTALL_DIR:-/opt/xernerx-pulse}"
PANEL_REPO="${PANEL_REPO_URL:-https://github.com/Xernerx/panel.git}"
PULSE_REPO="${PULSE_REPO_URL:-https://github.com/Xernerx/pulse.git}"
PANEL_PORT="${PANEL_PORT:-4060}"
HEADLESS_PORT="${PULSE_WEB_PORT:-4050}"

echo "==> Installing Xernerx Panel (:${PANEL_PORT}) + Xernerx Pulse Headless (:${HEADLESS_PORT})"

# 0. Install Docker if missing
if ! command -v docker >/dev/null 2>&1; then
  echo "==> Installing Docker Engine & Compose plugin..."
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker || true
fi

# 1. Install Node.js 22 if missing or < 20
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "${NODE_MAJOR}" -lt 20 ]; then
    NEED_NODE=1
  fi
fi

if [ "${NEED_NODE}" -eq 1 ]; then
  echo "==> Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! command -v pnpm >/dev/null 2>&1; then
  corepack enable && corepack prepare pnpm@12.30.1 --activate
fi

# 2. Install or update Xernerx Pulse Headless
if [ -d "${PULSE_DIR}/.git" ]; then
  echo "==> Updating Pulse Headless in ${PULSE_DIR}..."
  git -C "${PULSE_DIR}" pull --ff-only origin main || true
elif [ ! -d "${PULSE_DIR}" ]; then
  echo "==> Cloning Xernerx Pulse into ${PULSE_DIR}..."
  git clone --depth 1 "${PULSE_REPO}" "${PULSE_DIR}"
fi

echo "==> Building @xernerx/pulse-headless..."
(cd "${PULSE_DIR}" && pnpm install --filter @xernerx/pulse-headless... && pnpm --filter @xernerx/pulse-shared build && pnpm --filter @xernerx/pulse-device-core build && pnpm --filter @xernerx/pulse-headless build)

# 3. Install or update Xernerx Panel
if [ -d "${PANEL_DIR}/.git" ]; then
  echo "==> Updating Xernerx Panel in ${PANEL_DIR}..."
  git -C "${PANEL_DIR}" pull --ff-only origin main || true
elif [ ! -d "${PANEL_DIR}" ]; then
  echo "==> Cloning Xernerx Panel into ${PANEL_DIR}..."
  git clone --depth 1 "${PANEL_REPO}" "${PANEL_DIR}"
fi

echo "==> Building Xernerx Panel..."
(cd "${PANEL_DIR}" && pnpm install && pnpm build)

NODE_BIN="$(command -v node)"

# 4. Register systemd service for Pulse Headless (:4050)
cat >/etc/systemd/system/xernerx-pulse-headless.service <<EOF
[Unit]
Description=Xernerx Pulse Headless Companion (:4050)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${PULSE_DIR}/clients/headless
ExecStart=${NODE_BIN} ${PULSE_DIR}/clients/headless/dist/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PULSE_WEB_UI=true
Environment=PULSE_WEB_HOST=0.0.0.0
Environment=PULSE_WEB_PORT=${HEADLESS_PORT}
Environment=PULSE_REPO_DIR=${PULSE_DIR}

[Install]
WantedBy=multi-user.target
EOF

# 5. Register systemd service for Xernerx Panel (:4060)
cat >/etc/systemd/system/xernerx-panel.service <<EOF
[Unit]
Description=Xernerx Panel Docker Manager & Pulse Slave (:4060)
After=network-online.target docker.service xernerx-pulse-headless.service
Wants=network-online.target docker.service

[Service]
Type=simple
WorkingDirectory=${PANEL_DIR}/apps/daemon
ExecStart=${NODE_BIN} ${PANEL_DIR}/apps/daemon/dist/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PANEL_HOST=0.0.0.0
Environment=PANEL_PORT=${PANEL_PORT}
Environment=PANEL_DATA_DIR=/var/lib/xernerx-panel
Environment=PANEL_REPO_DIR=${PANEL_DIR}
Environment=PANEL_AUTO_PULSE_HEADLESS=false
Environment=PANEL_PULSE_HEADLESS_PORT=${HEADLESS_PORT}
Environment=PANEL_PULSE_HEADLESS_URL=http://127.0.0.1:${HEADLESS_PORT}

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now xernerx-pulse-headless.service
systemctl enable --now xernerx-panel.service

echo ""
echo "==> Done!"
echo "    Xernerx Panel UI:          http://$(hostname -I | awk '{print $1}'):${PANEL_PORT}"
echo "    Xernerx Pulse Headless UI: http://$(hostname -I | awk '{print $1}'):${HEADLESS_PORT}"
