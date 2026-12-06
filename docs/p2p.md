# Peer-to-peer sync (design draft)

Draft of December 6, reviewed by Iris the same day (see **Review with
Iris** at the end). The user's decision below supersedes the hub proposal;
nothing here is built. The goal, from the user: devices pair by scanning a QR code and then
sync with no further setup, with as little dependence on a server as
possible. The connection order agreed with the user is a direct connection
first, then the user's own always-on device, then a free public relay with
caps as the last fallback.

## Decision (December 6): devices sync directly, with no server

The user decided that sync should run between the user's devices directly
and only: no sync server and no hub that the others depend on. Any two
devices that are online at the same time exchange what the other is
missing, so a change reaches every device through whichever devices meet,
even if two of them are never online together. This replaces the hub as
the goal; the hub sections below stay as the record of the first draft.
The self-hosted server already built remains available but is no longer
the main path.

What this means, plainly:

- **No server holds the vault, even encrypted.** Devices authenticate each
  other with keys exchanged at QR pairing.
- **A change needs a path of meetings.** If the phone is only online by day
  and the laptop only at night, they sync only when some device meets
  both. An always-on device the user already has (the NAS, a home
  desktop) can run as an ordinary peer that is simply online more often.
  It is not special and the others do not depend on it.
- **Finding each other.** On the same network, devices find each other
  directly (local discovery). Across the internet, two devices behind home
  or mobile routers usually need a meeting point to start a connection
  (hole punching), and sometimes a relay that forwards encrypted bytes it
  cannot read. That relay stores nothing. A setting can turn it off, so
  sync then runs only on the local network or through reachable devices.
- **Prior art.** Syncthing already syncs files between devices without a
  server. The difference here is that sync is built into the notes app
  (Markdown-aware merges, conflict copies the editor understands, pairing
  by QR, end-to-end encryption, the same rules on desktop, Android, and
  the web), with no separate tool to install and configure.

## Mesh design sketch (for review with Iris)

The current engine relies on a server to order changes (see the next
section). Without one, the order comes from the devices:

1. **Per-file version vectors.** Each file version carries a vector of
   (device, counter) entries and its content hash. A version replaces
   another only if its vector dominates; concurrent versions are merged by
   the existing three-way merge when a common ancestor is known, otherwise
   kept as a conflict copy, chosen the same way on every device so all
   devices end up with the same files.
2. **Pairwise reconciliation.** Two devices exchange a summary (each
   device's highest counter seen), then send only the versions the other
   lacks. A device forwards versions it learned from others, so changes
   travel through any chain of meetings.
3. **Deletions and renames** travel as versions too (tombstones), removed
   only once every paired device has acknowledged them.
4. **Device keys.** Each device has a key pair; pairing by QR adds the
   other's public key to a signed membership list that also syncs.
   Revoking a device removes its key, and the others stop talking to it.
   The vault key for at-rest encryption of copies stays as today.
5. **Transport.** QUIC with pinned device keys: local discovery first,
   hole punching across the internet, an encrypted relay only when needed
   and only if allowed. iroh (Rust, Android-capable) is the first
   candidate.
6. **Web.** A browser cannot accept incoming connections. The web app
   would connect out to one of the user's devices (through the relay over
   WebSocket or WebTransport) and sync with it like any other peer while
   the tab is open.

Build order: the reconciliation model and its tests with three to five
in-process devices that meet in random orders (convergence, merges,
conflict copies, deletions, a device returning after a long time, a
revoked device), then two real devices on one network, then QR pairing,
then the internet path with hole punching and the optional relay, then
Android and the web.

## What the current protocol needs from "a server"

Sync today (`docs/sync.md`) relies on one place that:

1. **Orders changes.** Each accepted version gets the next vault sequence;
   devices pull "everything after N".
2. **Decides races.** A push names each file's parent version; the server
   accepts it only if the parent is still the head (compare-and-swap). The
   loser pulls, merges, and pushes again.
3. **Stores sealed blobs and history** while the other devices are offline.
4. **Authenticates devices** with per-device tokens and revocation.

Everything else (encryption, merging, conflict copies, renames, collisions,
rewinds, the size limit) already runs on the devices. The server never
reads content.

## Proposal: a hub on one of the user's devices

Keep the protocol and run the server role inside one device, the **hub**:
the always-on device if the user has one (NAS, home desktop), otherwise the
device the user picks (usually the desktop). The hub embeds the same store
as `pkm-sync-server` (`crates/pkm-sync-server` as a library) next to its own
replica, and the other devices sync with it exactly as with a server. Only
the transport changes.

Why this first:

- No new consistency model. Ordering, compare-and-swap, rewind recovery,
  and every existing test carry over unchanged. A truly serverless model
  (per-device logs, version vectors, deterministic fork resolution) is a
  large redesign; it can come later if the hub proves too limiting.
- It matches the agreed order: the user's always-on device is the hub, and
  a relay only carries connections to it when a direct path fails.
- Self-hosted and hosted servers stay the same thing as a hub that never
  edits notes, so a vault can move between them.

Limits:

- When the hub is off, the other devices cannot sync with each other. They
  keep working and catch up when it returns. A later step could let any two
  devices exchange changes directly and reconcile through the hub
  afterwards.
- Losing the hub's store is the same as restoring a server from an old
  backup, which is already handled: devices send back what it lost.
  Moving the hub to another device reuses the same path.

## Transport: direct, then relay

