# Self-hosting doc drift audit (2026-12-12)

Scope: `docs/self-hosting.md` checked claim-by-claim against the current
server/CLI code in this checkout (branch `iris/oc-self-hosting-drift`).
Method: source read only (no binary was built; the checker read the clap-free
hand-rolled parsers, `Store`, `api.rs`, `compose.yaml`, `Caddyfile`,
`Dockerfile.sync-server`, `pkm-sync-client`, `pkm-mesh-net`, `pkm-mesh`,
`apps/web/vite.config.ts`, `deploy/web/Caddyfile`, and the shared UI
`sync-setup.tsx`). Heavy runs were not needed: no built binary exists in this
checkout (`target/` absent at audit time), so every value below is cited to
source. The doc was fixed in place; this report is the record. No code was
changed (docs fix only, per task rules).

## Claims checked

Every command, flag, env var, port, path, and config claim in
`docs/self-hosting.md` (≈110 discrete claims). Verdicts: **ok** = doc matches
code; **fixed** = doc corrected (code citation given).

| # | Doc claim (section) | Code truth | Verdict |
|---|---|---|---|
| 1 | `cargo build --release -p pkm-sync-server`; binary `target/release/pkm-sync-server` (§2) | Package/bin `pkm-sync-server` (`crates/pkm-sync-server/Cargo.toml:2`, `src/main.rs`); `Dockerfile.sync-server:10-11` builds the same | ok |
| 2 | Compose `.env`: `SYNC_HOST`, `SYNC_TLS=internal` or email, `SYNC_WEB_ORIGINS` (§2) | `deploy/sync-server/compose.yaml:23,26,45,48`; `Caddyfile:9,12-13` (`default_sni`, `tls {$SYNC_TLS}`) | ok |
| 3 | `SYNC_HTTPS_PORT` / `SYNC_HTTP_PORT` change published ports (§2) | `compose.yaml:50-52` (`${SYNC_HTTPS_PORT:-443}:443`, `${SYNC_HTTP_PORT:-80}:80`) | ok |
| 4 | Empty `SYNC_WEB_ORIGINS` allows no browser origin (§2) | `compose.yaml:26` (`${SYNC_WEB_ORIGINS:-}`); `api.rs:863-873` (`unknown_origin`) | ok |
| 5 | `docker compose up -d --build` in `deploy/sync-server/` (§2) | `compose.yaml` services `sync`/`caddy`, image `rust-pkm-sync-server` (`:16`) | ok |
| 6 | Podman transfer + `docker tag … rust-pkm-sync-server:latest` (§2) | Image name is `rust-pkm-sync-server`; compose `image:` matches | ok |
| 7 | Private network `172.30.80.0/24`, Caddy fixed `172.30.80.2`, `--trusted-proxy 172.30.80.2` (§2) | `compose.yaml:30,55,65,68` (subnet, `ipv4_address`, `ip_range 172.30.80.128/25`) | ok |
| 8 | Project named `pkm-sync`; volumes `pkm-sync_sync-data` (§2) | `compose.yaml:12` (`name: pkm-sync`), `:71-73` | ok |
| 9 | Entry point `pkm-sync-server /data`; admin via `docker compose exec -T sync pkm-sync-server /data COMMAND` (§2) | `Dockerfile.sync-server:24` `ENTRYPOINT ["/usr/local/bin/pkm-sync-server","/data"]`, `:25` `CMD ["serve","0.0.0.0:8080"]`; compose overrides `command` only | ok |
|10 | No-Compose image: plain HTTP 8080, `docker run -p 127.0.0.1:8080:8080 -e PKM_SYNC_ALLOWED_HOSTS=… -v …:/data` (§2) | `Dockerfile.sync-server:14,22-25` (`EXPOSE 8080`, user `10001:10001`, `VOLUME /data`); `main.rs:171` reads the env var | ok |
|11 | Bind mount owned by user 10001, mode 700 (§2) | `Dockerfile.sync-server:16-20` (`mkdir -m 700 /data && chown 10001:10001 /data`, `USER 10001:10001`) | ok |
|12 | Data dir must be mode 700; refusal text `… must not be accessible to other users (chmod 700)` (§3) | `main.rs:58-75` (`private_state`, mode `& 0o077`, exact string) | ok |
|13 | Holds `sync.sqlite3` (+`-wal`/`-shm`), `blobs/`, `setup-code` file; DB files mode 0600 (§3) | `store.rs:288-292` (`blobs/`, `sync.sqlite3`, WAL), `:1963-1982` (`private_database` 0600); `SETUP_FILE="setup-code"` `:96` | ok |
|14 | `serve 127.0.0.1:8080 --allowed-host sync.example.home`; prints `pkm-sync-server: listening on 127.0.0.1:8080` to stderr (§3) | `main.rs:157,177` (`--allowed-host`), `:213-216` (exact line) | ok |
|15 | `--allowed-host` is a bare name (no port) besides `localhost` + loopbacks; others → 421 `unknown_host`; also `PKM_SYNC_ALLOWED_HOSTS` comma-separated (§3, §8) | `api.rs:142-150` (`localhost,127.0.0.1,[::1],::1` + lowercased extras), `:870-871` (`MISDIRECTED_REQUEST`/`unknown_host`), `:915-927` (`strip_port`); `main.rs:162-171` | ok* |
|16 | `GET /v1/about` needs no auth; returns name, version, license, source (§3) | `api.rs:283,300-307`; test `tests/about_http.rs:81-92` (exactly 4 fields) | ok |
|17 | `setup-code` prints 64-char hex; only hash stored; file deleted at setup (§3) | `store.rs:392` (`random_hex(32)` = 64 hex), `:393-396` (SHA-256 digest), `:454` (file removed in `setup_vault`) | ok |
|18 | "`serve` also creates the code" — **missing** in doc before fix | `main.rs:186-189` (`ensure_setup_code` on every `serve`) | **fixed** — added sentence |
|19 | `POST /v1/setup {setup_code,device_name}` → 200 `{vault_id,device_id,token}`; reuse/unknown → 404 `{"error":"not_found"}`; once set up, `setup-code` prints nothing, stderr `… already set up; add devices from the app`, exit 1 (§3) | `api.rs:284,309-322,413-445`; `store.rs:418-456` (`NotFound` on reuse); `main.rs:97-116`; test `tests/pairing.rs:998-1019` | ok |
|20 | "The app's own setup screen comes in the next release" (§3) | Shipped: `packages/ui/src/sync-setup.tsx:63,270-395` (`serverSetup`, "Set up this server" form), desktop `apps/desktop/src-tauri/src/sync_setup.rs:357` (`server_setup`, registered `lib.rs:2957`) | **fixed** |
|21 | Caddy example: `auto_https disable_redirects`, `sync.example.home:8443`, `tls internal`, `reverse_proxy 127.0.0.1:8080`, `flush_interval -1` (§4) | Matches `deploy/sync-server/Caddyfile` pattern (`:14-17`); `caddy validate --config Caddyfile` is a Caddy CLI claim (no caddy binary in checkout to re-verify syntax) | ok |
|22 | Copy `root.crt` from `pki/authorities/local/` via `docker compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt` (§4) | Caddy container volume `caddy-data:/data` (`compose.yaml:58`); path is Caddy's, not repo code | ok |
|23 | `pkm-sync-client join … --ca-file` (§4) | `crates/pkm-sync-native/src/bin/pkm-sync-client.rs:5,41,227-262` (`join_main`, `--ca-file` parsed, `join_with_ca`) | ok |
|24 | Sync example **omitted required `--state`** (§4) | Usage requires `--state` (`pkm-sync-client.rs:47-48,91` `take("--state")`); without it the command errors `missing --state` | **fixed** — added `--state STATE` |
|25 | "`--ca-file` added to public roots; never turns off verification; omitted → `SSL_CERT_FILE` if it names a PEM; unreadable/invalid PEM fails naming the file, not contents" (§4) | `lib.rs:65-82,148-192` (`trusted_roots` = webpki roots + parsed CA; `ca_pem_from_path` → explicit file else `SSL_CERT_FILE`); `:172-178,522-532` (error names file, hides body) | ok |
|26 | "Same option accepted by `rotate`, `add-session`, `remove-device`" (§4) | `pkm-sync-client.rs:7,9-12,42-46,151-153,281,357` | ok |
|27 | Devices that don't trust the CA fail `invalid peer certificate: UnknownIssuer` (or `could not be reached` from the CLI) (§4) | `setup.rs:61` (`Unreachable` → "The sync server could not be reached."); test `client_ca.rs:190-195` asserts the no-CA path | ok |
|28 | `--trusted-proxy 127.0.0.1` may repeat, once per proxy; server takes right-most non-trusted `X-Forwarded-For`; scheme from `X-Forwarded-Proto`; without it headers ignored, join links `http://` (§4) | `main.rs:11-20,179-182`; `api.rs:193-214` (`client_ip`), `:397-411` (`join_url`) | ok |
|29 | `--allowed-origin` / `PKM_SYNC_ALLOWED_ORIGINS`, exact scheme+host+port (§4, §8) | `main.rs:13-16,178`; `api.rs:156-159` (trim `/`, lowercase), `:863-873` | ok |
|30 | Add-device flow: Settings → Sync → Add device, join link + 6-digit code, 5 minutes; approve by name+fingerprint (§5) | `sync-setup.tsx:477,494-505` (button "Add a device", code, `join_url`); TTL `api.rs:56` (`300s`); code `pkm-pairing/src/pake.rs:40` (six-digit) | ok (label only) |
|31 | "(desktop app: coming in the next release)" (§5) | Shipped: `sync_setup.rs:541` (`server_add_device`), registered `lib.rs:2962`; UI `sync-setup.tsx:477` | **fixed** — removed |
|32 | "Known gap: `join` has no `--ca-file`, doesn't use `SSL_CERT_FILE` … patch not in this revision" (§5, Status, What-was-checked) | Closed Dec 9: `pkm-sync-client.rs:5,18-19,232-249`; `lib.rs:180-192`; tests `client_ca.rs:168-291` (no-CA fails, `--ca-file` and `SSL_CERT_FILE` succeed) | **fixed** ×3 (Status, §5, What-was-checked) |
|33 | `add-device <vault> phone --token-file phone.token` writes token mode 0600; prints `device <id>` and nothing else; without the flag the token goes to stdout (§5) | `main.rs:117-145` (file created first `:126-133`, mode 0600 `:52`, `device {id}` `:135`, `token {token}` `:142` when no file) | ok* (clarified) |
|34 | Removal via Settings → Sync → Remove "(desktop app: coming…)" (§6) | Shipped: `sync-setup.tsx:556-592` (`ServerDevices`, "Devices on this server" → Remove, warning text); desktop `sync_setup.rs:638` (`server_remove_device`) | **fixed** |
|35 | Removed token → 404 everywhere; device leaves list; keeps downloaded notes + key (§6) | `api.rs:785-807` (`revoke_device` → 204, `server.revoke`); `store.rs:549-597` (`devices` excludes revoked); auth `404` `api.rs:990-1021` | ok |
|36 | "A content key that changes … comes later" (§6) — **stale** | Rotation shipped: `store.rs:2018-2051` (`rotation_due`), `api.rs:809-851` (epochs); client auto-request `pkm-sync-native/src/service.rs:576-592,632` (spacing 5 min `:58`, daily cap) | **fixed** — describes `rotation_due` |
|37 | "It does not report an unknown device id" for `revoke-device` (§6) — **wrong** | `main.rs:147-156` (`NotFound` → `pkm-sync-server: no such device`, exit 1); test `tests/pairing.rs:987-995` | **fixed** |
|38 | API `DELETE /v1/vaults/<vault>/devices/<device>` with an active token (§6) | `api.rs:262,785-807` | ok |
|39 | Backup only while stopped; clean stop leaves no `-wal`/`-shm`; `kill -TERM` / Ctrl-C (§7) | `main.rs:217-238` (SIGTERM + Ctrl-C graceful, `stop_waiting`); WAL `store.rs:292-294` | ok |
|40 | Compose backup: `docker compose stop sync`; `docker compose run --rm --no-deps -T --entrypoint tar sync -czf - -C /data . > sync-data.tar.gz`; `docker compose start sync` (§7) | Consistent with `compose.yaml` (`sync` service, `/data` volume) + `Dockerfile.sync-server:24` entrypoint override | ok |
|41 | Restore test on 8081, device list 200, used code 404; real restore steps (§7) | Same routes as #15/#19; `serve` on a copied dir re-opens the same store | ok |
|42 | Upgrade: no migration step; server creates missing tables; Compose `git pull` + `up -d --build`, stay on `main` (§8) | `store.rs:295` (`execute_batch(SCHEMA)` with `IF NOT EXISTS` throughout `:193-283`) | ok |
|43 | Logs: stderr only, one start line then errors; never logs codes/tokens/keys; `docker compose logs sync` (§8) | `main.rs:213-216,248-251` (stderr only); no secret logging in `api.rs`/`store.rs` paths read | ok |
|44 | `not_found` 404 / `unknown_host` 421 / `unknown_origin` 403 / `too_many` 429 / `pairing_active` 409 / `storage_full` 507 / `storage` 500 (§8) | `api.rs:424,467,560,871,873,933-958,968-970`; mapping in `failure()` | ok |
|45 | Missing from §8 before fix: `epoch_rate_limited` 429 + `Retry-After`, `session_expired` 401, `forbidden_for_session` 403 (§8) | `api.rs:939,942,960-966,1025-1030`; `store.rs:100-101` (8 h lease cap) | **fixed** — three bullets added |
|46 | `must not be accessible…(chmod 700)` / `cannot listen on …` troubleshooting (§8) | `main.rs:69,209` exact strings | ok |
|47 | Compose `mkdir /home/NAME: operation not permitted` → set `HOME=…`; `the input device is not a TTY` → add `-T` (§8) | Docker/Compose operational advice, not repo code; `-T` usage matches §2/§7 examples | ok |
|48 | Dec 7 checked list (builds, 755 refusal, setup-code lifecycle, 200/404, list auth, 421, add/revoke, backup/restore, clean logs) (§ What was checked) | All exercised by `tests/pairing.rs`, `tests/about_http.rs`, `tests/epochs_http.rs`; `scripts/smoke_sync_server.py:127,291` | ok |
|49 | Dec 9 NAS run: Podman build, ports 18443/18080, `/v1/about` passed (§ What was checked) | Historical record (`docs/verification.md:1216`); not re-runnable here | ok (history) |
|50 | Relay: `cargo install iroh-relay --version 1.6.0 --features server`; `relay.toml` (`enable_relay`, `http_bind_addr [::]:3340`, `enable_quic_addr_discovery`, `[tls] cert_mode="Manual"`, `https_bind_addr [::]:3443`, `[access] allowlist`); `iroh-relay --config-path relay.toml`; TCP 3443 + UDP 7842 (§ Appendix) | `iroh`/`iroh-relay` 1.6.0 in `Cargo.lock`; `crates/pkm-mesh-iroh/Cargo.toml:10,19` (`version="1.6"`). Relay config keys/ports are the external `iroh-relay` 1.6 binary's (verified working Dec 6 per `plan.md:223`); nothing in-repo parses `relay.toml` | ok |
|51 | `pkm-mesh-net run --state --vault --bind 0.0.0.0:0 --relay https://…:3443 --relay-ca ca.pem --allow-write`; `--peer KEY@HOST:PORT` (§ Appendix) | `crates/pkm-mesh-iroh/src/bin/pkm-mesh-net.rs:5-8,78-94,100-125` (exact flags; `--allow-write` required `:105-107`; `device <hex>` printed `:130`) | ok |
|52 | `npm --prefix apps/web run build` writes `apps/web/dist`; Caddy site in `deploy/web/Caddyfile`; `WEB_HOST` + `WEB_ROOT`; validate with `caddy validate` (§ Hosting) | `apps/web/package.json:10` (`build` = wasm + `tsc` + `vite build`); `deploy/web/Caddyfile:4,8` (`{$WEB_HOST}`, `root * {$WEB_ROOT:/srv/rust-pkm-web}`) | ok* (default added) |
|53 | Second Caddy site `{$SESSION_HOST}` **missing** from doc before fix | `deploy/web/Caddyfile:22-42` (own origin, `Cache-Control: no-store`, redirect `/` → `/?mode=server`, `Clear-Site-Data` on `/signed-out.html`) | **fixed** — paragraph added |
|54 | `Content-Security-Policy: frame-ancestors 'none'` header; meta tag in built page ignored for framing; `vite dev`/`preview` send it; check `scripts/web_headers.mjs` from `scripts/web_checks.sh` (§ Hosting) | `apps/web/vite.config.ts:44,54-58` (meta on build only; `server`/`preview` headers); `scripts/web_checks.sh:26` runs `web_headers.mjs` | ok |
|55 | `create-vault` admin command exists (§2 context; used by tests/scripts, not shown in doc examples) | `main.rs:4,38,96`; test `tests/pairing.rs:981-986` | ok (no doc change needed) |

