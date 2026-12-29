# Self-hosting the sync server

`pkm-sync-server` is a blind mailbox for your devices. It stores only
encrypted data: sealed note versions and blobs, and the order in which
versions arrived. It never sees note text, file names, keys, or pairing
codes. Your devices hold the keys; the server cannot read your vault.

The server can still refuse service, withhold or replay data, and it sees
connection times, sizes, and the addresses that connect. Run it on a machine
you control, behind TLS.

Status: the source build, first start, setup, device removal, backup, and
restore steps were run on December 7, 2026 with a release build and synthetic
data. The Docker/Compose and Caddy path was run end to end on a server host on
December 9, 2026 with synthetic data: a rootless-Podman image built on the build desktop,
transferred to the server host, browser and native clients paired, exact bytes synced
both ways, a rotation completed, and `/v1/about` checked. The native CLI
`--ca-file` gap noted in the December 9 run was closed on December 9, 2026
(`pkm-sync-client join` and every other command now accept `--ca-file`,
with `SSL_CERT_FILE` as the fallback; see section 4 and "What was checked").

## 1. Requirements

- A machine that stays on, with disk space for your vault and its history.
- Rust (to build from source), or Docker with Compose (for the container
  option).
- A name your devices use to reach it, and HTTPS in front of it for remote
  devices (section 4).

## 2. Install

### Build from source

In a clone of this repository:

```sh
cargo build --release -p pkm-sync-server
```

The binary is `target/release/pkm-sync-server`. Copy it somewhere on the
server's path, for example `/usr/local/bin/`.

### Docker (Compose with Caddy)

`deploy/sync-server/` has a Compose file that runs the server with Caddy in
front of it for HTTPS. In `deploy/sync-server/`, create `.env`:

```sh
SYNC_HOST=sync.example.home
SYNC_TLS=internal
# Exact browser origin, scheme + host + port, when the web app is used.
# Leave empty when only native clients use this server.
SYNC_WEB_ORIGINS=https://notes.example.home
```

`SYNC_HOST` is the name your devices use. `SYNC_TLS` is `internal` (Caddy's
own certificate authority, for your network) or an email address (a public
Let's Encrypt certificate; `SYNC_HOST` must then be a public DNS name that
points here, with ports 80 and 443 open). If other services use ports 80 and
443, set `SYNC_HTTPS_PORT` and `SYNC_HTTP_PORT` in `.env` and use those
ports in device settings. For a browser, `SYNC_WEB_ORIGINS` must contain the
exact origin the page is loaded from (`http://127.0.0.1:4173` in the local
headless check, or the public `https://notes.example.home`); an empty value
allows no browser origin. The guide previously omitted this setting.

```sh
docker compose up -d --build
```

If the image is built on another machine (for example a the build host with
Podman), build it there and transfer the archive; do not build on the server host:

```sh
# On the build host:
podman build --format docker -f Dockerfile.sync-server -t pkm-sync-server:selfhost .
podman save --format docker-archive pkm-sync-server:selfhost | ssh user@nas \
  'docker load && docker tag localhost/pkm-sync-server:selfhost rust-pkm-sync-server:latest'
```

The equivalent Docker commands are
`docker build -f Dockerfile.sync-server -t pkm-sync-server:selfhost .`,
`docker save pkm-sync-server:selfhost | ssh user@nas 'docker load'`, and the
same tag. The Compose file refers to `rust-pkm-sync-server`, so tag the loaded
image that way. A Docker Hub pull can stall before the build starts; using a
cached base image or a local registry is preferable to changing the server host.
Run every `docker compose` command in `deploy/sync-server/`, where `.env` is.
The server and Caddy share a private network (`192.0.2.0/24`), where
Caddy has the fixed address `192.0.2.2`. The server trusts only that
address to forward client addresses (`--trusted-proxy`), so rate limits
apply per device and not to everyone at once. If that subnet is taken on
your host, change it and Caddy's address together in `compose.yaml`.
The Compose project is named `pkm-sync`, so its volumes are
`pkm-sync_sync-data` and so on. The container's entry point is
`pkm-sync-server /data`, so admin commands below read
`docker compose exec -T sync pkm-sync-server /data COMMAND`.

