# Live UI refinement

A local loop for comparing the V9 design draft with the live app while
refining `packages/ui`. Both servers run on the Bazzite desktop; nothing here
changes the firewall or the network.

## Start and stop

```bash
# on the Bazzite desktop, from the checkout root
scripts/run_heavy.sh --wait -- scripts/ui_live.sh
```

`ui_live.sh` is long-running and holds one heavy slot for as long as it runs.
The session that started it MUST stop it when the refinement session ends.
Press Ctrl-C (or send SIGTERM to the `run_heavy.sh`/`ui_live.sh` process); the
script traps both signals and stops both servers. Do not leave it running.

On a fresh checkout `ui_live.sh` runs `npm run wasm` first, but only when
`apps/web/public/pkm_web.wasm`, `apps/web/public/pkm_mermaid.wasm` or
`apps/web/src/generated` is missing or older than a Rust source under `crates/`
(or the root `Cargo.toml` / `Cargo.lock`). It sets
`NODE_OPTIONS=--max-old-space-size=4096`.

## URLs

With the desktop at `192.168.0.15` (the script prints the LAN address it
finds):

- Live app (Vite): <http://192.168.0.15:5173/>
- Design draft (static): <http://192.168.0.15:5174/standalone.html>

Useful draft addresses:

- Workspace: `standalone.html?page=desktop`
- Welcome: `standalone.html?page=welcome`
- Phone: `standalone.html?page=mobile`
- Theme without using the selector: append `&theme=light` or `&theme=dark`

The live app opens the welcome screen until a vault is chosen. Append
`?store=opfs` for the local spike store used by the automated checks, which
also exposes `window.pkmSpike` for seeding a synthetic vault from the console
or from Playwright.

From another machine on the LAN, reachability can be checked with:

```bash
curl -sI http://192.168.0.15:5173
curl -sI http://192.168.0.15:5174
```

If a port does not answer, do not change the firewall here. On the desktop,
the owner would allow the port for the current network with:

```bash
sudo firewall-cmd --add-port=5173/tcp --add-port=5174/tcp
```

## Hot reload

- **CSS and TSX:** instant. Vite watches `packages/ui` and `apps/web` through
  the dev server's filesystem allowance; a save updates the open page through
  HMR with no full rebuild and no `npm run wasm`.
- **Rust / WASM:** not watched by Vite. When a Rust source changes, stop the
  servers, run `npm --prefix apps/web run wasm`, then restart `ui_live.sh`
  (or restart it and let its staleness check do the same). Reload the page
  afterwards.
- **Draft:** it is static HTML/CSS/JS. Reload the browser tab after editing a
  file under `docs/design/examples`; there is no hot reload on port 5174.

## Checking the real desktop app

The browser view is a proxy. To see the same UI in the native window:

```bash
cd apps/desktop
npm run tauri dev
```

Use a synthetic vault only. The desktop build is a separate, heavier job; run
it through the repository's heavy-job rules and stop it when done.

## Side-by-side comparison

`scripts/ui_compare.mjs` captures the draft and the live app in the same
viewport, for Glacier light and dark, and writes labelled PNGs with the draft
on the left and the app on the right. It seeds a synthetic vault with a
"Knowledge systems" note (tags, a quote, a list and a table) plus
`Research/`, `Projects/`, `Sources/` and `Daily/` folders. It uses a device
scale factor of 1 so both halves are pixel-comparable.

```bash
# Bazzite desktop, with ui_live.sh already running
scripts/run_heavy.sh --exclusive --wait -- \
  node scripts/ui_compare.mjs \
  /var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/ui-live-compare \
  --draft-url http://127.0.0.1:5174 \
  --app-url http://127.0.0.1:5173
```

The output folder contains `workspace-note-{light,dark}.png`,
`welcome-{light,dark}.png`, `settings-{light,dark}.png`,
`mobile-412x915-{light,dark}.png` and a `manifest.json` with the viewport,
draft state and any page errors per capture. Keep the captures under the
`iris-frostflake` data folder, not in the repository or the user's notes.
