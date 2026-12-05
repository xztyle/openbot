# Atelier Desktop (Tauri v2)

Native macOS wrapper (`Atelier.app`) around the Atelier web workspace at `https://bots.delynith.com/app`.

## What it provides

- Standalone macOS `.app` (`com.delynith.atelier.desktop`) with the Atelier squircle Dock icon.
- Persistent sign-in cookies (including Cloudflare Access) and direct WebSocket connections.
- Native macOS menu bar (`Atelier`, `Edit`, `View`, `Window`), Cmd+W hide-to-Dock, and Dock reopen.
- Native macOS Dock unread badge synced with `navigator.setAppBadge` / `navigator.clearAppBadge`.
- Native macOS Notification Center alerts bridged from `window.Notification`.
- External links and OAuth popups handed off to the default macOS browser.
- File downloads saved directly to `~/Downloads`.
- `atelier://` deep-link registration and persisted window geometry.

## Build and install on macOS

```bash
cd apps/desktop
bunx @tauri-apps/cli@2 build --bundles app
cp -R src-tauri/target/release/bundle/macos/Atelier.app /Applications/Atelier.app
```