Without Compose, the image serves plain HTTP on port 8080 and needs your own
TLS proxy:

```sh
docker build -f Dockerfile.sync-server -t rust-pkm-sync-server .
docker run -d --name pkm-sync -p 127.0.0.1:8080:8080 \
  -e PKM_SYNC_ALLOWED_HOSTS=sync.example.home -v pkm-sync-data:/data rust-pkm-sync-server
```

A bind mount instead of a volume must be owned by user 10001 with mode 700.

## 3. First start

The server keeps everything in one state directory, the data directory. It
must be private to the server's user (mode 700). The server refuses to start
if other users can read it:

```
pkm-sync-server: /dev/shm/pkm-selfhost-test/open must not be accessible to other users (chmod 700)
```

The directory holds `sync.sqlite3` (the database, with `-wal` and `-shm`
files while the server runs), `blobs/` (sealed data), and, until the first
device is set up, a `setup-code` file. The server creates the database files
owner-only (mode 0600). Put the directory on the server's own disk, not on a
shared folder.

Create the directory and start the server on the loopback address, with the
name clients will use:

```sh
mkdir -m 700 -p /var/lib/pkm-sync
pkm-sync-server /var/lib/pkm-sync serve 127.0.0.1:8080 --allowed-host sync.example.home
```

The server prints one line to stderr and then waits:

```
pkm-sync-server: listening on 127.0.0.1:8080
```

`--allowed-host` is a name without a port that the `Host` header may carry,
in addition to `localhost` and the loopback addresses. Other names get HTTP
421 `unknown_host`. The same list can come from `PKM_SYNC_ALLOWED_HOSTS`
(comma-separated), which containers use. Behind a proxy, list the public
name.

`GET /v1/about` needs no auth and returns the server's name, version,
license, and source URL, so users of a network service can get its source
(AGPL-3.0-or-later, section 13).

### Set up the first device

The first device creates the vault. Setup uses a one-time code, which the
server writes when it has no vault yet:

```sh
pkm-sync-server /var/lib/pkm-sync setup-code
```

It prints a 64-character hex code to stdout. Treat it as a password: anyone
who has it can create the first device while no vault exists. Run the command
on the server, not in shared logs. The server keeps only a hash of the code
in its database; the `setup-code` file holds the code until it is used, and
the server deletes that file at setup. `serve` also creates the code (and
the file) on first start when no vault exists yet, so the file appears
without running `setup-code` — the command then just prints it.

The code works **once, for the first device only**. Send it with a device
name:

```sh
curl -sS -w '\nHTTP %{http_code}\n' -H 'Host: localhost' -H 'Content-Type: application/json' \
  -d '{"setup_code":"<setup code>","device_name":"laptop"}' \
  http://127.0.0.1:8080/v1/setup
```

On success the response is `HTTP 200` with JSON holding `vault_id`,
`device_id`, and `token`:

```
{"vault_id":"<vault id>","device_id":"<device id>","token":"<token>"}
HTTP 200
```

The token is the device's password to the server. The response is the only
time it is shown: save it in a file only you can read (mode 0600) on that
device, and never paste it into a chat or a ticket. The vault key stays on the
device; the server never receives it.

A second request with the same code, or any unknown code, returns
`HTTP 404` with `{"error":"not_found"}`. Once a vault exists, `setup-code`
prints nothing to stdout, reports `pkm-sync-server: this server is already set
up; add devices from the app` on stderr, and exits with 1.

In the apps, Settings → Sync offers the same first-device setup: enter the
server address, this code, and a device name, and the app claims the server
(recovery kit, then done). A recovery passphrase set there opens the vault
without the 24 words; the server stores the words sealed with it, so choose a long
one ([crypto.md](crypto.md) 4.12). The `curl` request above remains the manual path
for headless or scripted setup.

### Use the server beside sync between devices

A notebook that syncs directly between devices can use the same server for the
times when they are not on together. It needs no setup code and no vault on the
server, and does not touch one that is there. Print a code:

```sh
pkm-sync-server /var/lib/pkm-sync mailbox-code
```

With Compose, in `deploy/sync-server/`:

```sh
docker compose exec -T sync pkm-sync-server /data mailbox-code
```

