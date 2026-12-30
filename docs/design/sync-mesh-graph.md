# Sync panel as a device graph

Status: approved direction (user, December 19); not built; the app shows the simpler device map (`packages/ui/src/device-map.tsx`). Supersedes the "settings form" layout of the Sync panel. Follows `docs/design/WORKFLOW.md`.

## User goal

"Show me the devices in my mesh as a graph. Devices that sync with each other are connected. The longer two devices have not synced, the fainter the link. Click a device to get options such as Remove. Everything else about sync sits below the graph, quietly."

A person opens Sync to answer three questions in this order: are my devices in step, which one has not been seen lately, and how do I add or remove one. Everything else (what is copied, servers, keys, recovery) is rarely used and must not compete with those answers.

## Layout (desktop, phone)

1. Header line: one plain sentence for the state ("All devices are in step", "Laptop has not synced for 3 days", "Only this device"), plus Sync now.
2. The graph, the largest element. Devices are nodes (this device marked "This device"), links connect devices that sync with each other.
   - Link strength is continuous: full strength after a session in the last two rounds, fading to a thin, low-contrast line as the time since the last session grows (about 7 days to the faintest level), a dashed line for a pair that has never met. Strength must never be the only signal: each node shows "synced 3 h ago" as text, and the graph has an accessible text equivalent (the device list).
   - A node that has not synced for a long time shows a plain "Not seen for 12 days" line and a warning tint, not a red alarm.
3. Selecting a node (click, tap, Enter) opens a small panel anchored to it: name, short fingerprint, how it connects (local network, internet, relay), last sync, who added it, and the actions. Actions: Rename (this device only), Remove from this vault (confirmation sentence in plain words: the device keeps what it already downloaded and gets nothing new; this cannot be undone except by adding it again), Copy fingerprint. Right-click on a node opens the same actions.
4. Below the graph, quiet and collapsed by default: Add a device (one flow for phone and computer, one name everywhere), What gets copied (rules, deleted notes), Server, Recovery. Plain words from `docs/testing/novice-2026-12-19-run12.md` section (g); advanced fields (Vault ID, Device token, Vault key, patterns) stay available inside the collapsed part with a one-line "where to find this" hint. No capability of the current panel is removed.

Phone: the graph is a vertical, tappable arrangement with the same strength rule; the node panel is a bottom sheet above the dock. Both Glacier themes and both densities; reduced motion keeps the graph static.

## Data and slices

What exists today: `DeviceMap` (`packages/ui/src/devices.ts`, mirror of `pkm_mesh_native::map::DeviceMap`) lists devices with `last_session_at` and `via` seen from THIS device only, and the desktop panel draws a star with three line states (`packages/ui/src/device-map.tsx`). The web build has no mesh. Removal exists for server vaults (`server_remove_device`); a mesh-only removal command is to be confirmed in the core.

- Slice 1 (UI only, no protocol change): the graph with continuous fade from this device's own `last_session_at`, node panel with details, Remove through the existing commands where they exist (disabled with a visible reason where a host has none), plain header sentence, quiet sections below, plain wording. Probe with a synthetic mesh fixture on desktop and a fixture host on web.
- Slice 2 (architect-owned, touches the mesh protocol, therefore needs its own design and the user's go): links between OTHER devices (device A <-> device B) need each device to share signed "last synced with X at T" records inside the mesh state, with no new secrets in the records. Until then the graph shows links from this device and says so in the legend.
- Slice 3: mesh-only removal in the core if slice 1 finds none (atomic, journaled like other mesh state changes, never deletes notes).

## Safety

Remove never deletes notes on any device. Fingerprints and device names are shown, keys, tokens, setup codes and recovery words never appear in the graph, the node panel, errors, logs or screenshots. Read-only external vaults show the graph and disable Remove with the reason. Tests: graph strength function (pure), label text, accessible list, node panel actions per host capability, no secret strings in the DOM (probe), phone and desktop in both themes.