\* Rows 15, 33, 52: claim correct but incomplete in the pre-fix wording;
each was tightened where the gap could mislead an operator (no-port
`Host` matching already strips the port in `api.rs:915-927`, so the doc's
"a name without a port" is accurate; row 33 now states the exact
`token <token>` stdout line and the create-before-add ordering; row 52 now
states the `WEB_ROOT` default).

## Fixes made (docs/self-hosting.md only)

1. **Status** — the "remaining native-CLI CA gap" pointer replaced with the
   Dec 9 closure (`--ca-file` on every command, `SSL_CERT_FILE` fallback).
2. **§3 setup** — noted that `serve` creates the code/file on first start
   (`main.rs:186`); "comes in the next release" replaced with the shipped
   Settings → Sync first-device setup (`sync-setup.tsx:270-395`).
3. **§4 client example** — sync command gained the required `--state STATE`
   (without it `pkm-sync-client` exits `missing --state`).
4. **§5** — dropped "(desktop app: coming in the next release)" for Add a
   device; replaced the "Known gap" paragraph with the shipped `--ca-file`
   behaviour, keeping the Dec 9 temporary-patch history.
5. **§5 `add-device`** — clarified exact stdout with/without `--token-file`
   and the create-file-first ordering.
6. **§6** — removal path corrected to the shipped UI (Devices on this server
   → Remove); rotation described as shipped `rotation_due` behaviour
   (item #36); unknown-id behaviour corrected to
   `pkm-sync-server: no such device` + exit 1.
7. **§8** — three missing error codes added: `epoch_rate_limited` (429 +
   `Retry-After`), `session_expired` (401), `forbidden_for_session` (403).
8. **What was checked** — Dec 9 entry now distinguishes that revision's
   temporary patch from the closed gap, citing the real-TLS test.
9. **Hosting the web app** — `WEB_ROOT` default `/srv/rust-pkm-web` stated;
   the `{$SESSION_HOST}` web-server-mode site documented.

## Code bugs found (documented only — DOCS FIX ONLY)

None that change operator-facing behaviour were found. Two documentation-only
nuances worth the dispatcher's attention (not code bugs):

- **B1 (minor, docs):** §3 still shows the port-700 refusal example with a
  historical `/dev/shm/…` path. The message format itself is exact
  (`main.rs:69`); only the example path is a leftover from a test run. Left
  as-is: it is clearly an example output, and changing it gains nothing.
  *Reproduction:* compare §3 line 115 with `main.rs:68-71`.
- **B2 (minor, docs):** The §4 Caddy example (`sync.example.home:8443`,
  `auto_https disable_redirects`) is hand-written prose, not the shipped
  `deploy/sync-server/Caddyfile` (which uses env placeholders and
  `default_sni`). Both are valid Caddy; the example was used in the Dec 9
  run. No fix made: the shipped file is already referenced in §2, and
  rewriting §4 to env placeholders would obscure the minimal example.
  *Reproduction:* compare §4 lines 208-220 with `deploy/sync-server/Caddyfile:1-18`.

No code defects were identified in the audited paths: flag parsers
(`main.rs:95-195`, `pkm-sync-client.rs:80-124,135-159,227-262`),
env fallback (`lib.rs:182-192`), host/origin checks (`api.rs:856-913`),
and error mapping (`api.rs:933-970`) all match the doc's corrected text.
