param(
    [string]$PanelDir = "$env:ProgramData\Xernerx\Panel",
    [string]$PulseDir = "$env:ProgramData\Xernerx\Pulse",
    [int]$PanelPort = 4060,
    [int]$HeadlessPort = 4050
)

$ErrorActionPreference = 'Stop'
Write-Host "==> Installing Xernerx Panel (:$PanelPort) + Pulse Headless (:$HeadlessPort)"

if (!(Test-Path $PulseDir)) {
    git clone --depth 1 https://github.com/Xernerx/pulse.git $PulseDir
}
Push-Location $PulseDir
pnpm install
pnpm --filter @xernerx/pulse-shared build
pnpm --filter @xernerx/pulse-device-core build
pnpm --filter @xernerx/pulse-headless build
Pop-Location

if (!(Test-Path $PanelDir)) {
    git clone --depth 1 https://github.com/Xernerx/panel.git $PanelDir
}
Push-Location $PanelDir
pnpm install
pnpm build
Pop-Location

Write-Host "==> Build complete. Start Panel with:"
Write-Host "    `$env:PANEL_PORT=$PanelPort; `$env:PANEL_PULSE_HEADLESS_DIR='$PulseDir'; `$env:PANEL_PULSE_HEADLESS_PORT=$HeadlessPort; node '$PanelDir\apps\daemon\dist\index.js'"
