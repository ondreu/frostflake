# Verification

What is checked, how to run it, and the latest result of each check. The
dated history, with the bugs each run found, is in `plan.md` under
**Status**. Update the table below whenever a check is run on a new
commit. Use synthetic vaults only.

## Regression checks on every push

`scripts/check.sh` runs every check that needs no root, display, or other
machine. CI (`.github/workflows/check.yml`) runs it on each push to `main`.
Run it before pushing; `scripts/check.sh --quick` runs only the Rust checks. First green CI run: `26216a9`, 2026-12-06.

| Check | Command (inside `check.sh`) | What it guards |
| --- | --- | --- |
| Format, Clippy | `cargo fmt --check`, `cargo clippy -D warnings` | Style and lints |
| Unit and integration tests | `cargo test --workspace` | Core edits and byte preservation, merge, sync engine (including server rewinds, lost pushes, and the size limit), sync store, vault writes, scopes, audit, batches, recovery, search |
| WASM, Windows | `cargo check` for `wasm32-unknown-unknown` and `x86_64-pc-windows-gnu` | Web and Windows builds keep compiling |
| MCP smoke | `scripts/smoke_mcp.py` (plain, batch state, recovery state) | Read-only mode, saves, external edits, batches and replay, moves, scopes and audit, recovery review |
| MCP over HTTP | `scripts/smoke_mcp_http.py` | Tokens, Host and Origin checks, sessions, per-client scopes |
| Crash points | `scripts/crash_mcp.py` | Process aborts at 9 points of a write; old-or-new bytes, `--check`, replay |
| Sync failures | `scripts/sync_fault_mcp.py` | fsync failures at 8 points |
| Sync server | `scripts/smoke_sync_server.py` | Auth, blobs, compare-and-swap, replay, groups, paging, rewound history, long poll, SSE, prompt shutdown with open long polls and SSE, restart, CORS origin allowlist (preflight, allowed and refused origins) |
| Two vaults | `scripts/sync_two_vaults.py` | Two client processes through a real server: notes and attachments (image, non-UTF-8 note, 5 MiB PDF) byte for byte, hidden files untouched, merge, conflict copies for a note and an attachment, a file over the size limit kept on its device and reported, rename, delete, latency |
| MCP with sync | `scripts/sync_mcp.py` | `pkm-mcp --sync` with a server behind HTTPS with a private CA (a client without the CA refuses it) and a second device; tokens written by `add-device --token-file`, never printed; one owner per replica, background pull, edits both ways within seconds (long poll), server outage with warnings and retries, conflict copy in `sync_status` and `list_sync_conflicts`, scopes, no secrets in output, `sync` audit entries |
| Power cut (kills) | `scripts/power_cut.py --cut kill` | The power-cut harness itself, with process kills |
| Self-hosting image | `scripts/docker_sync_server.py` (CI job `docker`, not in `check.sh`) | The image: non-root private `/data`, admin through `docker exec`, no tokens in logs, allowed hosts, sync, prompt `docker stop`, restart; the Compose file with Caddy internal TLS for an IP address (no SNI), ports from `.env`, CA required, long poll through Caddy, the guide's backup and restore commands (private archive; devices send back what a restored server lost) |
| Frontend types | `tsc --noEmit` in `apps/desktop` and `apps/web` | Frontend type checks |

## Checks that need root, a display, or other machines

