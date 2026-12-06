# Self-hosting the sync server

The sync server stores your vault encrypted: it never sees note text, file
names, or paths, only sealed blobs and the order of changes. You can run it
on a NAS, a home server, or a small virtual server, with as much disk as
your vault and its history.

This guide uses Docker Compose with Caddy, which adds HTTPS in front of the
server. `scripts/docker_sync_server.py` tests this setup, including the backup
commands below.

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

`SYNC_HOST` is the name your devices use to reach the server.
`SYNC_TLS` picks the certificate:

- **A public certificate.** Set `SYNC_TLS` to your email address. Caddy gets
  a certificate from Let's Encrypt. `SYNC_HOST` must be a public DNS name
  that points to this machine, with ports 80 and 443 reachable from the
  internet.
- **Your own network only.** Set `SYNC_TLS=internal` and `SYNC_HOST` to the
  machine's LAN name or IP address. Caddy issues the certificate from its
  own private certificate authority, and your devices need its root
  certificate (step 3).

## 2. Create a vault and devices

Admin commands run inside the server container:

```sh
docker compose exec sync pkm-sync-server /data create-vault
docker compose exec sync pkm-sync-server /data add-device VAULT_ID laptop
docker compose exec sync pkm-sync-server /data add-device VAULT_ID phone
```

`create-vault` prints the vault id. `add-device` prints the device id and its
token once; the token does not appear in `docker compose logs`. Give each
device its own token. To lock out a lost device:

```sh
docker compose exec sync pkm-sync-server /data revoke-device DEVICE_ID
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

Point a device at the server, for example `pkm-mcp --sync FILE` with a
settings file (mode 0600) such as

```json
{"server": "https://sync.example.com", "vault_id": "VAULT_ID",
 "device": "nas", "token_file": "nas.token", "key_file": "vault.key",
 "state": "nas.sync", "ca_file": "sync-ca.pem"}
```

Leave out `ca_file` with a public certificate. `max_file_mb` (default 100,
0 for no limit) keeps larger files on the device; see `docs/sync.md`,
"Size limit". `pkm-sync-client` takes the
same values as flags (`--ca-file` for the certificate). The desktop, web,
and Android apps will offer the same settings, and pairing by QR code later.

## 4. Backups

Everything is in the `sync-data` volume: `sync.sqlite3` (with its `-wal`
file) and `blobs/`. Back it up while the server is stopped, so the database
and the blobs match:

```sh
docker compose stop sync
docker run --rm -v sync-server_sync-data:/data -v "$PWD":/backup debian:bookworm-slim \
  tar -czf /backup/sync-data.tar.gz -C /data .
docker compose start sync
```

The volume name starts with the Compose project name, which is the folder
name (`sync-server`) unless you set `-p`. Restoring an older backup is safe:
each device notices that the server lost changes it had seen, sends them
back, and keeps any diverged edits as conflict copies (see `docs/sync.md`,
"Server restored from a backup").

Your devices also hold the whole vault, so a lost server loses only the
change history, not your notes.

## 5. Updates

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
name clients use; other names are refused. Do not buffer responses (the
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