Use a QUIC peer-to-peer library with hole punching and relays, such as
[iroh](https://www.iroh.computer/) (Rust, Android-capable, open-source relay
server). Each device has a key pair; its public key is its network
identity. A connection is end-to-end encrypted by QUIC between the two
devices, so a relay sees only ciphertext of ciphertext (notes are already
sealed with the vault key).

1. **Direct:** same LAN, IPv6, or a hole-punched path. Expected for most
   home and office networks.
2. **Own device:** the hub is the user's own device; nothing extra.
3. **Relay:** when both sides are behind strict NATs (mobile carrier
   networks), traffic goes through a relay. Options: the project's free
   public relay with per-device rate and monthly volume caps, a relay the
   user runs (it can live next to a self-hosted server), or a hosted relay
   later. The relay never needs the vault key.

The existing HTTP API runs over a QUIC stream, so the client engine and the
hub's store stay the same. Browsers cannot open raw QUIC; the web app would
reach the hub through a relay over WebSocket or WebTransport, or through a
self-hosted server.

## Pairing by QR code

The hub shows a QR code with:

- the vault id and the hub's public key (its address for the transport),
- a one-time pairing secret, valid for a few minutes,
- optionally the current direct addresses, to skip discovery on a LAN.

The QR code never contains the vault key. The new device connects to the
hub, and both run a password-authenticated key exchange (PAKE, such as
SPAKE2 or CPace) over the pairing secret, so someone who only relays or
observes the connection learns nothing. The hub then asks the user on its
screen: "Add device *Pixel 8*?". On approval it sends the vault key and a
new device token over the authenticated channel and records the device.
A photographed QR code is useless after it expires or is used, and never
without the approval on the hub.

Revocation stays as today: the hub removes the device's token and public
key. Key rotation (after a lost device) is a separate, later design that
also applies to servers.

## Phases

1. **Hub over the existing HTTP API on the LAN.** The desktop (or a NAS
   service) runs the store and serves it on the local network; devices
   connect by address. Tests: the existing engine tests plus a hub restart
   and a hub that loses its store.
2. **QR pairing with PAKE and approval on the hub.** Tests: an expired code,
   a reused code, a refused approval, a wrong secret, and that the key never
   appears in the QR payload or logs.
3. **QUIC transport with direct connections and hole punching.** Tests on
   the LAN, across two NATs, and with a simulated strict NAT.
4. **Relay fallback with caps,** first self-hosted, then a public one.
   Measure the share of relayed connections and the bytes per device before
   promising a free tier.
5. **Hub moves:** promote another device when the hub is gone, reusing
   rewind recovery.

## Questions for review

- Is a hub on one device acceptable as the first P2P step, given that sync
  pauses while it is off?
- iroh or another transport (libp2p, WebRTC data channels for browser
  reach)? Requirements: Rust, Android, relay that only sees ciphertext,
  self-hostable relay.
- Should a phone ever be the hub? (Background limits on Android make it a
  poor one.)
- PAKE choice and the approval flow; how the web app pairs.

## Review with Iris (December 6)

Iris accepted the hub as the first step and raised these points; they are
part of the design now.

- **Name and promise.** Call it hub sync in the UI and docs. "Direct first"
  means direct to the hub; two other devices cannot sync while the hub is
  off. Edits stay local and queued, and the UI says "hub offline".
  Device-to-device sync stays a later step.
- **The hub is a service.** On Linux and Windows it runs in the background
  with the UI closed; on the NAS it is a container. A desktop that sleeps is
  not an always-on hub. The hub's own vault is an ordinary client of its
  own store, not a special code path.
- **Hub moves need an epoch.** Pin the hub's public key and a hub epoch;
  devices refuse an older epoch, and the old hub must be demoted or revoked
  explicitly, so a returning old hub cannot create a second history.
  Tests: a restored store, a replaced hub device, an old hub returning with
  stale state, two devices edited while the hub was off, conflict copies
  after a move.
- **Headless approval.** A NAS has no screen: approve a new device from an
  already-paired device, an authenticated admin page, or a CLI command.
- **Transport.** iroh for the first spike; libp2p only if iroh disappoints
  on Android, NAT, or relays; WebRTC only for browsers. The HTTP API does
  not run over QUIC as is: choose HTTP/3 or a small framed request and
  response protocol over QUIC streams before phase 3. Keep the engine on
  the `Transport` trait (`pkm_sync::api` already separates the API from
  the HTTP client).
- **Phase 1 uses HTTPS,** with an internal CA if needed; plain HTTP on the
  LAN would expose tokens and metadata.
- **QR payload:** the hub public key, a relay URL or ticket, and current
  addresses, so the first connection works behind NAT and a device that
  changes networks can find the hub; expiry, one use, an attempt limit, no
  vault key, never logged, and a device name or fingerprint shown before
  approval. Use a vetted CPace or SPAKE2 library; the secret never reaches
  the relay. Test that the secret and key never appear in hub or relay logs.
- **Relays** see ciphertext plus timing, sizes, IP addresses, and device
  keys; say so. Caps need authenticated device identity, not only IP
  limits. Measure the relayed share before calling direct connections the
  common case (carrier and symmetric NATs relay).
- **Bind device tokens to the QUIC identity key,** so a stolen token alone
  cannot connect, and revocation removes both.
- **Phones are not hubs** by default (Android background limits, battery,
  storage); at most a temporary foreground hub with a warning.
- **The web app** cannot hold a QUIC identity or speak raw QUIC. It reaches
  a hub or server over HTTPS (so the hub must expose HTTPS for web clients)
  and pairs separately: a QR code scanned by a paired phone, or a URL with
  the one-time secret in the fragment, then approval on the hub, which
  returns a token and the vault key.