It prints `XXXX-XXXX-XXXX-XXXX`, good for one use within an hour. In the app,
open Settings → Sync → Mesh sync → Your own server → Also use my server, and
enter the server's address and the code. On the other devices enter the address
and leave the code empty.

- A browser needs its page's address in the allowed origins (section 4).
- A reverse proxy must pass the original `Host` header with its port, as Caddy
  does (in nginx `$http_host`, not `$host`). Devices sign the name and port of the
  server they log in to, and the server compares them.
- A notebook may take 10 GiB there; `--mailbox-limit-mb MB` after `serve`, or
  `PKM_SYNC_MAILBOX_LIMIT_MB`, changes that. What every device has is deleted.
- The changes are in `mailbox.sqlite3`, sealed by the devices. The server sees
  sizes, times, addresses and the devices' public keys
  ([p2p.md](p2p.md), "The user's own server as a mailbox"). A backup of it is not
  needed: a lost or restored one is filled again by the devices, and an old one
  brings no deleted note back. A new server needs a new code.

## 4. HTTPS

Remote devices must reach the server through TLS. The server itself speaks
plain HTTP on its listen address, so put a reverse proxy in front of it and
publish only the proxy's port. Do not bind the server to `0.0.0.0` on a
network that others can reach.

Caddy example, for a server on your network with Caddy's own certificate
authority (`tls internal`). The server listens on `127.0.0.1:8080`, as in
section 3:

```
{
	auto_https disable_redirects
}

sync.example.home:8443 {
	tls internal
	reverse_proxy 127.0.0.1:8080 {
		# Pass events and long polls through at once.
		flush_interval -1
	}
}
```

This is the example used in the server host run on December 9, 2026. Validate the
file with `caddy validate --config Caddyfile` before you start Caddy.

With `tls internal`, devices must trust Caddy's root certificate. Copy
`root.crt` from Caddy's data directory, under `pki/authorities/local/`, to each
device and give that copy as the client's CA file:

```sh
docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > caddy-root.crt
```

For `pkm-sync-client`, pass it with `--ca-file` on every command that talks
to the server, for example:

```sh
pkm-sync-client join https://sync.example.home:8443/v1/pairing/SLOT 123456 Laptop --ca-file caddy-root.crt
pkm-sync-client /path/to/vault --state STATE --server https://sync.example.home:8443 --vault-id ID --token-file token --key-file key --device laptop --ca-file caddy-root.crt
```

The same option is accepted by `rotate`, `add-session`, and `remove-device`.
The PEM's certificates are added to the normal public roots; the option never
turns off verification or replaces the public roots. When `--ca-file` is
omitted, `SSL_CERT_FILE` is used if it names a PEM file. An unreadable or
invalid PEM fails with an error naming the file, not its contents.

Devices that do not trust the CA fail with `invalid peer certificate:
UnknownIssuer` (or `could not be reached` from `pkm-sync-client`). A browser
needs the root in its trust store (or a public certificate); headless
Playwright can use `ignoreHTTPSErrors` for a synthetic check, but that is not
a user-facing fix. With a public certificate from Let's Encrypt (`tls`
followed by an email address and a public name), no CA file is needed.

Caddy connects from this machine, so the server must be told to believe it.
Start the server with `--trusted-proxy 127.0.0.1` (the flag may repeat, once
per proxy address):

```sh
pkm-sync-server /var/lib/pkm-sync serve 127.0.0.1:8080 --allowed-host sync.example.home --trusted-proxy 127.0.0.1
```

Caddy sets `X-Forwarded-For` and `X-Forwarded-Proto`. With the flag, the server
takes each client's address from the right-most `X-Forwarded-For` entry that
is not a trusted proxy, so rate limits are per client, and it takes the scheme
for join links from `X-Forwarded-Proto`. Without the flag, the server ignores
both headers: every client then shares the proxy's rate limit, and join links
use `http://`. Name only proxies you run; headers from any other peer are
ignored.

Clients connect to `https://sync.example.home:8443`, or the public address and
port you chose. Browsers cannot take a CA file: they need the root certificate
in their trust store, or a public certificate. A web app address must be
allowed with `--allowed-origin` (or `PKM_SYNC_ALLOWED_ORIGINS`), exact
scheme, host, and port.

## 5. Adding devices

