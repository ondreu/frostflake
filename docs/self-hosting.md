# Self-hosting the sync server

The sync server stores your vault encrypted: it never sees note text, file
names, or paths, only sealed blobs and the order of changes. You can run it
on a NAS, a home server, or a small virtual server, with as much disk as
your vault and its history.

This guide uses Docker Compose with Caddy, which adds HTTPS in front of the
server. `scripts/docker_sync_server.py` tests this setup, including the
backup and restore commands below.

## 1. Build and start

On the machine that will run the server, with Docker and Compose installed:

```sh
git clone https://github.com/ondreu/rust-pkm.git
cd rust-pkm/deploy/sync-server
cat > .env <<'EOF'
SYNC_HOST=sync.example.com
SYNC_TLS=you@example.com
EOF
docker compose up -d --build
```

Run every `docker compose` command in `deploy/sync-server`, where `.env` is.

`SYNC_HOST` is the name or address your devices use to reach the server.
`SYNC_TLS` picks the certificate:

- **A public certificate.** Set `SYNC_TLS` to your email address. Caddy gets
  a certificate from Let's Encrypt. `SYNC_HOST` must be a public DNS name
  that points to this machine, with ports 80 and 443 reachable from the
  internet.
- **Your own network only.** Set `SYNC_TLS=internal` and `SYNC_HOST` to the
  machine's LAN name or IP address (such as `192.168.1.20`). Caddy issues
  the certificate from its own private certificate authority, and your
  devices need its root certificate (step 3).

Caddy publishes ports 443 (HTTPS) and 80 (a redirect to HTTPS). If other
services already use them, as is common on a NAS, add for example

```sh
SYNC_HTTPS_PORT=18443
SYNC_HTTP_PORT=18080
```

to `.env`; devices then use `https://SYNC_HOST:18443`. A public certificate
needs the real ports 80 and 443.

The Compose project is called `pkm-sync`, so its volumes are
`pkm-sync_sync-data` and so on. To run a second copy on the same machine,
pass `-p ANOTHER_NAME` to every `docker compose` command and use that name
in the volume names below.

## 2. Create a vault and devices

Admin commands run inside the server container (`-T` makes them work over
SSH and in scripts too):

```sh
docker compose exec -T sync pkm-sync-server /data create-vault
umask 077
docker compose exec -T sync pkm-sync-server /data add-device VAULT_ID laptop > laptop.device
docker compose exec -T sync pkm-sync-server /data add-device VAULT_ID phone > phone.device
```

`create-vault` prints the vault id. `add-device` prints the device id and its
token once; `umask 077` keeps the files that hold them private, and the
token never appears in `docker compose logs`. Copy each token to its device
(its `token_file`, mode 0600) and delete the `.device` files. To lock out a
lost device:

```sh
docker compose exec -T sync pkm-sync-server /data revoke-device DEVICE_ID
```

The vault key never reaches the server. The first device creates it
(`pkm-sync-client new-key vault.key`) and every device of the vault needs
the same key. Keep a copy somewhere safe: without the key, the synced data
cannot be read by anyone, including you.

## 3. Connect devices

With `SYNC_TLS=internal`, copy Caddy's root certificate to each device:

```sh
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./sync-ca.pem
```

Point a device at the server, for example `pkm-mcp VAULT --allow-write --sync FILE` with a
settings file (mode 0600) such as

```json
{"server": "https://sync.example.com", "vault_id": "VAULT_ID",
 "device": "nas", "token_file": "nas.token", "key_file": "vault.key",
 "state": "nas.sync", "ca_file": "sync-ca.pem"}
```

Add the port to `server` if you changed it (`https://192.168.1.20:18443`).
Leave out `ca_file` with a public certificate. `max_file_mb` (default 100,
0 for no limit) keeps larger files on the device; see `docs/sync.md`,
"Size limit". `pkm-sync-client` takes the same values as flags
(`--ca-file`, `--max-file-mb`). The desktop app takes the same file as
`--sync`; Android and pairing by QR code come later.

The web app syncs from the browser, which only talks to servers its own
address is allowed for. Add the address you open the web app at to `.env`
(several separated by commas) and run `docker compose up -d` again:

```sh
SYNC_WEB_ORIGINS=https://notes.example.com
```

A browser cannot be given `ca_file`: with `SYNC_TLS=internal`, either
install Caddy's root certificate in the browser's or system's trust store,
or use a public certificate.

## 4. Backups

Everything is in the `pkm-sync_sync-data` volume: `sync.sqlite3` (with its
`-wal` file) and `blobs/`. Back it up while the server is stopped, so the
database and the blobs match. These commands run as the server's own user
and write a private archive:

```sh
umask 077
docker compose stop sync
docker compose run --rm --no-deps -T --entrypoint tar sync -czf - -C /data . > sync-data.tar.gz
docker compose start sync
```

Copy `sync-data.tar.gz` somewhere safe, such as another disk.

