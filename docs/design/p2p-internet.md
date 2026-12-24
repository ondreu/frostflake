# Device-to-device sync beyond the local network

Agreed with the user on December 21, 2026. Builds on [p2p.md](../p2p.md).
Steps 1 to 3 are built (step 3 on December 24); the rest is design.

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

## Kept open for Android and the web

Session messages do not change; transports sit behind an interface; tokens
work from a browser; the relay has a publicly trusted certificate. iroh 1.7
compiles for `wasm32`, about 750 kB compressed on its own (December 21), so it
must be a lazy module; the session needs a non-blocking form and the content
security policy needs `wss:`.