Adding a device goes through the existing device, as in `docs/sync-pairing.md`:

1. On a device that already syncs, open Settings → Sync and choose Add
   a device. It shows a join link and a 6-digit code, valid for five minutes.
2. On the new device, open the link (or type the server address, if the
   server has only that one open invitation) and enter the code.
3. The existing device shows the new device's name and a fingerprint. Check
   that they match what the new device shows, then approve.
4. The new device receives its own token and starts syncing.

The server only relays the exchange. It never sees the 6-digit code or the
vault key. A wrong code uses up the invitation.

The native CLI takes the same CA: `pkm-sync-client join` accepts `--ca-file`
(and falls back to `SSL_CERT_FILE`), so it can pair against Caddy's private CA
as in section 4. (The December 9 server host run is the exception: on that revision
`join` had no CA option yet and the run used a temporary local patch. The
option is in this revision; see "What was checked".)

For automation and recovery, the server can still create a device directly.
This writes the token to a new private file (mode 0600):

```sh
pkm-sync-server /var/lib/pkm-sync add-device <vault id> phone --token-file phone.token
```

With `--token-file` it prints `device <device id>` and nothing else. The
token goes to the new private file (mode 0600, with a trailing newline), and
the file is created first, so a bad path adds no device. The vault id is the
one returned at setup. Without `--token-file` it prints `device <device id>`
and `token <token>` to stdout, so avoid it except in a terminal you control.

## 6. Removing a device

Removing a device (Settings → Sync, Devices → Remove) revokes
its server access at once. Every later request with its token gets `HTTP 404`,
the same as an unknown token, and the device leaves the device list. The
other devices keep syncing.

Revoking is not erasing. The removed device keeps what it already downloaded,
including the notes and the vault key it holds. The remaining devices rotate
to a fresh content key (`rotation_due`): the server reports it, and the next
sync round on a remaining device starts the rotation (one in flight,
a five-minute quiet interval, then the new epoch; the removed device gets
no wrap for it and cannot read future changes). Until that rotation
completes, treat a stolen device as compromised and change what matters.

From the server, a device can be revoked with the admin command. An unknown
device id prints `pkm-sync-server: no such device` on stderr and exits 1;
check the device list afterwards:

```sh
pkm-sync-server /var/lib/pkm-sync revoke-device <device id>
```

The API route is `DELETE /v1/vaults/<vault id>/devices/<device id>`, with
the token of a device that is still active.

## 7. Backups and restore

Take the first backup after setup, not before. Until the first device is set
up, the data directory holds the plaintext `setup-code` file, and the server
deletes it at setup. A backup taken earlier holds a code that can still create
the first device, so keep it private or delete it.

