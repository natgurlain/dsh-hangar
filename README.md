# `@natgurlain/dsh-hangar`

Live GPU and Google Colab G4 status dots, compute-unit quota tracking, and start/stop/hold controls for DeepSeek Harness (`dsh`), powered by **[Hangar](https://github.com/natgurlain/hangar)**.

Requires a running [Hangar](https://github.com/natgurlain/hangar) server (locally or over Tailscale/LAN) exposing `/hangar/status`, `/hangar/up`, `/hangar/down`, `/hangar/hold`, and `/hangar/release`.

## Features

- **Always-visible DSH sidebar status pill** (`sidebar.footer.action`):
  - `🟢` up (shows idle countdown like `12m/30m` for Colab G4, active/queued request counts when busy, or `📌` when held)
  - `🟡` starting (shows elapsed time)
  - `🟠` stopping
  - `⚫` parked
  - `🔴` Hangar unreachable
  - Click the pill to open an inline control popover with profile chips (`512k`, `1m`, `nvfp4-512k`), one-click **Start**, **Stop**, and **Hold / Release**, live **Colab Quota** (remaining CU, burn rate, daily/session usage, active VM count), and transparent routing badges (`Routing → <target>`).
- **Settings → Hangar** page (`settings.section`) with full local GPU and Colab G4 details.
- **Slash command `/hangar`**:
  - `/hangar` or `/hangar status`
  - `/hangar up [512k | 1m | nvfp4-512k]`
  - `/hangar down`
  - `/hangar hold` / `/hangar release`
- **Agent tools**: `hangar_status` (read-only) and `hangar_control` (`up` / `down` / `hold` / `release`).
- **Optional macOS menu-bar widget**: [`swiftbar/hangar.10s.py`](./swiftbar/hangar.10s.py) for SwiftBar / xbar.

## Installation

```bash
dsh plugin --profile desktop add @natgurlain/dsh-hangar
```

Or link a local clone:

```bash
pnpm install && pnpm build
dsh plugin --profile desktop add link:/path/to/dsh-hangar
```

## Configuration (`cordis.patch.yml`)

Point `baseUrl` at your [Hangar](https://github.com/natgurlain/hangar) instance (defaults to `http://127.0.0.1:18081`):

```yaml
- id: hangar
  name: "@natgurlain/dsh-hangar"
  config:
    baseUrl: http://your-gpu-host:18081
    pollIntervalMs: 7000
    defaultRemoteModel: qwen4-35b-a3b-colab
    ignoreModels: []
```

## Optional: SwiftBar Setup (macOS Menu Bar)

```bash
brew install --cask swiftbar
mkdir -p ~/.swiftbar-plugins
ln -sf /path/to/dsh-hangar/swiftbar/hangar.10s.py ~/.swiftbar-plugins/hangar.10s.py
open -a SwiftBar
```

Set `HANGAR_URL=http://your-gpu-host:18081` if Hangar is not on `127.0.0.1:18081`.
