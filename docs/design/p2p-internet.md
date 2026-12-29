# Device-to-device sync beyond the local network

Agreed with the user on December 21, 2026. Builds on [p2p.md](../p2p.md).
Steps 1 to 3 are built (step 3 on December 24), and the browser on December 26;
the rest is design.

## Order

1. Remove a device in the app.
2. Desktop: the internet path (`pkm-mesh-iroh`) inside the running mesh
   service, a relay setting, and the self-hosted relay with its wizard.
3. Pairing at a distance.
4. Repeat the crypto and mesh review, then the public relay.

Android and the web follow step 3 and can use an own relay before the public
one exists. Android starts with a test on a real phone of what already works.

## Connection

Local network first, then directly over the internet, then through a relay.
A relay stores nothing: both devices must be on with the app open, or a third
device carries the change. It sees IP addresses, device keys, who talks to
whom, when and how much; never notes, file or device names, or pairing codes.

Two defects were fixed with step 2: `MeshService::round` dialed remembered LAN
addresses one after another with no time limit, so a laptop away from home
stalled; and `Node::accept` waited for one peer's stream before taking the next
connection, so one silent client blocked the rest.

## Settings → Sync → Outside your home network

Off, **Frostflake public relay**, or **Own relay**. All devices of a group use
the same relay; a new device gets it in the pairing link. The public choice
stays hidden until step 4 is done.

The public relay has a small question mark. Its text opens on hover, focus and
tap:

> Helps your devices find each other when they are not on the same network.
> Your notes are locked on your device and only your other devices can unlock
> them, so the relay passes on data it cannot read, and it keeps no copy. Like
> any internet service, it can see your IP address and when and how much your
> devices sync.

## Relays

One small program on the `iroh-relay` library, with two modes.

**Own relay**: set up like the sync server. The app asks for the domain and
gives a ready configuration; `docker compose up -d`; one command prints a link
with the address and token; the app takes the link and tests it. Accepted
shortcuts: one token for all devices, made by the server; the token travels
in the setup and pairing links (whoever gets one can use the relay, not read
notes); Caddy gets the certificate; no UDP port 7842 by default, so devices
behind two routers usually stay on the relay. Not shortened: HTTPS, a required token, the
one-time pairing code, approval, and the membership check on every session.
The relay behind Caddy works (`scripts/docker_relay.py`, December 22).
Until step 3 each device gets the link by hand. The relay signs for its exact
address, so it keeps its own name and puts it in the link.

**Public relay**: no account or token. Traffic is encrypted, so the relay
cannot tell Frostflake from another iroh application; limits are what stops
abuse. It must not run on the user's home server host.

| Threat | Answer |
| --- | --- |
| One device uses too much | Byte rate per connection (in `iroh-relay`), daily volume per device key and per address |
| Many made-up keys | Connection and volume limits per IP address (IPv6 per /64), since keys are free to make |
| Connection floods | Limit on accepting new connections: **ours to build**, or the proxy's (`iroh-relay` 1.7 has the setting, documented as not implemented); time limit on unfinished handshakes (in `iroh-relay`, 30 s) |
| Known abusers | Temporary automatic blocks, a manual block list |
| Traffic floods (DDoS) | Cannot be stopped in the program: the hosting provider's network protection |
| Unexpected cost | A total monthly cap, then lower speed, and an alert |

The relay only forwards between devices connected to it, so it cannot be
aimed at another site. If it is down, notes stay on the devices and the local
network and direct connections already open keep working. Counters live in
memory; addresses are kept only for the length of a block, and no log links
two devices. Load and limit tests are part of step 4.

## Pairing at a distance

Built December 24 as part of the one pairing there is: the same QR or typed code
works on the local network and through a relay, tried at the same time
([crypto.md](../crypto.md) 4.5). The code allows five wrong attempts and is used
up only when a device is added. Both people confirm. The state lock is not held
while waiting for them. Without a relay of the user's own the project's relay is
the meeting place, and both devices keep it if they needed it.

## In the browser

Built December 26. The web app joins a group with the same QR or typed code and
is a device like any other: the same session, membership checks, merging and
conflicts (`pkm-mesh`), in WebAssembly (`crates/pkm-mesh-web`). It has no local
network and no direct path, so everything goes through the relay, encrypted
between the two devices (QUIC with their device keys).

- **The whole of it (December 28).** A browser starts a group, with its
  recovery kit, adds and removes devices, changes its relay and answers
  conflicts. It shows a code only once its relay answers, and shows a new one
  when the relay changes: a code that names a relay nobody waits at is no use.
- **One way at a time.** A vault syncs with devices, with a server, or not at
  all. The choice is stored for the vault; every tab hears of a change and
  follows. Whichever tab leads also holds a Web Lock named for the vault, and so
  does a setup, so two ways never run together, also not while they change.
  The setup and unsent changes of the way that rests stay, for the way back.
- **Both online at once.** It syncs only while its tab is open; Settings, the
  start screen and the state card say so. A closed tab catches up when opened.
- **A typed code** is enough when the group uses the Frostflake relay. A group
  with its own relay needs the QR code, which names it, or its link.
- **One browser, one device.** Tabs of a vault elect one by a Web Lock; the
  others send their calls to it. Each start also takes ownership of the records
  in IndexedDB, and a write by an earlier owner is refused, so a tab that slept
  cannot write over the one that took over. A tab that lost the vault waits for
  the lock again and never takes the records back by itself. Deleting a vault
  takes the lock from every tab first.
- **Keys.** The device key and the relay link are sealed with a WebCrypto key
  that cannot be exported ([crypto.md](../crypto.md)). The relay's token goes in
  a WebSocket subprotocol, never in an address: browsers and proxies log those.
  A relay of one's own must be updated for that.
- **Lost browser data.** Without its key or with damaged records a browser stops
  and asks to join again; it never starts as an empty device under the old name.
  A vault whose storage is gone or was replaced takes the notes from the group
  and does not pass the emptiness on as deletions. One whose user deleted every
  note is empty on purpose, and stays so.
- **Power cuts.** A browser cannot tell when a file is safely on the disk. After
  a start, a file from the last minute that is back at an earlier text is
  written again, unless it was saved later than what this device had taken:
  that is the user's undo. An older text nobody saw counts beside the newer one,
  never on top of it.
- **Cut connections.** A file is written only when it is complete, records are
  saved before anything is sent, and a session that broke off is repeated. After
  a cut in the middle of a session it can take half a minute to go on.
- **No space.** A new note whose text does not fit is taken away again, or
  finished later; an empty file the mesh began never counts as an edit. Until
  there is space that browser's sync stops and says so.
- **Left out.** Files over 100 MB, and names the browser cannot store, stay
  where they are; Settings lists them.
- **Size.** 4.40 MB, 1,205,026 bytes compressed (iroh alone: 667,870), fetched
  by a browser that joins and kept for offline use from then on. `pkm_web` and
  its cap are as before.

A device that was let in but has not heard so, because the connection went
first, treats its own notes as any member does, and shares them once it hears.
Any device that learns it was removed leaves its folder alone from then on:
what was written there since stays there, and nothing goes out.

Checked by `scripts/web_mesh.mjs` with real browsers, a relay, a server and a
native device. Not covered: Firefox, Safari, Android and the public relay itself.