Back up the whole data directory, but only while the server is stopped. The
database and the blobs must come from the same moment. A clean stop (Ctrl-C,
or `kill -TERM` on the server's process) leaves no `-wal` or `-shm` files
beside `sync.sqlite3`, so the backup holds `sync.sqlite3` and `blobs/`.

```sh
kill -TERM <server process id>
umask 077
(cd /var/lib/pkm-sync && tar -czf /mnt/backup/pkm-sync.tar.gz .)
pkm-sync-server /var/lib/pkm-sync serve 127.0.0.1:8080 --allowed-host sync.example.home
```

The last line starts the server again; run it in the background or under your
service manager. With Compose (used in the server host run), stop the service with
`docker compose stop sync`, run
`docker compose run --rm --no-deps -T --entrypoint tar sync -czf - -C /data . > sync-data.tar.gz`,
then `docker compose start sync`.

Keep the archive private and on a separate disk. It holds device names, hashes
of tokens, and the sealed data. Without the vault key it is unreadable, but
treat it as private anyway.

### Restore test

Test a backup before you need it. Restore it into a new private directory and
start a second server on that copy:

```sh
mkdir -m 700 /var/lib/pkm-restore-test
tar -xzf /mnt/backup/pkm-sync.tar.gz -C /var/lib/pkm-restore-test
pkm-sync-server /var/lib/pkm-restore-test serve 127.0.0.1:8081 --allowed-host localhost
```

In a second terminal, list the devices with a token from the backup's vault
(the restored server must answer `HTTP 200` with the same devices), and check
that the setup code is used up (`HTTP 404`):

```sh
curl -sS -w '\nHTTP %{http_code}\n' -H 'Host: localhost' \
  -H 'Authorization: Bearer <token>' \
  http://127.0.0.1:8081/v1/vaults/<vault id>/devices
```

Stop the test server and delete the test directory. Do not start a restored
copy alongside the live server: two servers on one vault confuse devices.

To restore for real, stop the server, move the damaged data directory aside,
extract the archive into a new private directory, and start the server on it
with the same command as in section 3:

```sh
kill -TERM <server process id>
mv /var/lib/pkm-sync /var/lib/pkm-sync.damaged
mkdir -m 700 /var/lib/pkm-sync
tar -xzf /mnt/backup/pkm-sync.tar.gz -C /var/lib/pkm-sync
pkm-sync-server /var/lib/pkm-sync serve 127.0.0.1:8080 --allowed-host sync.example.home
```

Keep `pkm-sync.damaged` until the restored server has run well. Restoring an
older backup is safe. Each device notices that the server lost
changes it had already seen, sends them back, and keeps any diverged edits as
conflict copies (see `docs/sync.md`, "Server restored from a backup"). Your
devices also hold the vault, so even a lost server loses only the change
history if you have no backup; set up a new server and connect the devices
again.

## 8. Upgrading, logs, and troubleshooting

### Upgrading

Back up first (section 7). Then stop the server, build the new version as in
section 2, and start it on the same data directory. The server creates
missing tables when it starts, and this version has no migration step, so an
upgrade has no data step to run. Keep the backup until the new version has
run for a while.

With Compose: `git pull` in the clone, then `docker compose up -d --build`.
Stay on the `main` branch. The server stops promptly, and clients retry until
it is back.

### Logs

The server writes to stderr: one start line, then errors. It never logs setup
codes, tokens, or keys. In the test runs for this guide, the log held only the
start line after every request. With Compose, read the log with
`docker compose logs sync`. Commands that print secrets, `setup-code` and
`add-device` without `--token-file`, print them to stdout, not to the log.

### Troubleshooting

Error responses are JSON with an `error` code. The codes and HTTP statuses:

- **`not_found` (HTTP 404)** on setup: the setup code is wrong or already
  used. Setup is for the first device only; once a vault exists, `setup-code`
  reports that the server is already set up. On device routes, the token is wrong, revoked, or the
  vault id is wrong. The server gives the same answer in each case by design.
- **`unknown_host` (HTTP 421).** The `Host` header is not in
  `--allowed-host` (or `PKM_SYNC_ALLOWED_HOSTS`). Check the name clients use.
- **`unknown_origin` (HTTP 403)**, or a CORS error in a browser: the web app's
  origin is not in the allowed origins. It must match exactly, including
  `https://` and any port.
- **`too_many` (HTTP 429).** Too many setup or pairing requests in a minute.
  The limits count per client address. Behind Caddy, start the server with
  `--trusted-proxy` (section 4). Wait a minute.
- **`pairing_active` (HTTP 409).** A pairing invitation is already open for
  this vault. Wait for it to expire (five minutes) or cancel it on the device
  that opened it.
- **`epoch_rate_limited` (HTTP 429, with `Retry-After`).** A key rotation
  is already in flight or the five-minute quiet interval between publishes
  has not elapsed. Clients retry on their own backoff; wait for the header's
  delay.
- **`session_expired` (HTTP 401).** The token belongs to a web session past
  its lease. Start a new session from Settings → Sync.
- **`forbidden_for_session` (HTTP 403).** A web session tried an
  administrative route (pairing, device list, device removal, rotation). Use
  a durable device for that.
- **`storage_full` (HTTP 507)** or **`storage` (HTTP 500)**: the disk is full,
  or the database or blobs could not be written. Free space, check the
  directory's permissions, and check the log. (Not run in this revision;
  these codes come from the server source.)
- **`must not be accessible to other users (chmod 700)`.** The data directory
  has group or other permissions. Run `chmod 700` on it.
- **`cannot listen on ...`.** The address is in use or not on this machine.
  Pick another port, for example in `.env` with Compose.
- **`invalid peer certificate: UnknownIssuer`** on a device. The device does
  not trust the server's certificate: give it Caddy's root certificate as its
  CA file, or use a public certificate.