## 5. Restore

To restore a backup, stop the server, replace the volume's contents with the
archive, and start it again:

```sh
docker compose stop sync
docker compose run --rm --no-deps -T --entrypoint sh sync \
  -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data' < sync-data.tar.gz
docker compose start sync
```

Restoring an older backup is safe. Each device notices that the server lost
changes it had seen, sends them back, and keeps any diverged edits as
conflict copies (see `docs/sync.md`, "Server restored from a backup"). Your
devices also hold the whole vault, so even a lost server and backup lose
only the change history, not your notes: set up a new server and connect the
devices again.

## 6. Updates

Stay on the `main` branch of the clone:

```sh
git pull
docker compose up -d --build
```

The server stops promptly (`docker stop` ends open connections at once), and
clients retry until it is back.

## Without Compose

The image alone serves plain HTTP on port 8080:

```sh
docker build -f Dockerfile.sync-server -t rust-pkm-sync-server .
docker run -d --name pkm-sync -p 127.0.0.1:8080:8080 \
  -e PKM_SYNC_ALLOWED_HOSTS=sync.example.com -v pkm-sync-data:/data rust-pkm-sync-server
```

Put your own reverse proxy with TLS in front of it. It must pass the `Host`
header through, and `PKM_SYNC_ALLOWED_HOSTS` (comma-separated) must list the
name clients use; other names are refused. `PKM_SYNC_ALLOWED_ORIGINS`
lists web app addresses allowed to sync from a browser. Do not buffer responses (the
server sends `X-Accel-Buffering: no`) and allow requests of at least 30
seconds, for long polls. A bind mount instead of a volume must be owned by
user 10001 with mode 700.

## Troubleshooting

- **`unknown_host` (HTTP 421).** The `Host` header is not in
  `PKM_SYNC_ALLOWED_HOSTS`; check `SYNC_HOST` in `.env`.
- **`invalid peer certificate: UnknownIssuer`.** The device does not trust
  the certificate: give it Caddy's root certificate as `ca_file`, or use a
  public certificate.
- **`must not be accessible to other users`.** The data folder has group or
  other permissions; with a bind mount, `chmod 700` it.
- **`mkdir /home/NAME: operation not permitted` from `docker compose`.** The
  account has no home folder, common for NAS service accounts; run the
  commands with `HOME` set to a writable folder, such as
  `HOME=/volume1/docker/pkm-sync docker compose ...`.
- **`the input device is not a TTY`.** Add `-T` after `exec` or `run`, as
  in the commands above.
- **`unknown_origin` (HTTP 403), or a CORS error in the browser.** The web
  app's address is not in `SYNC_WEB_ORIGINS`; it must match exactly,
  including `https://` and any port.
- **Port already in use.** Set `SYNC_HTTPS_PORT` and `SYNC_HTTP_PORT` in
  `.env` (step 1).

## Your own relay for serverless sync

Serverless sync (`pkm-mesh`, `pkm-mesh-net`) needs no server: devices on one
network find each other, and devices that can reach each other's address
connect directly. Between two home or mobile networks, devices usually need
a relay to find each other and punch through their routers. The apps never
use a public relay; you can run your own (for example on a NAS). It stores
nothing: it forwards end-to-end encrypted traffic between your devices and
sees only their keys, IP addresses, timing, and sizes.

The relay is n0's open-source `iroh-relay` (the version that matches the
`iroh` crate the mesh uses, 1.6). Install it with
`cargo install iroh-relay --version 1.6.0 --features server`, then write
`relay.toml`:

```toml
enable_relay = true
http_bind_addr = "[::]:3340"
# Helps devices learn their public address for hole punching.
enable_quic_addr_discovery = true
enable_metrics = false

[tls]
cert_mode = "Manual"
manual_cert_path = "/etc/iroh-relay/relay.crt"
manual_key_path = "/etc/iroh-relay/relay.key"
https_bind_addr = "[::]:3443"

# Only your devices: the keys `pkm-mesh-net` prints as `device ...`.
[access]
allowlist = [
  "<desktop device key>",
  "<laptop device key>",
]
```

Start it with `iroh-relay --config-path relay.toml`. Open TCP 3443 and the
QUIC port (UDP, 7842 by default) on the router to the relay's machine. A
certificate from a private CA (such as Caddy's internal CA) works: give the
devices the CA's certificate with `--relay-ca`. Each device then runs:

```sh
pkm-mesh-net run --state STATE --vault VAULT --bind 0.0.0.0:0 \
  --relay https://relay.example.home:3443 --relay-ca ca.pem --allow-write
```

and dials every other device of the vault by its key through the relay.
Without `--relay`, give addresses instead with
`--peer KEY@HOST:PORT`. Verified on December 6 with the relay on a NAS and
two devices on the same network (the configuration above worked as written,
with a self-made CA; a key not on the allowlist and a device without the CA
could not use the relay). Not yet verified across two networks.