| Check | Command | Where | Latest result |
| --- | --- | --- | --- |
| Power cut | `sudo python3 scripts/power_cut.py target/debug --cut flakey --rounds 10 --work /var/tmp` | X13 (the user runs it; Iris prepares the checkout and reads the log) | 2026-12-06, `0562848`: 30 of 30 rounds passed (vault, server, client), seed 750427521 |
| Full disk | `scripts/enospc_mcp.py` on a small tmpfs | Session container (root) | 2026-12-06: passed |
| Desktop window | `scripts/desktop_checks.sh` (`desktop_window.mjs`, `desktop_sync.mjs`) with tauri-driver under Xvfb | CI job `desktop`; session container after installing WebKitGTK; earlier Iris on the X13 | 2026-12-06, session container: both passed. `desktop_sync.mjs`: an empty vault filled byte for byte, window edit reached the other device, change notice in 0.78 s and reload, offline state with the server down, conflict copy listed and opened, a file over the size limit listed. Iris at `aaa273d`: sync_failed message shown |
| Web sync | `scripts/web_checks.sh` (`web_spike.mjs`, `web_sync.mjs`) | CI job `web` (Chromium); session container | 2026-12-06, session container, Chromium: both passed. `web_sync.mjs`: first pull with exact bytes (BOM note, 70 KB attachment), the engine in a dedicated worker, an idle round that reads no file (revision cache), browser edit to a native client, native edit to the browser in 0.6 to 0.8 s by long poll, backoff while a write fails (at most 4 rounds in 4 s), one syncing tab per browser with writes from a second tab and handover when the first closes, offline retry keeping the edit, conflict copy on both devices, the built app under its Content Security Policy with no violations and plain HTTP to a remote host blocked, no secrets in status or page. Iris on the X13 at `4b87122`: Firefox 159 passed both (long-poll pull in 0.96 s). WebKit 27.2 in a rootless Ubuntu 24.04 container (the host lacks Playwright's libraries): `web_spike.mjs` passed; `web_sync.mjs` timed out waiting for the sync panel, because WebKit offers OPFS only to persistent storage and the script used an ephemeral context. With a persistent profile and an explicit OPFS check, Iris's rerun at `eebca95` passed every step in WebKit on OPFS (long-poll pull in 0.41 s). CI job `web` passed at `363932f` |
| Typed notes | `cargo test -p pkm-vault-fs --test typed_notes`, the batch unit test for the journal time, `scripts/smoke_mcp.py` typed scenario (in `scripts/check.sh`) | Session container | 2026-12-06: passed. A meeting lands in new dated folders with other bytes unchanged; resend byte-identical; missing required, undeclared, and reserved properties, same-name notes, case-variant folders, and symlinked folders write nothing; a resend keeps the first attempt's time. MCP: `list_note_types` with profile hash and availability, dry run, `create_note`, idempotent resend, duplicate name, undeclared property, the profile from app config without `--profile` (same hash) and the built-in default without a file. Desktop window (`scripts/desktop_checks.sh`, session container): `note_types` lists the Meeting type as available, a create without the required property is refused with `missing_required`, and a typed create lands in `Meetings/2026/` with every other file unchanged. Iris at `6ea6caa` (X13 container, agent-side): all behaved except two bugs since fixed (a refused create without `isError`; a duplicated title heading) |
| Mesh sync model | `cargo test -p pkm-mesh` (in `scripts/check.sh`); `PKM_MESH_SEEDS=3000` for the long search | Session container; Iris on the X13 | 2026-12-06: 18 passed, including 10,000 files on five devices converging in 1.6 s (debug), rename and recreation cases, and copy-name collisions; 40 random four-device schedules with dropped connections converging to identical files and an order-independent rebuild; fork refusal, restore with a new incarnation, merge and conflict-copy determinism, delete versus edit, long-offline device. Mutation checks: canonical head order (3 failures) and fork check (1 failure). Membership (`tests/membership.rs`): 14 passed (a removed device never receives what is written after its removal, over 40 random five-device schedules with connections dropping part way, including between membership and notes; mutation checks: no membership check fails at seed 1, notes before membership fails at seed 18) (signed entries, a forged entry refused, a stolen device's later writes hidden everywhere, edits built on them still syncing; mutation check of hiding fails 1), including approval, removal of a stolen device, a thief's attacker refused, mutual removal restored by the recovery kit, order independence, tampered and foreign operations; mutation checks of the dispute rule and the signer check fail 2 tests each. Iris at `0a63ba7` (X13 Ubuntu container): 3,000 random four-device schedules passed in release (10.9 s) and debug (99 s), no failing seed. No transport yet; the mesh needs no key rotation (`docs/p2p.md`, **Removal without key rotation**) |
| Web stores | `scripts/web_spike.mjs --browser chromium/firefox/webkit` | Iris, X13 | 2026-12-05, `439dfe2`: passed in all three |
| Sync with the server on the NAS | `pkm-sync-server serve` on the NAS, two `pkm-sync-client` on the X13 | Iris | 2026-12-06, `4c15e65`: bytes, merge, conflict copy, rename, 0.287 s latency, server SIGKILL recovery |
| MCP with sync on the NAS | `pkm-mcp --sync` behind Caddy over HTTPS (`tls internal`, `ca_file`), second device on the NAS host | Iris | 2026-12-06, `9c47adf`: MCP edit to the other device 1.318 s, the reverse 0.804 s (other device on a 1 s watch), client without the CA refused (`UnknownIssuer`), outage warning and recovery, tokens only in 0600 files, no secrets in logs. Earlier at `0cdffa1` over HTTP: harness passed, second owner refused |
| Self-hosting guide on the NAS | `docs/self-hosting.md` followed step by step | Iris, NAS (Docker 26.1, Compose 2.26) | 2026-12-06, `e60d199`: works, edits 0.5 to 1.8 s, outage and update recovery; 11 guide problems found and fixed at the next commit (ports, project name, `-T`, HOME, IP address with internal TLS, backup permissions, restore procedure) |
| MCP through Hermes | Hermes `MCPServerTask` over stdio and HTTP behind Caddy | Iris, NAS | 2026-12-05: passed |
| Search latency | `scripts/search_latency.py --notes 2000` | Iris, NAS | See `plan.md` |
| RAG evaluation | `scripts/evaluate_rag.py` | Session container | See `docs/rag-evaluation.md` |

Not run yet: power cuts on the NAS's own storage, real power cuts on the
Bazzite desktop, Caddy with SSE, sleep and resume, network changes, Windows
and Android on real devices.