- **Compose: `mkdir /home/NAME: operation not permitted`.** The account has no
  home folder, common for server host service accounts. Run the commands with `HOME`
  set to a writable folder, for example
  `HOME=<local path> docker compose ...`.
- **Compose: `the input device is not a TTY`.** Add `-T` after `exec` or `run`.

## What was checked

On December 7, 2026, with synthetic data in a private temporary directory:

- a release build (`cargo build --release -p pkm-sync-server`) and a debug
  build (`cargo build -p pkm-sync-server`);
- the refusal to start on a directory readable by others (mode 755);
- `setup-code` on a new directory, before and during `serve`, and its
  `not found` result once a vault exists;
- `POST /v1/setup` with the code: HTTP 200 once, HTTP 404 with the same code
  the second time;
- the device list with a token (HTTP 200), and with no token, an empty bearer,
  or a wrong token (HTTP 404); an unknown `Host` (HTTP 421);
- `add-device --token-file`, then revocation through the API (HTTP 204) and
  through `revoke-device`: the revoked token got HTTP 404 and the device left
  the list;
- a backup with `tar` after a clean stop, a restore into a new mode-700
  directory, a start on the copy, the device list (HTTP 200), and the used
  setup code again (HTTP 404);
- the server logs of every run: only the start line, with no setup code or
  token.

December 9, 2026, server host self-host run: the image was built on the build desktop with
rootless Podman because Docker was not installed there; the base images were
transferred from the server host. The image was loaded into Docker on the server host and run
with Compose and Caddy on ports 18443/18080 (80/443 were occupied). Browser
claim and kit download, native pairing/join, exact BOM and binary bytes both
ways, native rotation, browser read/write after rotation, device removal, and
`GET /v1/about` all passed. The native `join` used a temporary local CA patch
because on that revision the CLI had no `--ca-file` yet; the browser used
Playwright's certificate ignoring for the synthetic internal CA. Teardown
removed the containers, volumes, image, and synthetic directories on both
machines. The CLI gap closed on December 9, 2026: `join` (and sync,
`rotate`, `add-session`, `remove-device`) now take `--ca-file`, with
`SSL_CERT_FILE` as the fallback, and a real-TLS test proves the no-CA
failure and the CA success (`crates/pkm-sync-native/tests/client_ca.rs`).

Not checked in this run: a desktop-app pairing against the internal CA, a
public Let's Encrypt certificate, and a native CLI join without the CA patch
on that December 9 revision (covered since by the TLS test above).

## Appendix: a relay for sync between devices

This is not the sync server. Sync between devices ("directly between your
devices") needs no server while they are on the same network. A relay lets
them also sync from anywhere. It is a small program (`pkm-relay`, on the
`iroh-relay` library) that forwards encrypted data between devices that are
on at the same time. It stores no notes. Whoever runs it can see the devices'
keys and IP addresses, which of them sync, when, and how much; never notes,
or file and device names.

Without a server of your own, Settings → Sync → Outside your home network →
Frostflake relay uses the project's relay at `relay.frostflake.dev`. It is off
until you turn it on. One exception: while you have chosen nothing there,
adding a device also tries it, and if the two devices could meet only there,
both keep it on. With Off or an own relay it is never used. The app says so on both screens, and you can turn it off. It is the same program with
`serve-open`: no token, at most 200 connections, 32 from one address, and
1 MB a second for each. It keeps who is connected in memory only. When slow
receivers fill 96 MB, it disconnects every device and takes them back once the
memory is free; nothing is lost, sync only waits. An open relay must be
reachable only through its Cloudflare Tunnel, which names each device's
address; give it 256 MB and `restart: unless-stopped`.

The app has the same steps with your domain filled in: Settings → Sync →
Outside your home network → Own relay.

You need a server that is always on with Docker, a domain name that points
to it, and TCP ports 80 and 443 open to it from the internet (on a home
network, forwarded on the router). Caddy gets the certificate from Let's
Encrypt by itself.

1. Put [`deploy/relay/compose.yaml`](../deploy/relay/compose.yaml) (Docker
   Compose 2.23.1 or later) in a new folder on the server and replace `relay.example.com` (two places) with
   your domain.
2. `docker compose up -d`. The first start builds the program from this
   repository, which takes minutes, longer on a small server host.
3. `docker compose exec relay pkm-relay /data link` prints the link.
4. Paste the link on **each** of your devices. The app tests it before it
   turns the relay on.

The link holds the relay's token. Whoever has it can use your relay (its
bandwidth) but cannot read notes or join your devices. To change it, for
example after a device is stolen:

```sh
docker compose exec relay pkm-relay /data new-token
docker compose restart relay
docker compose exec relay pkm-relay /data link
```

Then paste the new link on your devices; the old one no longer works. Also
remove the stolen device in Settings → Sync → Devices.

**Beside the sync server.** Its Caddy already uses ports 80 and 443. Use
[`beside-sync-server.yaml`](../deploy/relay/beside-sync-server.yaml) as the
`compose.yaml` instead, add the site shown at its top to the sync server's
`Caddyfile`, and run `docker compose restart caddy` there. The sync server
must have a public certificate (`SYNC_TLS` set to an email address): the app
does not accept a relay with a certificate from a private CA.

**Updating.** `docker compose build --pull relay && docker compose up -d`.
A browser needs a relay built from December 26, 2026 or later: it sends the
token in a way older ones do not read. The token is then in the request header
`Sec-WebSocket-Protocol`. Caddy also writes the headers of a request that
failed to its log, so the files here leave that one out; do the same with
another proxy. Take the new `compose.yaml`, or beside the sync server the first
block of its [`Caddyfile`](../deploy/sync-server/Caddyfile).

**Limits.** The relay does not open iroh's UDP port 7842, with which devices
learn their public address. Devices behind two home routers therefore
usually stay on the relay instead of connecting directly, and their traffic
passes through your server twice.

For the command line, keep the link in a private file:

```sh
pkm-mesh-net run --state STATE --vault VAULT --bind 0.0.0.0:0 \
  --relay-link FILE --allow-write
```

`--relay-ca ca.pem` accepts a private CA there. `--relay URL` still works
with a relay that asks for no token, and `--peer KEY@HOST:PORT` without any.

`scripts/docker_relay.py` checks both Compose files with Caddy's own
certificate. Not verified yet: a public domain with Let's Encrypt, and
devices on two real networks.

## Hosting the web app

The built app is static: `npm --prefix apps/web run build` writes
`apps/web/dist`. A minimal Caddy site is in `deploy/web/Caddyfile`; set
`WEB_HOST` to its DNS name and `WEB_ROOT` to the folder (default
`/srv/rust-pkm-web`), then validate it with
`caddy validate --config deploy/web/Caddyfile` and start Caddy. The same file
carries a second site, `{$SESSION_HOST}` (web server mode, `docs/web-server-mode.md`):
the same `dist` on its own origin, `Cache-Control: no-store`, a redirect
from `/` to `/?mode=server`, and `Clear-Site-Data` on `/signed-out.html`.
Set `SESSION_HOST` to that origin's name (or remove the block if you do not
serve web server mode); both sites default `root` to `{$WEB_ROOT:/srv/rust-pkm-web}`.

**Never send `Clear-Site-Data` from the local-first site** (`WEB_HOST`), on
any path, and do not copy the session site's headers to it. On that origin the
header deletes every notebook in the browser: the vault list in
`localStorage`, every OPFS store and IndexedDB. On December 20, 2026
app.frostflake.dev served `/signed-out.html` with it, and the offline service
worker's background precache of that page wiped the user's notebooks about
20 seconds after load. The build now leaves the page out of the offline shell
and the worker refuses to fetch it, but any other request to it (a link, a
typed URL) still clears the origin. Check a deployment with
`curl -sI https://<WEB_HOST>/signed-out.html | grep -i clear-site-data`,
which must print nothing.

The site sends `Content-Security-Policy: frame-ancestors 'none'` as a header.
The policy also exists as a meta tag in the built page, but browsers ignore
`frame-ancestors` there, so the header is required. `vite dev` and
`vite preview` send the same header; the automated header check is
`scripts/web_headers.mjs` from `scripts/web_checks.sh`. If the app must be
embedded in a trusted shell later, replace `'none'` with that one origin.
