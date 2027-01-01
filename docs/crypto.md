# Frostflake cryptography

Written December 11, 2026 from the code at `0a340ce` by reading source only (no builds or tests). Updated the same day by the break-it review on `iris/crypto-review` (from `9589e0e`): checklist items were re-read at that commit, attacked where the task named them, and the small local fixes below landed with failing-first tests. Items marked **Verified** were exercised by tests or real processes on the build desktop; everything else is still observation. This is the internal inventory and threat model; it has not had an external audit.
Paths are relative to the repo root. "Observation, unverified" means read from code only, with no test or run.
"Unclear" means the code read did not settle it.

## 1. Summary

Frostflake has two sync paths. Both use the same device-side crypto idea: the user's devices hold the keys.

**Server path** (`pkm-sync`, `pkm-sync-server`):
- File content and per-version metadata (path, plaintext SHA-256, size, device name, device clock) are sealed on the device with XChaCha20-Poly1305 before upload (`crates/pkm-sync/src/envelope.rs:201`, `crates/pkm-sync/src/protocol.rs:266`).
- The server operator and a network observer see ciphertext only.
- Each sealed object is bound by AAD to vault id, file id, version id, key epoch and part (metadata mode or chunk index) (`envelope.rs:161-177`).
- Device bearer tokens are 256-bit random values. The server stores only their SHA-256 (`crates/pkm-sync-server/src/store.rs:2023-2058`).
- Pairing a new server device uses SPAKE2 over a server mailbox. The server relays frames and cannot read the sealed envelope (`crates/pkm-pairing/src/envelope.rs`).
- The server itself speaks plain HTTP. TLS is delegated to a reverse proxy (`docs/self-hosting.md:191-196`, `crates/pkm-sync-server/src/main.rs:206`).

**Mesh path** (`pkm-mesh`, `pkm-mesh-native`, `pkm-mesh-iroh`):
- There is no shared vault key (a mailbox has one of its own, 4.13). Devices have Ed25519 keys and sign membership operations and log entries.
- Transport on the LAN is Noise NN, then both sides sign the Noise handshake hash with their device key (`crates/pkm-mesh/src/session.rs:122-135`).
- The mesh log on disk is not encrypted at rest. Entries carry plaintext file content (`crates/pkm-mesh/src/lib.rs:70-86`, `store.rs:44-60`).

**Not protected (verified in code or docs):**
- Server metadata: file count, version count, bucketed sizes, timing, device ids, group structure, epoch count and wrap sizes (`docs/sync.md:243-246`, `docs/sync.md:512-520`). The chunk list in `Content::Chunks` and the `parent` link are outside the encrypted metadata (`protocol.rs:36-47`).
- No signed history on the server path. All devices share one symmetric key per epoch, so any key holder can write, and authorship (`Metadata.device`) is self-asserted. The server can withhold, reorder or replay old valid versions (unclear whether the client detects every case).
- Local disk at rest: the sync state folder, the mesh state (`device.key`, `mesh.log`) and the vault are plain files. Protection is 0700/0600 permissions only (`crates/pkm-mesh-native/src/state.rs:130-160`, `crates/pkm-sync-native/src/lib.rs:280,347-358`). Secrets on desktop go to the OS keyring (`apps/desktop/src-tauri/src/secret_store.rs`), Android Keystore on Android (file not read).
- A compromised unlocked device or a trusted endpoint (the server host running `pkm-mcp --http` with the vault key) exposes plaintext (`docs/sync.md:148-151`).
- A removed device keeps everything it already copied. On the server path, past epoch keys it holds still read old data. On the mesh path, notes written by devices that had not yet heard of the removal still reach it (`docs/p2p.md:455-458`, `docs/sync.md:536-539`).
- The 24 recovery words are the ultimate authority. They derive the mesh root signing key, the server initial-epoch key and the recovery wrapping key. A leaked word list cannot be revoked (`docs/sync.md:565-571`).
- Web (WASM) key storage: an AES-GCM key held in IndexedDB beside the ciphertext. It protects stored bytes only, not code running in the page (`apps/web/src/server-keys.ts:73-90`, `docs/sync.md:258-262`).

## 2. Primitives

Versions from `Cargo.lock` (resolved) and the crate `Cargo.toml` requirement.

| Primitive | Crate and version (Cargo.toml / lock) | Used in |
|---|---|---|
| XChaCha20-Poly1305 (24-byte random nonce) | `chacha20poly1305` 0.10 / 0.10.1 (also 0.11.0 pulled by snow) | sync envelope `crates/pkm-sync/src/envelope.rs`; epoch wrap `crates/pkm-sync-keys/src/wrapping.rs`; pairing envelope `crates/pkm-pairing/src/envelope.rs`; passphrase box `crates/pkm-mesh/src/passphrase.rs` (4.12); web `crates/pkm-sync-web` |
| X25519 | `x25519-dalek` 2 (static_secrets) / 2.0.1 | wrap keys `wrapping.rs`; recovery public `crates/pkm-mesh/src/membership.rs:172-178`; web |
| Ed25519 | `ed25519-dalek` 2 / 2.2.0 | membership ops, log entries, session proof: `crates/pkm-mesh/src/{membership,lib,session}.rs`; iroh path reuses it as the iroh key (`crates/pkm-mesh-iroh/src/lib.rs`) |
| SPAKE2 (Ed25519 group) | `spake2` 0.4 (default-features off) / 0.4.0 (depends on curve25519-dalek 4.1.3, hkdf 0.12.4, sha2 0.10.9) | `crates/pkm-pairing/src/pake.rs` |
| HMAC-SHA-256 | `hmac` 0.12 / 0.12.1 | PAKE tags `pake.rs:221-235`; pairing envelope key `envelope.rs:67`; seed KDFs `crates/pkm-pairing/src/keys.rs` |
| SHA-256 | `sha2` 0.10 / 0.10.9 | ids, KDF for wrap key and mesh root key, token digests, discovery tag, blob ids |
| BIP39 (24 words, 256-bit entropy) | `bip39` 2 / 2.2.2 | `crates/pkm-mesh/src/membership.rs:117-153` (seed via `to_seed("")`, PBKDF2 inside the crate) |
| Argon2id | `argon2` | the recovery passphrase, `crates/pkm-mesh/src/passphrase.rs` (4.12); kits made with a passphrase before December 24, 2026 (4.11) |
| Noise `Noise_NN_25519_ChaChaPoly_BLAKE2s` | `snow` 0.10.3 (`crates/pkm-mesh-native/Cargo.toml:17`) | `crates/pkm-mesh-native/src/noise.rs:20`. Which snow crypto backend is compiled (RustCrypto or ring) is unclear: features are not pinned and the lock shows both. |
| QUIC/TLS 1.3 for internet mesh | `iroh` 1.6 (tls-ring) / 1.7.0 | `crates/pkm-mesh-iroh/src/lib.rs` (exported keying material is the binding, line ~219) |
| TLS client (HTTPS sync) | `ureq` 3 / 3.6.0 with `rustls` 0.23 / 0.23.48, `webpki-roots` | `crates/pkm-sync-native/src/lib.rs:60-210` |
| OS randomness | `getrandom` 0.3 / 0.3.4 (`getrandom::fill`) | everywhere keys, nonces, ids, tokens, codes are made |
| WebCrypto AES-GCM (non-extractable) | browser | `apps/web/src/server-keys.ts:73` |
| `constant_time_eq` hand-written | n/a | `crates/pkm-mcp/src/http.rs:152` (MCP bearer tokens only) |

Not found in the workspace Cargo.toml files: `subtle` (direct), `hkdf` (direct), `argon2`, `blake2` (direct), `rand`/`OsRng` (only `rand_core` 0.6 traits for SPAKE2).
`zeroize` is now a direct dependency of `pkm-mesh` and `pkm-sync-keys` (CMR-05); `subtle` exists in the lock transitively.

## 3. Key inventory

| Key / secret | Generated or derived | Stored | Protects | Rotation / revocation |
|---|---|---|---|---|
| Recovery words (BIP39 24 words) | `RecoveryKit::generate`: 32 bytes from `getrandom` to `Mnemonic::from_entropy` (`membership.rs:123-127`). The BIP39 passphrase is always the empty string. | Memory during setup. User-chosen file `Frostflake recovery kit.txt` with the words in plaintext, mode 0600, `create_new` (`setup.rs:51-56,117-125`). Not in app settings or logs (`setup.rs:4-7`). | Everything derived below. | No rotation. A new kit means a new mesh and a new server key (`docs/sync-pairing.md:142-163`; the "re-key" operation is described as separate, not verified as built). |
| Mesh root key (Ed25519 signing key) | `SHA-256("pkm-mesh root key 1\0" \|\| bip39_seed)` used as the Ed25519 seed (`membership.rs:147-153`) | Never stored; derived when a change needs it (`membership.rs:20-22`). Its public key is in the `Create` op. | Root-signed ops always count; it can re-add or remove devices (`membership.rs:520`). | None. The root is fixed by the `Create` op. |
| Server content key = initial-epoch key (epoch `00..00`) | `HMAC(HMAC("pkm-sync server content key 1", seed), "pkm-sync server content key 1\0\x01")` (`crates/pkm-pairing/src/keys.rs:10-20`) | Desktop OS keyring; Android Keystore (`secret_store.rs`); a key file for the CLI (`pkm-sync-client.rs:59` writes 0600). Sent to new devices in the PAKE-sealed envelope (`envelope.rs:24-27`) and in the mesh pairing gift, after both people confirmed (`pkm-mesh/src/handshake.rs`). | Versions in epoch 0. All devices share it. | Replaced by epoch rotation (below). The old key stays valid for old data. |
| Recovery wrapping key (X25519 secret) | Same HMAC pattern, label `pkm-sync recovery wrap key 1` (`keys.rs:26-35`) | Derived on demand from words. Only the public half is stored on the server (`store.rs:340`, `/v1/setup` `recovery_public`, `api.rs:432`). | `recovery` wrap of every epoch key, so words alone restore all canonical epochs (`wrapping.rs:196-217`). | None. It is fixed by the words. |
| Epoch keys (32 bytes) | Random per rotation (`rotation.rs`, `VaultKey::generate`). The epoch id is 128 random bits (`ids.rs:134-143`). | Device keyring (`KeyRing`, `envelope.rs:82`). Wrapped per device and for recovery on the server `epoch_wraps`. The rotation checkpoint holds the key as hex in `rotation.json` in the private state folder (`rotation.rs:50-57`, `pkm-sync-native/src/lib.rs:330-335`). | Versions and blobs of that epoch. | Rotation re-encrypts heads, wraps to every active device. Server enforces exact coverage of active devices and a 5-minute interval (`store.rs:1000-1245`, `docs/sync.md:474`). |
| Device wrapping key (X25519 static) | `WrappingKey::generate`: 32 random bytes (`wrapping.rs:23-28`) | `wrapping.key`, hex, 0600, in the private state folder (`pkm-sync-native/src/lib.rs:347-358`). Public half registered on the server. | Wraps of epoch keys addressed to this device. | Never rotated. A removed device is dropped from future wraps. |
| Mesh device signing key (Ed25519) | `DeviceKey::generate`: 32 random bytes (`membership.rs:75-79`) | `device.key`, 32 raw bytes, 0600 (`pkm-mesh-native/src/state.rs:33,216`) | Device log entries, ops it signs, session proofs, iroh identity. | None. Replacing a stolen device means pairing a new key (`docs/p2p.md:440-443`). |
| Noise ephemeral keys | Fresh per connection by snow (`noise.rs:63`) | Memory only | LAN transport confidentiality | Per connection |
| PAKE shared key and channel binding | SPAKE2 output (`Pake.shared`, `pake.rs:78-81`). Binding is the Noise handshake hash on the mesh, or `SHA-256("pkm-sync pairing slot " + slot)` on the server path (`pkm-sync-setup/src/lib.rs:409-411`) | Memory only | Pairing tags and the sealed `PairingSecrets` | Single use per pairing |
| Device pairing code | 9 Crockford base-32 characters from `getrandom`: 3 to meet (15 bits, not secret), 5 secret (25 bits), 1 check (`pkm-pairing/src/code.rs`) | Memory on both devices; on the member's screen as text and QR | The PAKE password between devices | One window: 10 minutes or 5 wrong codes, whichever is first; used up by the first device added (4.5). |
| Server pairing code | 6 decimal digits, rejection-sampled from `getrandom` (`pake.rs`) | Memory on the member and on the new device | The one-shot PAKE password over the server mailbox | One-time. The server slot has a 300 s TTL and a cap of 2 "new" frames (`api.rs:42-62`, `store.rs:769`). |
| Recovery passphrase | Chosen by the user, at least 16 characters | Nowhere. The server keeps a salt, `SHA-256(shown)` and the sealed words | Opens the vault without the 24 words (4.12) | None: it lasts as long as the vault. |
| Server device bearer token | 32 random bytes as 64 hex (`store.rs:2031-2033`) | The server stores `SHA-256(token)` only (`store.rs:2035,2054`). The client stores it in the keyring or file. | API access for one device. | `revoked` flag, `expires_at` lease for web sessions, max 8 h (`store.rs:101,875`). Revocation takes effect at once. |
| Server setup code | 32 random bytes as hex (`store.rs:379-406`) | SHA-256 in SQLite; plaintext in a 0600 `setup-code` file, deleted on first `/v1/setup` (`store.rs:419-455`) | Creation of the first vault | Single use. Rate limit: 10/min per client address (`api.rs:42-50,418`). |
| Guest key (Ed25519) | 32 random bytes in the tab of a private session (`pkm-mesh-web/src/guest.rs`) | That tab's memory only | Proofs of the guest, its iroh identity, its own end | Gone with the tab. The grant for it lasts 24 hours at most and ends at once with a signed end (4.14) |
| Link secret (16 bytes) | First half of `SHA-256("pkm-mesh link secret 1\0" \|\| device key \|\| salt)`, a new salt per link (`pkm-mesh/src/link.rs`) | Nowhere on a device: the one that made the link derives it. In the link itself, behind the `#`, and in the memory of the guest's tab | Being let in as the link says (4.15) | Ends with the link, 30 days at most |
| Link password verifier | Argon2id over the password, salted with the link's public key | On the members' devices, beside the grants. Never sent to a guest or the relay | The PAKE password of a link | Ends with the link. 20 wrong tries on a device lock it there |
| Mailbox key `K` | 32 random bytes per key list (4.13) | Nowhere on a device beyond memory; on the user's server only sealed for each member | Parcels, notes and membership in the mailbox | New at every removal; the box is emptied with it. |
| Mailbox code | 16 Crockford base-32 characters, 80 bits (`mailbox-code`) | SHA-256 on the server | Opening a box on the server | One use, one hour. 10 tries a minute per address. |
| Joiner secret (server pairing mailbox) | 32 random bytes, hex, returned at the first "new" post (`store.rs:762-770`) | SHA-256 in the slot row. The joiner sends it as the `X-Pairing-Secret` header. | Stops a third party posting into a slot | One slot |
| Pairing slot id | 16 random bytes, hex (`store.rs:626`-area `random_hex(16)`) | SQLite, URL path | Capability to find the slot | 300 s TTL |
| MCP HTTP bearer tokens (not sync) | Operator-set. Hashed, compared in constant time over digests (`crates/pkm-mcp/src/http.rs:152-182`) | Config | `pkm-mcp --http` access | Config edit |
| TLS | None in `pkm-sync-server` itself. Client uses rustls via ureq, public roots plus optional `ca_file` (`pkm-sync-native/src/lib.rs:60-210`, `config.rs:20,64`). The iroh path uses TLS 1.3 with Ed25519 raw keys. | Reverse-proxy certificates (Caddy), outside the code | Transport to the sync server | Proxy-managed |
| Own relay's token | 32 random bytes as 64 hex (`crates/pkm-relay/src/lib.rs`) | `token` in the relay's private folder, 0600; on each device in the file `relay` beside `device.key`, 0600 (`pkm-mesh-native/src/relay.rs`). Compared in constant time. | Use of the relay. It gives no membership and opens no notes. | `pkm-relay DIR new-token` and a restart; one token serves all devices, so a removed device keeps it until then. |
| AI and search keys of the user's own devices | Typed by the user | The secret store of each own device: OS keyring, Android Keystore, or AES-GCM in IndexedDB with a key that cannot be taken out | Sent between two devices inside an authenticated session (4.7, step 7), only when the user called each of them their own on the other. Never in the log, a vault file or on a server | By the user at the provider. A removed device keeps those it had; the removal dialog says so |
| Mesh discovery tag | `SHA-256("pkm-mesh discovery v1\0" \|\| create_op_id_hex \|\| hour_be)[..16]` (`discovery.rs:223-229`) | Broadcast on UDP 7421 | Reveals "same vault" only to those who know the vault id | Changes hourly |
| Web token/key wrapper | WebCrypto AES-GCM 256, `extractable=false`, random 96-bit IV, per secret (`server-keys.ts:73-90`) | IndexedDB, key and ciphertext together | Token and vault key at rest in the browser | Per secret |

Secret key types (`DeviceKey`, `RootKey`, `WrappingKey`, `VaultKey`) wipe their
bytes on drop (best effort, CMR-05, `iris/crypto-18`). Kit-derived seeds are
held in `Zeroizing` wrappers while a key is derived. This protects freed
memory in-process; the 0600 file in a 0700 private folder remains the main
protection for a stolen device, and copies made by the OS or by other
libraries are outside this guarantee.

## 4. Protocols

### 4.1 Setup and recovery kit (server path)
1. First device: the server prints a one-time setup code (`store.rs:379`).
   The device generates words with `RecoveryKit::generate`, derives the content key and the recovery public key (`mesh-native/setup.rs:84-96`).
2. It calls `POST /v1/setup {setup_code, device_name, recovery_public}`.
   The server hashes the code and checks the row. It creates the vault and the first device, returns the token and deletes the code (`store.rs:418-455`, `api.rs:410-445`).
   `recovery_public` must be 64 hex chars (`store.rs:424`).
3. The user saves the words to a file (0600, `create_new`) or re-types 3 random word positions (`setup.rs:98-124,140-160`).
4. Recovery: with the words, a fresh server token and an empty state, derive the recovery wrapping secret, fetch the `recovery` wrap of each canonical epoch, and build a `KeyRing` (`wrapping.rs:196-217`).
   The kit gives the data keys. It does not give server authentication (`docs/sync.md:552-554`).

### 4.2 Server sync envelope
- Key: the current epoch key from the `KeyRing`, 32 bytes.
- Nonce: 24 random bytes from `getrandom` per `seal` call (`envelope.rs:210-211`).
- Plaintext layout: `u64 LE length || data || zero padding`. The object is padded to one bucket: a multiple of 4 KiB up to 64 KiB, then a power of two, max 4 MiB (`envelope.rs:20-40,203-209`).
- AAD (`envelope.rs:161-177`): `"pkm-sync/v2\0" || epoch(16) || vault(16) || file(16) || version(16) || part`.
  Part is `0, mode` for metadata, or `1, chunk_index_be32` for a chunk. The content mode (`Chunks`=1, `Inherit`=2, `Tombstone`=3) is bound only through the metadata AAD (`protocol.rs:20-31,296-306`).
- Open: size check, AEAD decrypt, then a canonical-padding check (length consistent with the bucket, zeros after the data) (`envelope.rs:230-257`).
  Chunk blobs are also checked against their `BlobId = SHA-256(ciphertext)` (`protocol.rs:347`).
  The engine rejects content whose SHA-256 differs from `metadata.revision` (`engine.rs:632`).
  Every non-final chunk must be full (`protocol.rs` `open_content`).
- Path safety: pulled paths pass `syncable()`, which rejects empty, `.` and `..` segments and excluded paths (`crates/pkm-sync/src/excludes.rs:134-140`).
  Backslash and absolute or drive-letter forms are not rejected there. Unclear whether the replica layer rejects them.

### 4.3 Epoch key wrapping (`pkm-sync-keys/src/wrapping.rs`)
Wrap for a recipient public key `R` and epoch `E`:
1. Fresh ephemeral X25519 secret `e` from `getrandom` (`:71`). `shared = DH(e, R)`.
2. `key = SHA-256("pkm-sync/wrap/v1\0" || shared || e_pub || R || E)` (`:239-250`). This is a plain hash, not HKDF.
3. Nonce 24 random bytes (`:82`). AAD = `"pkm-sync/wrap/v1\0" || E` (`:233-237`). XChaCha20-Poly1305 encrypts the 32-byte epoch key.
4. Output is base64 of `e_pub(32) || nonce(24) || ct(32+16)` (`:63-100`).
   Unwrap accepts 104 to 136 bytes (`:108`).
The same function wraps to device keys and to the recovery public key.
The rotation job wraps to the list returned by `GET .../devices/wrapping-keys` (`rotation.rs:104-125`). The server requires exactly one wrap per active device (`store.rs:1050-1075`).
A new device receives wraps for all canonical epochs, created by the approving member (`wrapping.rs:131-151`, `store.rs:900-930`).
The current epoch is the last entry in the server-supplied list that has a wrap (`wrapping.rs:178-190`).

### 4.4 Server pairing (SPAKE2)
Construction: `spake2` 0.4 `Spake2<Ed25519Group>`.
- Password = the 6-digit code, trimmed. Pairing between devices uses another code, other identities and other rules: 4.5.
- Identities: joiner (side A) is `"pkm-mesh pairing v1: new device"`, member (side B) is `"pkm-mesh pairing v1: member device"` (`pake.rs:13-17,100-110,150-160`).
- The shared key is the crate's `finish()` output (`pake.rs:107,160`). Its exact derivation is inside the crate (it depends on hkdf/sha2) and was not read.

Channel binding is attached to every tag: `SHA-256("pkm-sync pairing slot " + slot)`.

Key confirmation:
- Joiner to member: `HMAC-SHA256(shared, role || binding || body)`, then the body (`pake.rs:221-257`). The member verifies with `verify_slice` (constant time).
- The member then sends a tagged message with role `MEMBER`.
- On a bad tag the member sends the literal `WRONG_CODE` and ends the pairing.

Server mailbox flow (`pkm-sync-setup/src/lib.rs`, `store.rs:716-960`):
1. Member creates a slot. The server returns a 128-bit slot id, a 300 s TTL, a 16-message cap and an 8 KiB body cap (`api.rs:42-62`).
2. The joiner posts its SPAKE2 message and receives a `joiner_secret`. The slot is bound to that secret with an atomic UPDATE (`store.rs:762-776`).
   A second "new" PAKE frame cancels the slot and deletes its messages (`store.rs:781-790`).
3. The member posts its SPAKE2 message. The joiner sends a tagged body. The member approves.
4. The server creates the device and token at approval. It checks that the offered wraps cover exactly the canonical epochs (`store.rs:863-955`).
5. The member seals `PairingSecrets{vault_id, server_content_key, device_token, session?}` as JSON (`pairing/envelope.rs`):
   - `key = HMAC-SHA256(pake.shared, "pkm-pairing envelope key 1")`.
   - Nonce: 24 random bytes.
   - AAD = `"pkm-pairing secrets 1\0" || binding`.
   - XChaCha20-Poly1305.
   The joiner opens it and checks that `session` presence matches what it asked for (`pkm-sync-setup/src/lib.rs:894-916`).
Guess resistance: a 6-digit code gives about 20 bits. The design relies on one online guess per slot (`docs/p2p.md:316-322`, the server cancels on a second frame).
Offline testing of the code from a transcript is not possible with SPAKE2 (the standard property of the construction, not independently verified here).

### 4.5 Pairing between devices (version 2)

The only pairing between devices since December 24, 2026: `pkm-mesh/src/handshake.rs`
(what is said), `pkm-mesh-native/src/pair.rs` (finding each other),
`pkm-pairing/src/code.rs` (the code). The six-digit protocol of version 1 is
gone, so there is nothing to fall back to.

**The code.** Nine Crockford base-32 characters, shown as `ABC-DEF-GHJ`:
- characters 1–3 name the meeting place (14 bits) and are not secret; their
  first bit says that the member is not on the project's relay;
- characters 4–8 (25 bits) are secret and go into nothing but SPAKE2;
- character 9 is a check, so one wrong character is caught before a guess is spent.

The QR code holds `FROSTFLAKE/2/CODE/EXPIRY/RELAY/ADDRESSES`: the same code, when
it ends, the relay (with the token of an own relay) and up to 8 local addresses.
Who photographs it can try to join until it ends, and still has to be approved.

**Who shows the code.** Either device (since December 28). What each says in the
exchange depends on which one has the notes, never on who showed the code, and
both people confirm either way. The device that shows it waits; the other one
searches. A new device waits on the local network and on the project's relay. A
member that chose Off or an own relay does not go to the project's relay even
then: it says so and offers to show the code itself, or to use that relay.

**Finding each other.** The device that scanned or typed the code tries
everything at once for 30 seconds and the first path to a device with the same
code wins:
- the addresses from the QR code, over TCP;
- a UDP call with `SHA-256("frostflake pairing lan 2\0" || characters 1–3)[..8]`,
  broadcast and also sent to each neighbour, for routers that drop broadcasts;
- a relay, where the device that shows the code listens under an Ed25519 key made from
  `SHA-256("frostflake pairing relay 2\0" || characters 1–3)`.

Both names can be derived by anyone who tries 32,768 values. They prove
nothing: who takes the name can only be a wrong partner, and the exchange
below fails with them. The relay sees that key, both IP addresses and the
time; not the secret characters, the names or the notes.

**The exchange**, over Noise NN on the local network or QUIC with TLS 1.3 on a
relay. The binding is the Noise handshake hash, or the exported TLS keying
material:
1. SPAKE2 with the whole code as the password. Identities are those of 4.4.
2. New device: its public key and name under
   `HMAC-SHA256(shared, role || binding || body)` with the role
   `"pkm-mesh pairing v2: new device"`. A wrong tag counts as one wrong code.
   Checking and counting are one step, so parallel connections cannot get more
   guesses than five.
3. Member: its own name, the notebook's and its public key (missing in apps from
   before December 27) under the role
   `"pkm-mesh pairing v2: member device"`. Now each knows the other has the code.
4. **Both people confirm.** Both screens show the other device and the first 16
   hex digits of the new device's key. Each side says once or twice a second,
   tagged, whether its person has confirmed; 10 seconds of silence means the
   other device left.
5. Only after both said yes does the member record the signed `Add` and send,
   tagged, the `Create` op, the server key if the vault has one, the relay's
   link and its port. A session (4.8) follows on the same connection.

Tags are read once and in order inside an encrypted channel whose binding they
carry, so they cannot be replayed on another connection. The server key and the
relay's token are protected by that channel and authenticated by the tag, not
encrypted a second time under the PAKE key.

**Guessing.** Ten guesses at 25 bits for a code and a new device: 10 in 33.5
million, about 1 in 3.4 million, where version 1 gave one in a million. The two
devices cannot count together, because an attacker between them can talk to each
alone. So each has its own five:
- the member checks at most five wrong codes, then the window is over; a new
  window has a new code;
- a new device sends at most five proofs of a code to others than the member.
  Each is counted on disk before it is sent (`pairing-tries` in the app's private
  folder: the public network name of the code, a number and a time, kept for a
  day), so trying again or restarting the app gives no more. A proof that the
  member answered with its own is not counted. What cannot be counted is not sent.

A code typed into several new devices gives five more guesses for each of them.
A transcript gives nothing to test (SPAKE2).
Connections that end before the code is proved cost nothing, so a stray caller
cannot close the window; five wrong codes do, and the member is told that
someone may be trying to get in. A code that is over is refused by name for ten
more minutes, so the new device can say "expired" instead of searching.

**Which relay.** What the user chose for the device decides
(`RelayChoice`, the file `relay` beside `device.key`):
- *Off*: the window is on no relay.
- *Own relay*: it is on that one only. The QR code names it. The nine typed
  characters cannot, so they work on the local network only.
- *Nothing chosen yet*: it is on the project's relay as well, because a VPN or a
  phone that blocks the local network leaves no other way. If the two met there, both keep using it; the member's
  confirm screen and the end of joining say so, and it can be turned off.

With Off or an own relay neither device contacts the project's relay or adopts
it, also after a restart: the code itself says so to the new device, which gets
the setting with the notebook. Changing the setting ends an open window. The
content stays end-to-end encrypted; the relay learns IP addresses, device keys
and times (`docs/p2p.md`).

**Not in logs, status or arguments.** `Code` and `Invite` have no `Debug`; the
code is shown only on the screen that waits. `pkm-mesh join` reads it from
standard input.

### 4.6 Mesh membership (`pkm-mesh/src/membership.rs`)
- Operations are `Create{root, device, name}`, `Add{device, name}` and `Remove{device, accepted: {incarnation to count}}`. Each names its parent op ids (a DAG) and carries an Ed25519 signature.
- Signed payload: `"pkm-mesh membership 1\0" || parents || change || signer` (`:217-258`).
  The op id is `SHA-256(payload || signature)` (`:271-276`).
- `receive` checks the signature, the parents and that a second `Create` is refused (`:418-447`). Whether the signer was allowed is decided later in `evaluate` (`:568-613`):
  - An op counts if the root signed it, or if its signer was a member in its causal past.
  - A removal wins over an addition of the same device that it did not causally follow (`:494-547`).
  - An `Add` signed by a device that another member removes concurrently is excluded, iterating to a fixed point (`:590-612`).
  - Mutual concurrent removal removes both (`:13`).
- `accepts_until` gives how many of a removed device's log entries to keep, the max over counted removals (`:549-566`). `refresh_cutoffs` hides later entries (`lib.rs:994-1005`).
- The root key can always re-add or remove (`:111-115`).
- The device API refuses add and remove when the caller is not a member (`lib.rs:1010-1050`).
- Log entries: `Entry.hash = SHA-256("pkm-mesh entry 1\0" || device || incarnation || seq || prev || version_id)`, signed by the author's key (`lib.rs:127-150`).
  `Version::id` is `SHA-256("pkm-mesh version 1\0" || path || parents || content hash or deletion)` (`lib.rs:93-108`).
  `receive` rejects forks, gaps, an unknown parent and a bad signature (`lib.rs:350-420`).

### 4.7 LAN transport (`pkm-mesh-native/src/noise.rs`, `pkm-mesh/src/session.rs`)
1. TCP. Noise `Noise_NN_25519_ChaChaPoly_BLAKE2s` through `snow`. Neither side is authenticated by the handshake. Empty payloads (`noise.rs:20,63-93`).
2. The channel binding is `get_handshake_hash()`, 32 bytes (`noise.rs:83-86`).
3. Session `Hello` both ways: `create_op_id(32) || merge_algorithm(2) || device_pubkey(32) || challenge(32)`. A different create id gives `OtherVault`, a different merge version gives an error (`session.rs:80-120,289-293`).
4. `Proof`: each side signs `"pkm-mesh session 1\0" || binding || peer_challenge || prover_key || verifier_key` with its device key. The peer verifies (`session.rs:122-135,296-312`).
   This prevents relaying between two separate Noise handshakes, because the hash differs per handshake.
5. Membership exchange in both directions. Then each side computes `is_member(peer)`. A "verdict" byte is exchanged. A non-member peer aborts before any history is sent (`session.rs:314-346`).
6. History: frontiers, then entries, each side saving before it sends and after it receives (`session.rs:348-390`).
   Noise transport messages are at most 65535 bytes. The session message length is a u64, capped at 2^32 (`noise.rs:21-25,126-144`).
7. Own devices (`private.rs`): after the history, on the same connection, each side says in one byte whether its user called the other device their own. Only when both did: digests of the records both ways, then the records the other lacks. The member check, and that the user still calls the other device their own, run again before anything is sent and for each message that comes. It reads the roster as it is at that moment, also while another session holds the device. A record is at most 2 MiB; a larger one is left out. One exchange carries at most 64 MiB and 20,000 records, the AI setup first; what is left goes in the next ones. They are held in memory only and never enter the log.
A question about a note's versions (`ask.rs`) uses a connection of its own with steps 1–5, so a removed device neither gets an answer nor learns the path that was asked about. An answer is at most 32 MiB and is not stored.
Internet path: the same session messages over one iroh QUIC stream. The binding is TLS exported keying material, label `"pkm-mesh session binding"` (`pkm-mesh-iroh/src/lib.rs:37,217-219`). The iroh secret key is the device key.
In a browser it is the same path from `crates/pkm-mesh-web/src/net.rs`, always through the relay. The device key and the relay link are sealed like the other web secrets (`server-keys.ts`, scope `mesh:<vault>`); the membership list, the log and the notes are plain in the browser's storage, as on a computer. The relay's token is sent as the WebSocket subprotocol `frostflake-token.<token>` instead of in the address (`mesh-socket.ts`, `pkm-relay`).

### 4.8 Discovery
- UDP broadcast on port 7421: `"pkm-mesh" || version || instance(8) || tag(16) || port(2)` = 35 bytes (`discovery.rs:210-239`).
- `tag = SHA-256("pkm-mesh discovery v1\0" || vault_id_hex || hour)[..16]`. Receivers accept the hour, hour-1 and hour+1 (`discovery.rs:223-257`).
- The tag is unkeyed. Anyone who knows the vault id (the create op id, which a former member knows) can compute it (`docs/p2p.md:331-334` says the same).
- Hearing a tag only yields an address. The session still checks keys and membership.

### 4.9 Device-signed key chain (server path, issue 1)

Status: implemented on `iris/crypto-keychain` with malicious-server tests
(`crates/pkm-sync-keys/tests/keychain_attacks.rs`); §7 item 1 is FIXED subject to
the residual limits listed there. No backward compatibility was kept (AGENTS.md:
no migrations until real use starts): unsigned epochs, unsigned wrapping
registrations, chain-less vaults and unchained pairing entry points are deleted,
and every vault has a chain from setup on.

**Problem (issue 1).** Epoch wraps are anonymous ephemeral-static boxes (`wrapping.rs:63-100`),
device wrapping public keys are fetched from the server (`rotation.rs` `wraps()`), and the
server checks a publish only against its own active-device list (`store.rs` `publish_epoch_inner`).
A malicious server can therefore register its own wrapping key for a fake device, or publish a
fresh epoch wrapping a key it chose to every real public key, and every honest client accepts.

**Signing keys.** There is no existing server-path Ed25519 identity to reuse: the mesh
`DeviceKey` (`device.key`, `pkm-mesh-native`) exists only on mesh devices and storage, and a
server-only device (desktop server setup, web, `pkm-mcp --sync`, `pkm-sync-client`) has none.
Every server-path device therefore gets a new long-term Ed25519 signing key
(`DeviceSigningKey` in `pkm-sync-keys`, 32 random bytes, stored like `wrapping.key` in the
private state folder, hex, 0600; on the web beside the wrapping secret in the wrapped secret
store; a web session's is memory-only for its lease). The vault also has an **owner signing
key** derived from the recovery kit seed (new HMAC label `pkm-sync owner signing key 1` in
`pkm-pairing/src/keys.rs`, exposed as `RecoveryKit::owner_signing_secret`), whose public half
is stored on the server vault row. The owner key is never stored on a device long-term; it is
derived only when a restore or a root-signed change needs it, exactly like the mesh root key
(§4.6). Ed25519 verification is strict (`verify_strict`, §7 item 9) everywhere below.

**The chain.** Membership is a small signed op log, served by the server but verified by
clients; the server is storage only. Wire type `ChainOp { change, parents, signer, signature }`
in `pkm-sync` (`chain` module: payloads, verification, replay). `signer` is 64 lowercase hex
(Ed25519 public key), `signature` is base64 of 64 bytes, keys in payloads are raw bytes
decoded from hex, device ids are the 16-byte ids, and `op_id = SHA-256(payload || signature)`
as 64 hex. Signed payload: `"pkm-sync key chain 1\0" || u64be(parent count) || parents(32 each)
|| tag || fields || signer(32)`, tags `Create=0`, `Add=1`, `Remove=2`:
- `Create { root(32), device(16), signing(32), wrapping(32) }` — parents empty, signer is the
  root (owner) key. Exactly one per vault; a second is invalid.
- `Add { device(16), signing(32), wrapping(32) }` — admits a device with both its keys.
- `Remove { device(16) }` — ends a device's membership.

Replay mirrors the mesh roster rules of §4.6 (the mesh `evaluate` semantics): an op counts
when its signer is the root or was a member in its causal past (transitive parents); a removal
wins over a concurrent addition of the same device it did not causally follow; an addition
signed by a device concurrently removed does not count, iterated to a fixed point. The root
is always a member pseudo-signer and is not removable. A replayed set with an unknown parent,
a bad signature, a second `Create`, or a `Create` whose signer is not the root it names is
refused whole — clients never take partial trust from a broken chain. The result is the
member map `device -> (signing public, wrapping public)`.

**Pinning (where trust enters).** A client never adopts a member set from the server alone.
The set is *pinned* locally (`PinnedTrust`: root public key, op ids seen, members, last epoch
head) and only evolves by verified ops:
- **First device.** The claim derives the owner key from the kit, chooses signing/wrapping
  keys and its device id, signs the `Create` op, and sends root public, all three public
  keys, the device id and the op with `POST /v1/setup`. The server verifies the op and stores
  it atomically with the vault and first device. The device pins root = derived owner public.
- **Pairing a second device.** The joiner generates its device id (16 random bytes), signing
  key and wrapping key, and announces all three publics plus the device id in the
  SPAKE2-confirm body (after the existing wrapping/name/session lines). The member — which
  already holds a pinned set — signs `Add { joiner device, joiner signing, joiner wrapping }`
  (parents = its chain tips) and sends it in the approve request; the server verifies it
  against the approving device's pinned signing key and appends it. The member seals the
  **root public key** in the PAKE envelope (`PairingSecrets.root_signing_public`); the joiner
  pins that root, fetches the chain, and replays it, refusing unless the `Create` signer
  equals the pinned root. The SPAKE2 code is what authenticates this transfer: the user
  approves a named member device on screen, so the member presenting the root is the trust
  anchor for the joiner, and the server (which relays the envelope but cannot open it) cannot
  substitute another root. The joiner's own `Add` must appear in the fetched chain or the
  joiner is not a member and refuses epochs (fail closed; a withholding server only denies
  service).
- **Web sessions** are not members: no `Add` op, no signing rights, cannot publish epochs
  (the server already refuses sessions there). They verify epochs like a device, seeded from
  the envelope root and the fetched chain for their lease.
- **Restore from the recovery kit.** The kit derives the owner key; a restored device seeds
  its pin with that root public, fetches and replays the chain (genesis signer must match),
  and re-establishes trust without any member device. Root-signed `Add`/`Remove` ops let a
  restore also evict a thief's device from the chain when no member remains.

**Registering a wrapping key.** `PUT /devices/self/wrapping-key` gains a signature by the
device's own signing key over `"pkm-sync wrapping registration 1\0" || vault(16) || device(16)
|| wrapping public(32)` (base64). The server verifies it against the device's pinned signing
key from its own replay before storing. A server that invents a wrapping keypair for a fake
device has no pinned signing key for it and no valid signature path; and clients refuse to
rotate to any wrapping public that differs from the pinned member record, so redirection
fails at the honest rotator too.

**Epoch publications.** `EpochPublish` gains `wraps_digest` (hex) and `signature` (base64).
The digest is canonical over the full wrap list: `SHA-256` of, for wraps sorted by device id,
`device(16) || u64be(len) || sealed bytes`, then the recovery slot (`0x00`, or `0x01 ||
u64be(len) || sealed`). The signature is by the publishing device's signing key over
`"pkm-sync epoch publication 1\0" || vault(16) || epoch(16) || parent(0x00 | 0x01||parent16)
|| digest(32) || publisher signing public(32)`. `GET /epochs` therefore returns the **full**
wrap list per epoch plus `publisher`, `signature` and `wraps_digest` (wraps are sealed to
their recipients; serving them to other members leaks nothing). A client accepts an epoch
only when, in chain order from the initial epoch: every signature verifies strictly against
a pinned member's signing key, the publisher is that member, the digest recomputes over the
served wraps and recovery wrap, and its own wrap is in the list. Forks resolve as the server
does — the chain walk follows the lowest child epoch id — so concurrent honest rotations
still converge. The server additionally verifies the signature, digest and coverage (every
active member wrapped, no inactive or unknown recipients) before accepting a publish, as
defence in depth; the client checks are the security boundary, since a malicious server
skips its own checks. Refusals are the typed `SyncError::Untrusted(code)` with stable codes
(`unsigned_epoch`, `bad_epoch_signature`, `epoch_signer_not_member`, `wraps_digest_mismatch`,
`unsigned_wrapping_key`, `bad_wrapping_signature`, `chain_genesis_mismatch`, `bad_chain_signature`,
`chain_unknown_signer`, `epoch_rollback`, `member_wrapping_mismatch`).

**Membership changes.** Add happens at pairing approval (above). Remove is a signed op
posted to the new `POST /v1/vaults/{vault}/chain` by the remover (a member, or the root key
on restore — the server verifies the op against its replay and the caller's token, then the
caller revokes the device token as today). Persisted devices require every fetched chain to
be a superset of the ops they have pinned; a truncated chain is refused. Rotation away from
a removed device then works as today, except the rotator wraps only to pinned members
(active sessions and other active devices may also receive wraps, but membership — who may
publish or be trusted — comes only from the chain): the removed device gets no wrap for the
new epoch and its epoch signatures stop counting the moment the `Remove` op is in a client's
pinned chain.

**Rollback (issue 18) interaction.** Signatures stop substitution, wrap redirection, and
post-removal signing, and persisted devices detect two rollbacks: a chain that drops pinned
ops, and an epoch list whose head is a strict ancestor of the persisted head (the pin stores
the last accepted head and its parent). They do **not** solve issue 18 in general: a fresh or
reset device cannot tell a legitimately restored server from a rolled-back one, the server
can still withhold service, truncate history for new devices, and replay old *versions*
within a consistent snapshot (§7 item 18 stays open for vault history). Backup-restore
remains a user-visible path, not a silent one.

**Endpoints and storage.** New `GET`/`POST /v1/vaults/{vault}/chain` (ops in insertion
order; the response also carries the stored owner public for cross-checking the genesis).
`devices` gains `signing_public`; `vaults` gains `owner_signing_public`; `epochs` gains
`publisher`, `signature`, `wraps_digest`; new `chain_ops(vault_id, op_id, body)` table.
No migrations or compatibility shims (no real users yet): unsigned epochs, unsigned wrapping
registrations and chain-less vaults with epochs are refused; a vault with no chain and no
epochs (CLI-provisioned, epoch 0 only) still syncs at the initial epoch and simply cannot
rotate until it is claimed properly.

### 4.10 Device-signed history checkpoint (server path, issue 18 / CMR-03)

Status: closed end to end on `iris/checkpoint-wiring` (branch from
`origin/main` containing `iris/crypto-18`). The primitive attacks are in
`crates/pkm-sync-keys/tests/history_checkpoint_attacks.rs`; the wire-level
attacks against a real server are in
`crates/pkm-sync-server/tests/history_checkpoints.rs`. It closes the
rollback gap that §4.9 left open: a consistent older snapshot, trimmed
history served to a new device, a replayed checkpoint, and a checkpoint
from a removed device are refused with typed errors. No format or protocol
migration was added (no real users yet).

**Problem.** Every served version is individually valid (AEAD-bound,
revision-checked), so a consistent older snapshot is indistinguishable from
a legitimate restore. A server could trim history for new devices or replay
old versions inside a consistent snapshot without any client-side error.

**Checkpoint.** `Checkpoint { vault, sequence, head_digest, epoch, signer,
signature }` lives in `pkm-sync`'s `chain` module. `head_digest` is the
canonical SHA-256 of the served head set: label, vault, listing sequence and
page flag, then sorted entries binding each head's sequence, creation
sequence, version id, file id, key epoch, parent, content mode and source.
The signature is by a member device's signing key over
`"pkm-sync history checkpoint 1\0" || vault(16) || u64be(sequence) ||
digest(32) || epoch(16) || signer(32)`, strictly verified. A device signs a
checkpoint when it publishes a push (`DeviceSigningKey::sign_checkpoint`).

**Storage and serving.** The server keeps one row per `(vault, signer)` in a
`checkpoints` table and replaces it only with a higher sequence. New
`GET`/`POST /v1/vaults/{vault}/checkpoints` serve the latest checkpoint of
every signer and accept a new one from a paired device. The server repeats
the signature and membership checks as defence in depth; clients do not
trust its verdict.

**Client gate.** `PinnedTrust` persists the highest accepted checkpoint.
`verify_checkpoint` checks vault binding, signature and that the signer is a
member of the device's replayed chain; `accept_checkpoint` refuses a lower
sequence (`checkpoint_replay`) or a different head at the same sequence
(`checkpoint_conflict`). Before a pulled listing becomes visible,
`check_history_listing` checks *every* served checkpoint and then applies
the high-water rule:

- a persisted device refuses a listing below its pinned sequence
  (`history_rollback`), or with a different digest/epoch at that exact
  sequence (`history_mismatch`);
- a fresh or reset device uses the newest valid checkpoint signed by a
  member of its replayed chain: a lower listing is `history_trimmed`, and a
  different digest/epoch at the same sequence is `history_mismatch`.

The server cannot hand a new device a trimmed history without also forging
a current member's signature. Later sequences legitimately carry new heads
and epochs, so only equality at the checkpoint sequence is digest-bound.
A wrong-vault claim is `checkpoint_vault_mismatch`; an absent or forged
signature is `unsigned_checkpoint` / `bad_checkpoint_signature`; a signer
outside the chain is `checkpoint_signer_not_member`. All are typed
`SyncError::Untrusted(code)`.

**Host wiring (all endpoints).** `Engine::sync_with(HistoryGuard)` in
`pkm-sync` owns both sides of the rule: at the start of every pull it fetches
`GET /checkpoints`, recomputes the listing digest from the served heads and
calls the shared guard before creating the local view or applying a single
version; after an accepted push it signs the current head set with the
device's Ed25519 key and `POST`s it. The guard is `DeviceHistory` in
`pkm-sync-keys`, which delegates to `PinnedTrust::verify_checkpoint`,
`accept_checkpoint` and `check_history_listing`. Native desktop/MCP service
and the sync CLI, plus the web worker in both ordinary and server mode, all
call it through `sync_with` when they have a replayed member set; none
reimplements the check in TypeScript. The
high-water mark is persisted in `SyncState.history_checkpoint` (the same
durable state store on every host), and copied back into `trust.json` on
native hosts so key rotation sees it. `Engine::sync()` remains the unguarded
read-only path used by history views. A refused listing changes no vault
bytes and returns the typed code to the caller; no host swallows it.

**Residual.** Withholding service is still detectable only: a server that
serves no checkpoints at all gives a fresh device no signed claim to
compare against, and a device that never pulls cannot notice. A web session
or any device without a replayed member set has no basis for the high-water
rule, so it stays on the unguarded read-only path and never signs a
checkpoint (the server refuses session checkpoints anyway). The chain
bootstrap still rests on the SPAKE2 code, member approval and the recovery
kit (§4.9), so a server that withholds chain ops can shrink the member set;
that is the existing withholding limitation, not a new one. A member device
that is itself compromised can sign a checkpoint over its own view, as it
can sign membership ops.

### 4.11 Older passphrase kits and confirmed server restore

**Passphrase inside the kit (CMR-04; no longer made since December 24, 2026, still opened — see 4.12).** `RecoveryKit::generate_with_passphrase`
and `from_words_with_passphrase` make a kit whose seed is Argon2id over the
passphrase; the salt is `SHA-256("pkm-mesh kit passphrase salt 1\0" ||
bip39_seed(words))`, so no extra field is stored on the server and the words
alone derive nothing usable. Restoring tries the words alone first and this
way second. Production parameters are `m = 65536 KiB,
t = 3, p = 1, output = 64 bytes`; tests use `Argon2Params::for_test()`.
`generate()`/`from_words()` remain the original no-passphrase kits. The CLI restore
path accepts the same kit through the shared core. No key, passphrase or
recovery word is logged.

**Kit restore rejoins the same vault (`POST /v1/recover`).** Restore never
claims a fresh vault. The kit derives `recovery_public` and the owner
signing key; the recovering device generates its own signing/wrapping
keys and sends an owner-signed `Add` op for itself with
`{device_name, recovery_public, chain}` and no setup code
(`store.recover_vault`). The server admits it only when exactly one
vault row matches `recovery_public`, the op verifies, its signer is
that vault's `owner_signing_public`, every parent is known, and the
device id is new; it then inserts the device and the op in one
transaction and returns `{vault_id, device_id, token}` like
`/v1/setup`. A wrong passphrase derives a different recovery public
and owner key, matches no vault, and is refused with the same plain
answer as wrong words (`SetupError::RecoverRefused`); the desktop host
writes nothing (no server key saved) until the server admits the
device. The `Add` carries no parents (the device has not fetched the
chain); root-signed ops count in `replay_members` regardless of
parents, and a device with a `Remove` in the chain stays removed.
Epoch keys published before the restore have no wrap for the fresh
device: at restore time the kit unwraps every existing epoch key from
its recovery wrap (`recover_epoch_keys`, after `verify_chain` against
the kit-rooted pin) and the host persists them in the sync state
(`epoch-keys.json`, 0600); the server also admits a still-member,
root-admitted device for every epoch blob (`device_has_epoch`).
Restoring before any rotation therefore does not prove the second
gate. This endpoint is additive; it does not change version, blob or
conflict handling.

**Confirmed restore after a legitimate server backup.** A signed checkpoint
lower than a device's pin is no longer a dead end and no longer a silent
rewind. `check_history` returns the typed `SyncError::RestoreRequired`
notice (code, old sequence, new sequence) before a single remote version is
applied; nothing is written on refusal. Hosts show "The sync server's
history is older than this device has seen. If you restored the server from
a backup, confirm to continue." and say that a malicious rollback needs the
same confirmation. Confirmation is an explicit action (desktop/web Settings
→ Sync, MCP `confirm_sync_restore` with `confirm=true`, CLI
`--confirm-restore true`). `confirm_restore` verifies the offered checkpoints
again, records a `RestoreDecision` with both sequences in sync state, and
re-bases the pin; the next round rewinds the local view against the restored
heads and pushes this device's newer versions back. No local note byte is
written or deleted by the refusal or the confirmation. Withholding checkpoints
is still only detectable, not prevented.

### 4.12 Recovery passphrase: words or passphrase

`pkm-mesh/src/passphrase.rs`, December 24, 2026. The 24 words alone derive
every key of the vault. If the user sets a passphrase, it opens the same vault
by itself, through a box on the sync server that holds the words:

1. `GET /v1/recover/salt` gives the server's salt: 32 random bytes, public, the
   same for all its vaults, because a new device knows nothing but the
   passphrase.
2. `slow = Argon2id(passphrase without spaces at its ends, salt)`, m = 64 MiB,
   t = 3, p = 1, 64 bytes.
3. `shown = SHA-256(L || "\0show\0" || slow)` and
   `open = SHA-256(L || "\0open\0" || slow)`, with
   `L = "frostflake passphrase box 1"`. Neither half gives the other.
4. The box is `nonce(24) || XChaCha20-Poly1305(open, nonce, AAD = L, entropy(32))`,
   72 bytes, and is sent with the claim (`/v1/setup`).
5. The server keeps `SHA-256(shown)` and the box, in the same transaction as the
   vault. `POST /v1/recover/passphrase {shown}` returns the box or a plain
   not-found; tries are limited per address and minute, as for setup codes.
6. The new device opens the box, has the words, and restores as with typed
   words (4.11). The server admits it only by the owner's signature.

**What this gives up.** With the words alone nobody can guess. A passphrase can
be guessed by a malicious or stolen server, offline, at one Argon2id run per
guess; one salt per server lets one run test all its vaults. So the passphrase
must have at least 16 characters (`PassphraseKey::seal` makes no box for a
shorter one, whatever the screen allows), the screen suggests five random words and says
who could use it, and it stays optional. Online, the rate limit makes guessing
useless. `shown` alone, taken from a log or a proxy, gets the box and not what
opens it.

**Edges.** Two vaults on one server cannot have the same passphrase: the second
claim is refused before it uses the setup code, which tells its owner that some
vault there uses that passphrase; claiming needs a setup code. The words always
work, also when the server lost the box. A group of devices without a server has
no place for the box, so there a kit has words only. A server without these
endpoints refuses a claim with a passphrase before anything is created. There is
no change or removal of a passphrase yet.

**Vaults from before** keep working: their keys come from the words and the
passphrase together, so both are needed there, and no box exists for them.

Tests: `pkm-mesh` `passphrase` and `key_vectors`, `pkm-sync-server`
`tests/pairing.rs`, `pkm-sync-native` `tests/setup.rs` (each way alone opens the
vault, an old kit needs both, a wrong one is refused), `web_server_setup.mjs`
and `desktop_server_setup.mjs` in the apps.

### 4.13 The mailbox on the user's own server (`pkm-mesh/src/mailbox/`)

What it is for: [p2p.md](p2p.md#the-users-own-server-as-a-mailbox-december-29).
`H` is SHA-256, integers are big endian, `create` is the id of the group's create
operation (4.6). Texts in quotes end in a zero byte.

1. **Box.** `box = H("frostflake mailbox box 1" || create)`. A former member can
   compute it; it opens nothing.
2. **Login.** The server gives a random 32-byte challenge, good once and for one
   minute. The device signs `"frostflake mailbox login 1" || box || challenge ||
   host` with its device key. `host` is the server's name and port as the device
   dials it (the port left out where it is the usual one), so a server cannot pass
   the challenge of another one on, also not one on another port of that machine. The answer is a
   random token, in memory on both sides, for ten minutes. Every request checks
   again that the device is on the box's list.
3. **Key list.** A random 32-byte `K` and 16-byte epoch id. For each member the
   wrap is `eph(32) || nonce(24) || XChaCha20-Poly1305(w, nonce, K)`, with
   `w = H("frostflake mailbox wrap 1" || X25519(eph, member) || eph || member ||
   box || epoch)` and the label, box and epoch as AAD. `member` is the X25519 form
   of the member's Ed25519 key, so a device that was never here can be sealed for
   from the membership alone. A shared secret of zeros is refused.
   The maker signs `"frostflake mailbox keys 1" || box || number || epoch ||
   recipients and wraps || sealed membership operations`.
   A reader opens its wrap, applies the operations (each verifies by itself), and
   only then asks whether the maker is a member. It *writes* under a list only
   when the maker is a member, the recipients are its members, the operations are
   its own, and the number is not below the highest it has seen. Else it makes
   the next list: with a new `K` if someone left, with the same one if someone
   came. The server takes it only as the successor of the number it holds.
   A list goes out only while the members are still those it names, asked directly
   before it is sent, and a removal waits until a list that is on its way has ended
   (at most 10 seconds, then it says that sync is busy and removes nothing). So no
   list from this device can let a device in again that it has removed. Sealed
   operations over 1 MiB are an error: the box is then not used.
4. **Sealed objects.** `nonce(24) || XChaCha20-Poly1305(H("frostflake mailbox seal
   1" || K), nonce, padded, AAD)`. AAD: `"frostflake mailbox object 1" || box ||
   epoch || kind || name || piece || pieces`. Padding is that of 4.2.
5. **Notes and labels** carry the device key that made them and its signature over
   the same AAD and the content. They count only if that device is a member; a
   note also only under the name of its own device.
6. **Parcels.** The content is a list of log entries in the encoding of a session.
   Its name is `H("frostflake mailbox name 1" || K || H(content))`, so
   an upload that was cut goes on where it stopped, and nobody without `K` can
   test a guess of the content. The reader checks the name against what it opened.
   The label says which log positions are in it. It counts only after a device
   compared it with the entries, those it holds itself included: a removed member
   that a device has not heard of yet could name what is not there, and so hide what
   somebody lacks. A parcel with a false label is deleted. Entries are then checked
   as a peer's are (4.6).

**One key for two uses.** The device key signs (Ed25519) and, in its Montgomery
form, opens wraps (X25519). That is what libsodium's conversion does and is
proven for this kind of box (E. Thormarker, *On using the same key pair for
Ed25519 and an X25519 based KEM*, 2021). Signatures are over labelled messages,
and wraps use the label above.

**Checked against the rest of this file.** 4.6: entries, operations and cutoffs
are unchanged. 4.7: membership is applied before any entry is read, and nothing
is sent for a member this device knows was removed. 4.3 and issue 1: the server
cannot add a recipient, because the list is signed and compared with the
membership. 4.10: a rolled-back server is noticed by the numbers of the key list
and of the box. Issue 9: `verify_strict` everywhere.

**Left over.** A removed device that kept `K` and got old bytes from the server
reads what was sealed before its removal; it was a member then. There is no
forward secrecy for bytes the server kept: who gets a device key later opens the
wraps for it. A server that holds parcels back while it serves everything else is
seen only as a device that does not catch up.

### 4.14 Guests (`pkm-mesh/src/guest.rs`)
A private session ([private-session.md](private-session.md)) is a guest: not a
member, with a key of its own.
- **Meeting** is 4.5 with the guest showing the code on the project's relay. The
  guest's first message says that it is a guest, inside the tagged body, so a
  member never takes a guest for a new device or the other way round. It gets a
  pass (the id of the `Create` op, the grant, the members' public keys and
  names) instead of an `Add`, the server key and the relay's token.
- **Grant**: Ed25519 by a member over `"pkm-mesh guest grant 1\0" || create_op_id
  || guest || name || issued || expires || read_only || granter`. It counts for
  24 hours at most and while its granter is a member.
- **End**: Ed25519 over `"pkm-mesh guest end 1\0" || create_op_id || guest`, by
  the guest, by the granter or by anybody who is or was a member. It always wins
  and is remembered for 24 hours after the grant would have been over.
- **Connections** go over the relay with TLS 1.3 as in 4.7. Both sides prove their
  keys over the exported keying material under `"pkm-mesh guest session 1\0"`,
  so neither proof is of use for a member's session. The member looks at the
  grant again before each answer and each write.
- Grants and ends travel between members after the history of a session. A member
  that does not know a grant takes it from the guest and checks the signature.

### 4.15 Links (`pkm-mesh/src/link.rs`)
A [link](links.md) lets somebody become a guest (4.14) without a code.
- **Secret and address.** The secret gives an Ed25519 key:
  `SHA-256("pkm-mesh link key 1\0" || secret)`. The link's record holds only its
  public half, the **id**. The address is the secret, up to four device keys and a
  checksum against lost letters, in base64url behind the `#`. Whoever has the
  secret cannot get the device key from it, nor the secret of another link.
- **Record**: Ed25519 by a member over `"pkm-mesh link 1\0" || create_op_id ||` id,
  title, scope, times, read only, protection, commitment to the verifier, salt and
  maker. It counts for 30 days at most and while its maker is a member. The scope
  is a list of version ids. An end is that of 4.14 with the link's id in place of
  a guest's.
- **Knock**: on the connection of 4.14, guest and device prove their keys, and
  the guest the link's key, over `"pkm-mesh link knock 1\0"`, the exported keying
  material, the other side's challenge, the link's id and both keys. So a proof is
  of no use on another connection or at another device. Until somebody is let
  in, a device says only what the protection asks.
- **Password**: SPAKE2 as in 4.5, with the verifier as its password and the
  connection's keying material bound in. Each side learns of one try only whether
  it was right. The device counts the try and saves the count before it sends its
  half, so a try that is broken off counts as well. At 20 the link is locked for
  new guests on that device. The right password takes back only its own count.
- **Confirm**: the user sees 64 bits of the guest's key, as the guest does.
- **Grant**: as 4.14, with the link's id in the signed text, for 24 hours or the
  rest of the link, whichever is shorter. It counts only while the link does. The
  device looks at both before each answer and each write.

## 5. Threat model by attacker

- **Malicious or compromised sync server.**
  - It cannot read content or metadata: AEAD under a key it never receives (`docs/self-hosting.md:3-8`).
  - It cannot move a blob or record across vault, file, version, epoch or position (AAD, `envelope.rs:161-177`). It cannot alter the content mode (`protocol.rs:20-31`) or make a client write content that fails the `revision` check (`engine.rs:632`).
  - It cannot learn the pairing code from a transcript (SPAKE2).
  - It can refuse service, withhold, replay old versions, and see metadata (`docs/self-hosting.md:7-10`).
  - It can test one code guess per pairing it can intercept.
  - It can guess a recovery passphrase offline, one Argon2id run per guess (4.12). A vault without a passphrase gives it nothing to guess against.
  - **Epoch and key substitution (see 6 and 7):** fixed by the device-signed key chain (4.9). The member set is pinned at claim/pairing/restore, not adopted from the server; wrapping registrations and epoch publications carry member signatures clients verify; unsigned, wrongly signed, or non-member-signed epochs and wrapping keys are refused with typed errors. A signed monotonic checkpoint (4.10) now refuses a rolled-back, trimmed or forged-history listing; the server can still withhold service (detectable only).
  - As a mailbox for the mesh (4.13) it cannot read, invent, change or reorder; it
    can refuse, delete and hold back, and sees device keys, addresses, times and
    padded sizes. Direct sync does not depend on it.
- **Network attacker, internet (server path).**
  - Depends on the reverse proxy TLS. Clients accept `http://` URLs, and an address with no scheme defaults to `http://` (`pkm-sync-setup/src/lib.rs:377-395`, `pkm-sync-native/src/setup.rs:186-194`).
  - Over plain HTTP the bearer token is exposed, but not content, keys or the pairing code (those travel only as AEAD or SPAKE2 messages).
- **Network attacker on LAN (mesh).**
  - Passive: Noise encrypts everything.
  - Active relay: the Noise handshake is unauthenticated, but the proof binds the handshake hash and each device key, so a man in the middle fails `BadProof` (`session.rs:296-312`).
  - Pairing needs the code. Five guesses at each of the two devices at 25 secret bits: about 1 in 3.4 million (4.5). Who is near can also use up those guesses or answer under the meeting name, which stops the pairing and gives nothing away.
  - A LAN attacker can send discovery lookalikes, but a session still requires membership.
  - Before authentication a peer can announce a session message up to 4 GiB (`noise.rs:25,133`). **Fixed December 12 (`iris/crypto-preauth-cap`): the pre-proof cap is 64 KiB, 4 MiB after the proof verifies and 128 MiB once the peer is known to be a member (§7.4).**
- **Removed device.**
  - Server path: its token is revoked at once and the vault can rotate to a new epoch. Future data under the new epoch is unreadable to it (`docs/sync.md:266-300`, `store.rs:1988`). Data under epochs it holds stays readable to it, and anything it copied stays copied.
  - Mesh: there is no key to rotate. Safety comes from membership: peers refuse it, and its later entries are hidden by cutoffs (`docs/p2p.md:398-420`). Notes written by others who had not yet heard of the removal can still reach it (`docs/p2p.md:455-458`).
  - Mailbox: a new key and a new list of devices with the first member that knows; until that one reaches the server the removed device can still log in (4.13).
  - If the removed device kept the 24 words it can still derive the mesh root key and the recovery key (`docs/sync.md:565-571`).
- **Guest (private session), and who takes its tab or key.** Reads what syncs and changes it, unless only reading was allowed, until its end or time. It cannot add, approve or remove devices, change what syncs or an assistant's connections, or get any key of a member. A member that has not heard of its end answers until the grant is over ([private-session.md](private-session.md)).
- **Who has a link, and who finds one.** With protection "anybody": everything the link gives until it ends. With a password: 20 online tries per device, nothing to guess offline, and the power to lock the link. With "I allow each": a question to the user. For a link to some notes the device answers as if only those files were there. Never a member's key, a membership, another link or more time ([links.md](links.md#threat-model)).
- **Stolen locked device.** Not addressed beyond OS keyring or Keystore use and file modes. Vault files and the mesh log are plaintext. Full-disk encryption is outside the code.
- **Stolen unlocked device or compromised host.** Everything is exposed: tokens, keys, plaintext. Documented as out of scope for the server host endpoint (`docs/sync.md:148-151`).
- **Lost recovery words.**
  - If all devices still work, nothing is lost.
  - If every device is lost, the vault is unrecoverable by design (`docs/sync.md:249-251`).
  - If the words leak, an attacker can derive the root key, the server initial-epoch key and the recovery wrapping key. It then needs a server token to fetch ciphertext (`docs/sync.md:552-554`).

## 6. Review checklist (preliminary observations)

1. **Nonce uniqueness.**
   Random 192-bit XChaCha nonce per seal in every place found: `envelope.rs:210`, `wrapping.rs:82` (plus a fresh ephemeral key per wrap), `pairing/envelope.rs:83`. Collision risk is negligible.
   The Noise nonces are managed by snow (counter), not examined.
   Observation, unverified: no counter or nonce-reuse test beyond "same data gives different blobs" (`envelope.rs:306-310`).
2. **AAD and context binding.**
   Sync: strong (4.2). The `parent`, `group`, the `Chunks` list and the chunk total are not in the AAD, so the server could drop trailing chunks or swap the parent link. Mitigations seen: the blob list length must match the blobs fetched, each blob is checked by hash, and the plaintext is checked against `metadata.revision` (`protocol.rs:332-360`, `engine.rs:632`). This catches truncation of file content. Other tampering (parent or group) is unclear.
   Wrap: AAD has the epoch only. Recipient and ephemeral key are bound through the key hash (`wrapping.rs:233-250`). The wrap does not bind a vault id or a device id. Observation, unverified: a wrap for epoch E of vault A decrypts under the same device key in vault B if the same epoch id and device key were reused (the epoch id is random, so unlikely).
   Pairing envelope: AAD has the binding (the slot hash for the server path).
3. **KDF domain separation.**
   Labels: `pkm-mesh root key 1`, `pkm-sync server content key 1`, `pkm-sync recovery wrap key 1`, `pkm-sync/wrap/v1`, `pkm-pairing envelope key 1`, `pkm-mesh session 1`, `pkm-mesh membership 1`, `pkm-mesh entry 1`, `pkm-mesh version 1`, `pkm-mesh discovery v1`, `pkm-sync/v2` (AAD).
   They are all distinct. The root key uses a different construction than the other two seed-derived keys (`SHA-256(label||seed)` against HMAC extract/expand). This is distinct by label, but inconsistent (`membership.rs:147-153`, `keys.rs:10-35`).
   The PAKE `shared` key is used directly as an HMAC key for tags and, separately, as an HMAC key for the envelope key derivation (`pake.rs:221`, `envelope.rs:67`). Messages differ by prefix, so there is no practical collision. Observation, unverified.
4. **HKDF versus hand-rolled.**
   No HKDF is used directly. `keys.rs:11-12` calls its construction "HKDF-like" and does a single-block HMAC extract then expand, which matches HKDF with a one-byte counter. The extract salt is the label and the expand info is the label plus `\0\x01`.
   The epoch wrap key is `SHA-256(label||shared||eph||recipient||epoch)` (`wrapping.rs:239-250`). This is a hash of a DH output with context, acceptable but not HKDF.
   `docs/sync.md:311` says "HKDF-SHA-256 with a distinct info label". That is a documentation mismatch with the code. `docs/web-server-mode.md:336` also plans HKDF for an index key (not found in code).
5. **Randomness source.**
   `getrandom::fill` (OS) everywhere found. SPAKE2 uses `SystemRng`, a wrapper over `getrandom` (`pake.rs:55-72`).
   Many call sites `expect("the system random generator works")` and so panic on failure (`pake.rs:44,66`, `membership.rs:77,125`, `session.rs:253`, `discovery.rs:275`). Observation, unverified: an unavailable RNG aborts rather than returns an error. The pause jitter ignores errors (`running.rs:388`), harmless.
   Pairing codes are rejection-sampled, with no modulo bias (`pake.rs:41-51`).
6. **Constant-time comparison.**
   PAKE tags use `Mac::verify_slice` (constant time) (`pake.rs:234`). Server tokens are looked up by SHA-256 digest in SQLite (`store.rs:1333-1337`), so a timing signal of the digest comparison does not reveal the token. The joiner secret compares digests with `!=` (`store.rs:853`), which has the same property. Discovery tags are compared with `==` on a non-secret value (`discovery.rs:253`). `constant_time_eq` is hand-written in `pkm-mcp` (`http.rs:152-160`) rather than using `subtle`.
7. **Secret zeroization.**
   Only `VaultKey` zeroes on drop, with a plain `fill(0)` the compiler may elide (`envelope.rs:72-77`, comment admits it). No `zeroize` use. `WrappingKey`, `DeviceKey` (inside ed25519-dalek, which has its own zeroize behaviour: unclear), `RootKey`, `Pake.shared` (a `Vec<u8>`), `PairingSecrets` (token and key), the recovery `Mnemonic` and `rotation.json` hex strings are not zeroed. `WrappingKey` is `Clone` and exposes `to_hex` (`wrapping.rs:16-39`). The web code zeroes plaintext buffers in a `finally` (`server-keys.ts:118-125`).
8. **Downgrade and replay protection.**
   - Mesh: the merge algorithm is a version number checked at `Hello` and a mismatch is refused (`session.rs:96-105`). Noise pattern and session version are fixed (no negotiation). Replay of old session messages is prevented by the fresh challenges and binding.
   - Server: sealed objects are bound to epoch and version. There is no per-device signature or hash chain on the server's history. The server can serve old valid versions, serve a shorter history (the `rewound` flag is set by the server and the client rebuilds from heads, `engine.rs:455-465`) or omit versions. Observation, unverified: the server can roll a vault back to a consistent older state without a client-detectable error.
   - Epoch list: the client no longer trusts `GET /epochs` content (4.9): every publication is verified against the pinned member set (signature, wraps digest, membership), the walk follows signed parent links, and a persisted device refuses a served list whose head rolled back below its pinned head. A fresh/reset device still cannot distinguish a legitimate restore from a rollback (issue 18).
   - The mesh `merge` field is fixed at 5 and there is no cryptographic version negotiation.
9. **Forward secrecy and post-compromise.**
   - Noise NN gives forward secrecy for LAN transport (ephemeral-ephemeral DH). The iroh path uses TLS 1.3 (not examined further).
   - Server path: epoch rotation gives post-compromise security for new writes after a removal, but only if rotation runs. `rotation_due` signals it (`store.rs:1988`, `docs/sync.md:483-487`). Old epoch keys are retained so history stays readable. The epoch-0 key is deterministic from the words, so it cannot be changed without re-keying the vault with a new kit.
   - Mesh: no key to rotate (4.6). A removed device keeps its copy. Removal depends on peers learning the removal op.
   - Epoch wraps use an ephemeral sender key, so a later compromise of a sender does not expose past wraps. A compromise of the recipient's long-term wrapping key exposes every wrap ever sent to it (static key, no ratchet).
10. **Length and size limits on untrusted input.**
    - Server: JSON limit 1 MiB, blob limit 4 MiB, pairing body 8 KiB, 16 pairing messages, wraps 8 KiB each (`api.rs:40`, `envelope.rs:20`, `store.rs:769,1020-1035`).
    - Mesh: `Reader::count` caps a count by remaining bytes (`store.rs:178-182`).
    - Mesh: `Reader::hashes` and `have` sets are built from counts up to the buffer length. Observation, unverified: allocation is bounded by the message length.
    - Mesh: the pre-authentication session message cap is 64 KiB until the peer's proof verifies, then 4 MiB until both sides said that the other is a member, then 128 MiB (`PRE_AUTH_CAP`/`ROSTER_CAP`/`AUTH_CAP` in `pkm-pairing/src/conn.rs`; both transports enforce it in `recv`, the session raises it via `Conn::proved` after `verify_strict` and `Conn::authenticate` after the verdicts). Fixed December 12 (§7.4); before that the bound was 4 GiB on both transports, iroh pre-allocating the announced length. The read and write timeouts are 60 s per step.
    - Wrap length 104 to 136 bytes (`wrapping.rs:108`). Device names at most 64 bytes without control characters (`pake.rs:30-37`).
11. **Error messages leaking secrets.**
    Error enums are plain (`WrongCode`, `Invalid`). `PairingSecrets`, `WrappingKey`, `Pake` and `KitDraft` have no `Debug` or `Display` (`pairing/envelope.rs:20-27`, `wrapping.rs:15-17`, `setup.rs:60-63`). `VaultKey` prints `VaultKey(..)` (`envelope.rs:66-70`). `HttpRequest`'s `Debug` redacts the `authorization` and `x-pairing-secret` headers (`pkm-sync-setup/src/lib.rs:73-86`). Tests assert the wrong code is absent from `Debug` output (`pake.rs:307-319`, `lib.rs:1199-1215`).
    `MemberKey` and `DeviceKey` print the public key prefix only (`membership.rs:53-57,68-72`).
    `WrappingKey::unwrap` returns one error text for wrong device, wrong epoch and damaged data (`wrapping.rs:119-122`). That is good for an oracle, though the text differs from "invalid wrap" at other points. Observation, unverified.
12. **Logging of secrets.**
    Documented as never logged (`setup.rs:4-7`, `docs/p2p.md:728-730`). The mesh logs full public device keys (`running.rs:366-371`), which is public information. `pkm-sync-native/setup.rs:6` states no code, token or key is logged. I did not grep every `eprintln!` or `log` call. Observation, unverified.

### Break-it results (December 11, `iris/crypto-review`)

Each task item maps to a checklist number. **Fixed** means a small local change landed with a test that failed before it (red) and passes after (green); the red runs are in the branch history. **Proposal** means the break was confirmed by reading/tests but the fix is a protocol change and was not implemented.

- **(a) Malicious server substitutes an epoch key / fakes a device — checklist 2, 8; §7.1. Proposal, high.** Confirmed by construction: `wrap_for` is an anonymous ephemeral-static box (`wrapping.rs:63-100`), recipient public keys come from `GET .../devices/wrapping-keys` (`rotation.rs` `wraps()`), current epoch is the last server-ordered entry with a wrap (`keyring_from_epochs`), and `publish_epoch_inner` only checks coverage against the server's own active-device list. A server that registers its own wrapping key for a fake device, or publishes a fresh epoch wrapping a key it chose to every real public key it knows, produces wraps every honest client accepts. Nothing to unit-test cheaply: the hole is the absence of sender authentication. Fix proposal (not implemented): sign each epoch publication (epoch id, parent, wrap list digest) with each device key and pin the device-key set out-of-band at pairing; clients accept a new canonical epoch only with a valid signature from a known member, and `register_wrapping` changes require the device's own signature over its new public key.
- **(b) B3 removal cascade — checklist 8; §7.2. FIXED on `iris/mesh-b3`
  (availability/integrity).** `remove_stolen` now refuses atomically
  before signing when the caller is not a member (`MembershipError::
  NotAMember`) or the admitted-by cascade would include the caller
  (`MembershipError::WouldRemoveSelf`); `Device::remove` refuses itself
  the same way, and the `pkm-mesh remove` CLI exits non-zero with no
  "removed" line on a refusal. Red first at `68df9aeb` (compile failure
  naming the missing `MembershipError`, exit 101), green after
  `d2fff365`/`ea868121`/`97157907`: tests
  `probe_seven_sequential_removal_cannot_destroy_the_mesh`,
  `a_stale_view_cascade_that_would_remove_the_caller_is_refused_without_signing`,
  `a_member_cannot_remove_itself_through_a_cascade`, plus a real-process
  loopback CLI probe (stale gamma refused exit 1, delivered gamma
  refused exit 1, alpha/beta still sync). See §7.2/§7.3 and
  `docs/p2p.md` "Removal: delivery and self-protection".
- **(c) 4 GiB pre-auth announcement — checklist 10; §7.4. FIXED on `iris/crypto-preauth-cap` (December 12).** Both transports now enforce a session-phase-aware cap: `PRE_AUTH_CAP` (64 KiB) until the peer's proof verifies, then `AUTH_CAP` (128 MiB) via `Conn::authenticate` (`pkm-pairing/src/conn.rs`; `session.rs` calls it only after `verify_strict` of the proof succeeds). The old single 4 GiB bound is gone on both Noise (`noise.rs` field `cap`) and iroh (`lib.rs` field `cap`); iroh also no longer pre-allocates `vec![0u8; length]` — its buffer grows only as bytes arrive. Tests (red first at `174762ef`/`19143113`, green at `ee2e67b3`): `a_message_above_the_preauth_cap_is_refused_before_buffering` (Noise; red was `WouldBlock` vs `InvalidData` — the old code waited for the body), `a_preauth_announcement_above_the_cap_is_refused_without_waiting_for_the_body` (iroh; red was a 5 s timeout waiting for the body), and the post-auth halves `a_message_above_the_preauth_cap_is_accepted_after_authentication` on both transports (the same 2 MiB message accepted whole after `authenticate`). The existing `an_oversized_announcement_is_refused_before_buffering` now announces `AUTH_CAP + 1`. Post-auth 128 MiB (not "a few MiB above the round") because `MAX_HISTORY_CHUNK` (4 MiB of entry *content*) is not a wire bound: one oversized entry always moves whole, and a round's wire size adds per-entry framing plus the frontier echo, so the wire cap must sit above the largest legitimate round — 128 MiB leaves wide headroom over the 20 MiB harness attachments while staying 32x below the old bound. The `noise_framing` fuzz mirror tracks both caps.
- **(d) Bearer token over plain HTTP — checklist 8; §7.5. Fixed, high.** `clean_base` in both `pkm-sync-setup` and `pkm-sync-native` now refuses plain HTTP except loopback (`127.0.0.0/8`, `localhost`, `[::1]`); `SyncConfig::load` refuses off-loopback `http://` settings files the same way. Tests: `plain_http_off_loopback_is_refused_in_setup` (all five constructors) and `plain_http_off_loopback_is_refused` (settings file). Red proof: with the fix reverted, the settings test fails at the first off-loopback case (`Option::unwrap()` on `None` — load unexpectedly succeeded), exit 101; with the fix, green. Note: the server-supplied `join_url` in a pairing offer is not re-validated (it comes from the server the user already chose); typed/bare addresses and links are gated at construction.
- **(e) Server rollback/replay of old valid versions — checklist 8; §7.18. Fixed end to end on `iris/checkpoint-wiring` (see 4.10).** Confirmed by reading `engine.rs`: a fresh device starts from `heads`; an existing device replays from `checkpoint`; a server that drops history triggers the `rewound` path, which rebuilt from heads and re-pushed local bytes as edits of the older heads. The device-signed checkpoint now gates every pull on all hosts before any version is applied, and each accepted push is attested. Wire-level tests: `history_checkpoints.rs` (rollback, trim, replay, honest round trip). Withholding service remains detectable only.
- **(f) SPAKE2 pairing misuse — checklist 3, 5, 6. Holds (written proof), low residual.** Guess limits: server mailbox caps a slot at 2 "new" frames and cancels on the second (`store.rs` slot logic); mesh accepts exactly one connection. Reuse: `PakeJoiner`/`PakeHost` are one-shot (`state.take()`), codes are rejection-sampled without modulo bias, and the transcript test proves a wrong code fails at the HMAC tag without leaking either code. Channel binding: mesh binds the Noise handshake hash, server binds `SHA-256("pkm-sync pairing slot " + slot)` — both are included in every tag and in the envelope AAD, so a proof/envelope replayed across connections or slots fails. Residual risk is the documented ~20-bit code with one online guess per window; no code change proposed.
- **(g) Nonce reuse — checklist 1. Holds (written proof + existing test), low.** Every XChaCha20-Poly1305 seal (sync envelope, epoch wrap, pairing envelope) draws a fresh 24-byte nonce and, for wraps, a fresh ephemeral key from `getrandom`; reuse would need an OS-RNG failure, which surfaces as an error (`EnvelopeError::Random`) rather than a reused nonce. Existing test: equal plaintexts seal to different blobs (`envelope.rs` tests). Noise nonces are snow-managed counters; not re-audited here.
- **(h) Secrets in logs/errors — checklist 11, 12. Holds with one fix (below), low.** `HttpRequest`/`Credentials`/`SetupResult`/`Next` Debug-formats redact tokens and keys (existing marker-secret tests still pass); `PairingSecrets`, `WrappingKey`, `WrappingKey::generate` secrets have no `Debug`/`Display`; setup errors are plain codes. One gap fixed under §7.12: `rotation.json` (epoch key hex) is now written 0600 like `wrapping.key` (test `rotation_checkpoint_is_kept_private`).

Small fixes landed on this branch: (d) HTTP loopback gate in `pkm-sync-setup`, `pkm-sync-native` setup and `SyncConfig::load`; §7.9 strict Ed25519 verification; §7.12 `rotation.json` mode 0600. Tests added: `plain_http_off_loopback_is_refused_in_setup`, `plain_http_off_loopback_is_refused`, `an_oversized_announcement_is_refused_before_buffering`, `a_malleated_membership_signature_is_refused`, `rotation_checkpoint_is_kept_private`. B3 (b) above landed later on `iris/mesh-b3` with its own red/green tests; §7.2/§7.3 below carry the FIXED status.


## 7. Known issues and open questions

All entries are observation, unverified unless stated.

1. **Epoch and wrap key substitution by the server. [Break-it (a): FIXED on `iris/crypto-keychain` (see 4.9).]**
   `wrap_for` is an anonymous ephemeral-static box with no sender authentication (`wrapping.rs:63-100`). Device wrapping public keys come from the server (`rotation.rs` `wraps()`, `store.rs:528` `wrapping_keys`). The client picks the current epoch from the server-ordered list (`wrapping.rs` `keyring_from_epochs`). `publish_epoch_inner` (`store.rs:1000`) checks only that wraps cover the server's own active-device set, that `parent` is canonical, and size/uniqueness — not who created them.
   A malicious server could register its own wrapping key for a fake device (rotation would then wrap the new epoch key to it), or publish a fresh epoch wrapping a key it chose to every real public key it knows. Every honest client accepts both: there is no signature, fingerprint, or pinned-key check to fail.
   **Fix as implemented:** every server-path device has a long-term Ed25519 signing key; the vault owner key derives from the recovery kit. Membership is a signed op log (Create/Add/Remove) pinned at claim, SPAKE2 pairing (root public sealed in the envelope), or kit restore, and only evolves by verified member/root ops. `register_wrapping` carries the device's own signature; epoch publications are signed over (epoch, parent, canonical wraps digest, publisher) and `GET /epochs` serves the full published wrap list so clients recompute the digest. Clients refuse unsigned (`unsigned_epoch`, `unsigned_wrapping_key`), wrongly signed (`bad_epoch_signature`, `bad_wrapping_signature`, `bad_chain_signature`), non-member-signed (`epoch_signer_not_member`, `chain_unknown_signer`), digest-mismatched (`wraps_digest_mismatch`), non-genesis (`chain_genesis_mismatch`), truncated-chain (`chain_rollback`) and rolled-back (`epoch_rollback`) material with typed `SyncError::Untrusted(code)` errors. Tests: `keychain_attacks.rs` drives a malicious server through all five attacks (fake wrapping key for a fake device, server-chosen epoch key, replayed epoch, dropped signature, removed-device signing) plus honest setup/pair/rotate/remove/restore flows. No compatibility paths remain: unsigned epochs/registrations, chain-less vaults, unchained pairing entry points and the server CLI `create-vault`/`add-device` commands are deleted.
   Sessions addendum: a rotation publication may additionally wrap active web sessions (not members, cannot publish); the member's signature covers the whole wrap list, sessions register their wrapping key under their own signature, and the server accepts extra wraps only for active session rows. Everything else about publication coverage is unchanged.
   Residual limits (honest): (i) a fresh or reset device cannot distinguish a legitimate restore from a server rollback through the chain and epoch head alone — the signed history checkpoint (4.10) adds a member-signed high-water rule for the version listing; (ii) the server can still withhold service, and withholding checkpoints altogether leaves a fresh device without a signed claim to compare against — detectable only, not prevented; (iii) trust bootstrap rests on the SPAKE2 code/member approval at pairing and on the recovery kit at restore — a member device that is itself compromised can sign Adds; (iv) web sessions verify epochs for their lease but are not members and cannot publish or take part in membership; (v) a removed device keeps every epoch key it ever held — rotation away stops future reads, it does not unread history.
2. **Mesh bug B3 (`docs/bugs/2026-12-11-sync.md:127-170`), sequential mutual removal cascade. [Break-it (b): FIXED on `iris/mesh-b3`.]**
   Reported by Iris and not fixed. After alpha removes gamma, gamma (which has not received the removal) runs `pkm-mesh remove --device <alpha>`. The CLI calls `Device::remove_stolen` (`pkm-mesh-native/src/bin/pkm-mesh.rs:209-215`).
   `remove_stolen` removes the target and every device `admitted_by(target)` computed from the caller's local roster (`lib.rs:1039-1046,1062-1075`). Nothing excludes the caller from that list.
   The report states that all three devices ended up removed (`removed 3 device(s)`) and that no one could add anyone (`NotAMember`) until the recovery kit restored the mesh.
   Code reading is consistent with this: `admitted_by` skips only the target. `remove` is a loop of `self.remove(...)?` with no pre-check and no rollback, so a partial mutation is possible.
   I did not run the probe. The regression test `a_removed_device_cannot_remove_back_and_a_member_can_readd_it` covers only the case where the removal was already delivered (`crates/pkm-mesh/tests/membership.rs`).
   Open design question named in the report: refuse the cascade when the caller is not a member of the merged view, exclude the caller from the cascade, or deliver the removal op even on refused sessions.
   Security relevance: a removed-but-uninformed device can, through a CLI path, damage the membership of the honest devices. This is an availability and integrity bug, not a confidentiality break. The kit can repair it.
   **Fix (`iris/mesh-b3`, red `68df9aeb` → green `d2fff365`/`ea868121`/`97157907`):** all three were implemented together. `remove_stolen` refuses atomically before signing (`MembershipError::NotAMember` / `WouldRemoveSelf`), `remove` refuses the caller itself, the CLI exits non-zero with no "removed" line, delivery on refused sessions is pinned by test (§7.3), and a removed device shows itself as removed (`DeviceStatus::RemovedSelf`). Genuine-theft cascade semantics are unchanged. Residual: a removed device that never meets any member cannot learn of its removal — but its stale-view cascade is refused by the self-check, so it cannot damage the mesh; after the kit re-adds it, its old signed removals (none, since signing is refused) cannot resurrect. Concurrent mutual removal (both remove before syncing) still removes both by design; the kit restores the owner.
3. **Removal op delivery on refused sessions. [FIXED — pinned by test on `iris/mesh-b3`.]**
   `session::run` exchanges roster ops before the verdict (`session.rs:314-346`), so a removed device normally receives its removal.
   B3 reports that a refused session may not deliver the op in practice. I could not confirm this from the code: `receive` is applied before `is_member`, and the failure path mentioned in the report is not visible. Unclear.
   **Resolution:** the code reading was correct — both `connect` and `session::run` deliver the signed ops (via `receive`) before the verdict, and the new tests pin it: `a_refused_session_delivers_the_removal_op` (in-process `connect`: ops learned, `NotMember` verdict, removed device cannot remove anyone) and the wire-session test `a_removed_device_learns_of_its_removal_and_receives_nothing` (both initiator directions), plus the state test `a_removed_device_shows_itself_as_removed_after_a_refused_session` and a real-process loopback probe where gamma shows "removed (this device)" after a refused `serve`/`sync`. The B3 probes' non-delivery was an artifact of the CLI cascade succeeding on the stale view before any session ran; with §7.2's self-check that path is refused even without delivery. A removed device that learns of its removal shows itself as removed and its membership actions refuse.
4. **Pre-authentication allocation. [Break-it (c): FIXED on `iris/crypto-preauth-cap`, December 12.]**
   Was: `NoiseConn::recv` refused only a declared length above 4 GiB, and iroh pre-allocated `vec![0u8; length]` up to the same bound, so a peer that completed only the unauthenticated NN handshake (or a QUIC connect) could force up to 4 GiB of buffering before `Hello`/`Proof`. Now both transports carry a phase cap (`cap` field): `PRE_AUTH_CAP` = 64 KiB from connect until the session calls `Conn::authenticate` after the peer's proof verifies (`verify_strict` in `session.rs`), then `AUTH_CAP` = 128 MiB. A pre-proof announcement above 64 KiB is refused at the header without buffering the body (Noise test: only the header is sent and refusal is `InvalidData`, not a wait; iroh test: same, with no allocation proportional to the announced length — the iroh buffer now grows chunk-by-chunk as bytes arrive). The same 2 MiB message is accepted whole after `authenticate` on both transports, and a single oversized history entry (the one-entry-always-moves round) still transfers: the post-auth cap is sized above the largest legitimate wire round (4 MiB content rounds plus framing/frontier, and one-entry rounds larger than the chunk), 32x below the old bound. The `noise_framing` fuzz mirror was updated with both caps.
5. **Plain HTTP accepted for the server. [Break-it (d): FIXED.]**
   Was: the client treated a bare host as `http://` and accepted `http://` for any host, including bearer tokens. Now `clean_base` in `pkm-sync-setup` and `pkm-sync-native` (`setup.rs`) refuses plain HTTP except loopback (`127.0.0.0/8`, `localhost`, `[::1]`), and `SyncConfig::load` refuses off-loopback `http://` settings files. Tests: `plain_http_off_loopback_is_refused_in_setup`, `plain_http_off_loopback_is_refused` (red before: off-loopback load succeeded; green after).
6. **Docs versus code.**
   - `docs/sync.md:311` says HKDF-SHA-256 for wraps. The code uses a plain SHA-256 of a labelled concatenation (`wrapping.rs:239-250`).
   - `docs/sync.md:260-262` describes an optional Argon2id passphrase lock for the web key. I found no Argon2 in the repository (no crate, no JS), so this looks unbuilt.
   - `docs/p2p.md:329-334` describes the discovery tag privacy as hourly rotation. The tag is not keyed (`discovery.rs:223-229`).
7. **Recovery kit has no passphrase in practice. [CMR-04 CLOSED on `iris/cmr04-restore`.]** An optional passphrase is now part of the kit itself, off by default. When set, every kit key derives from Argon2id over the passphrase with the words seed as a domain-separated salt (m=64 MiB, t=3, p=1, 64-byte output; `Argon2Params::for_test()` lowers only the memory/pass count in tests). A kit made with a passphrase cannot be restored from the words alone, and a wrong or missing passphrase derives different keys; a kit without one is byte-for-byte unchanged, with no migration or compatibility shim. The kit file still holds only the words in plaintext at mode 0600; the passphrase must be kept separately by the user. See 4.11. **Changed December 24, 2026:** new vaults open with the words alone or the passphrase alone (4.12); kits made this way before keep needing both.
8. **One key for several protocols.** The Ed25519 device key signs membership ops, log entries and session proofs, and also acts as the iroh TLS identity (`pkm-mesh-iroh/src/lib.rs:1-20`). The comment claims domain separation. I did not verify iroh's signed prefixes.
9. **Ed25519 verification is non-strict. [Break-it: FIXED — now strict.]**
   Membership ops, log entries and session proofs now use `verify_strict` instead of `verify` (`membership.rs`, `lib.rs`, `session.rs`). Test: `a_malleated_membership_signature_is_refused` — an `s + L` malleation of a real removal op is refused with `BadSignature` while the honest op is accepted. Note: ed25519-dalek 2 already rejected non-canonical `s` in plain `verify` for the tested vector, so the practical gain is strict small-order/weak-key rejection; the test pins both.
10. **Shared symmetric key on the server path means no authorship.** Any device, or a removed device that kept an epoch key it was never rotated away from, can produce valid ciphertext for that epoch. `Metadata.device` is self-asserted. The server could also pass such forged objects on. This is a design property and not stated as a goal in the docs read.
11. **Mesh log has no encryption at rest.** A 8-byte SHA-256 prefix guards crash tears only. Tamper resistance comes from signatures, which `receive` verifies on open (`store.rs:60-90`, `lib.rs:1115-1130`).
12. **Rotation checkpoint stores the epoch key in plaintext. [Break-it: mode FIXED.]** `rotation.json` holds `key_hex`; it is now chmodded 0600 after the durable write, exactly like `wrapping.key` (`save_rotation` in `pkm-sync-native/src/lib.rs`). Test: `rotation_checkpoint_is_kept_private`. Confidentiality still rests on the 0700 state folder plus this mode; the key itself is necessarily plaintext at rest during a rotation.
13. **SPAKE2 crate.** `spake2` 0.4 is a RustCrypto crate. Its audit status and exact key derivation are unclear and were not reviewed. Both sides use the same identity strings that the mesh wire format fixes (`pake.rs:10-17`).
14. **Snow backend and features.** Which crypto backend snow uses (RustCrypto or ring) is unclear (`Cargo.lock` lists both). Not pinned in `crates/pkm-mesh-native/Cargo.toml:17`.
15. **Server unwrap error text.** `unwrap` returns "the wrap is not for this device or epoch" for any AEAD failure and "invalid wrap" for other shapes (`wrapping.rs:104-125`). Low risk.
16. **Mesh content sent to the server key holders:** the mesh pairing gift hands the server key to a joining mesh device even if the user wanted a mesh-only device (`handshake.rs`, `Gift`; the host passes `Some(key)` only when configured). Unclear when `server_key` is `Some` in the UI flow.
17. **Test runs.** The December 11 break-it review ran the targeted suites (see §6 results); the small fixes merged to `main` as `c79b518` plus rustfmt (`b94de65`) and a Clippy fix (`044d076`). Claims above marked Fixed come from those runs; everything else remains observation from reading.
18. **Server rollback and replay of old valid versions. [FIXED end to end on `iris/checkpoint-wiring` (`c2bfdaca`; primitive `544963cb`, December 12) (see 4.10); originally break-it (e), confirmed by reading, medium.]** The server path has no signed, monotonic history: `engine.rs` starts a fresh device from the server's `heads`, replays an existing device from its `checkpoint`, and on the server-set `rewound` flag rebuilds from heads and re-pushes local bytes as edits of the older heads. Every object the server serves is individually valid (AEAD-bound, revision-checked), so a consistent older snapshot is indistinguishable from a legitimately restored server. A malicious server can therefore roll every client back to an earlier vault state without an error, and can withhold or reorder versions within the bounds the head/checkpoint logic tolerates. Implemented: a device-signed checkpoint binds vault, sequence, canonical head digest and epoch; the server stores the latest per signer and serves them, and clients refuse any listing below the pinned high-water or below the newest member-signed checkpoint available to a fresh device. Typed refusals: `checkpoint_replay`, `checkpoint_conflict`, `checkpoint_signer_not_member`, `history_rollback`, `history_trimmed`, `history_mismatch`, `unsigned_checkpoint`, `bad_checkpoint_signature`, `checkpoint_vault_mismatch`. Tests: `history_checkpoint_attacks.rs` (rollback, trimmed history, superseded checkpoint, removed-device checkpoint, unsigned/forged/vault mismatch, plus honest push/pull/add/restore), plus wire-level `history_checkpoints.rs` against a real server over HTTP (rollback, trim for a fresh device, replay, honest two-device round trip), and the `DeviceHistory` guard unit tests. `iris/checkpoint-wiring` wired the same guard into native service/CLI and the web worker (ordinary and server mode): every pull checks before applying, every accepted push signs and POSTs. Withholding service remains detectable only. Backup-restore is possible only through the explicit, user-visible confirmation in 4.11.

19. **Discovery hour overflow. [Broken by fuzzing: FIXED.]** The
   `noise_framing` fuzz target fed `u64::MAX` as the hour to
   `discovery::decode`, whose `hour + 1` (beside `saturating_sub(1)`)
   panicked in debug builds ("attempt to add with overflow",
   `discovery.rs:62`). Production hours come from the system clock,
   so no real datagram could reach it today; the fix saturates
   (`saturating_add(1)`), which leaves the accepted tag set unchanged
   for every reachable hour and duplicates the current hour at the
   unreachable boundary. Regression test
   `decode_at_max_hour_does_not_overflow` failed before the fix
   (exit 101) and passes after. The four crash inputs are kept as
   corpus seeds under `fuzz/corpus/noise_framing/` (seed-crash-*).

20. **Shorter BIP39 phrases accepted as kits. [Broken by fuzzing:
   FIXED.]** The `recovery_kit` fuzz target found that a 21-word
   phrase (`abandon divorce abandon ... art`, 163 bytes) parsed
   successfully: `bip39::Mnemonic::parse` accepts 12/15/18/21/24-word
   phrases, and `RecoveryKit::from_words` did not check the count, so
   a short phrase derived a root/server/recovery key from less
   entropy than the 24 words Frostflake generates. `from_words` now
   requires exactly 24 words before parsing. Regression test
   `a_shorter_word_count_is_not_a_recovery_kit` failed before the fix
   (exit 101, "a 21-word phrase must not become a recovery kit") and
   passes after. The crash input is kept as
   `fuzz/corpus/recovery_kit/seed-crash-77b03ba7....`. No existing
   24-word kit is affected (the KAT vectors are unchanged).

## Automated checks

Added December 11, 2026 on `iris/crypto-automated` (this branch).
These checks replace part of an external audit; they do not cover
protocol design flaws that are already listed in section 7
(server epoch substitution, server rollback, the B3 cascade) or
side channels outside the parsers below.

| Check | Where it runs | What it does |
| --- | --- | --- |
| cargo-deny (advisories, bans, licences, sources), pinned `cargo-deny@0.22.3` via `taiki-e/install-action` | CI job `supply-chain` in `.github/workflows/check.yml`, on the workspace lockfile and on `apps/desktop/src-tauri/Cargo.toml`; not in `scripts/check.sh` (it needs the RustSec database over the network, which the desktop rig may not have). Both runs exit 0. | RustSec advisories (so no separate `cargo-audit`), duplicate-version and wildcard reports (`warn`), licence allow-list, source registry/git rules. Findings and handling: (1) `RUSTSEC-2026-0620` `curve25519-dalek` AVX-512 bug — ignored in `deny.toml` with reason (stable builds only, no AVX-512 backend/feature/`target-cpu=native`, no fixed `^4` release for `ed25519-dalek 2.2.0`/`spake2 0.4.0`); (2) `RUSTSEC-2026-0649/0650/0659` in `serde_json 1.0.154` — fixed by bumping both lockfiles to `1.0.157`; (3) licences `CC0-1.0` (bip39 chain), `CDLA-Permissive-2.0` (webpki root store) and `Unlicense` (iroh-relay wasm stream deps) — allowed in `deny.toml` with comments; (4) `pkm-sync-setup` had no `license` field — fixed to `AGPL-3.0-or-later` like every sibling crate; (5) `wildcards = "warn"`: first-party path deps carry no version field and trip the check, while every crates.io dep is caret-ranged; (6) duplicate crate versions (two `chacha20poly1305`/`curve25519-dalek` generations via snow/spake2) stay `warn` and visible in the job log; (7) `RUSTSEC-2026-0724/0740/0741` `zbus`, `zvariant` (a local program can cut the app off from D-Bus or use up its memory) — fixed by bumping the desktop lockfile to `zbus` 5.19.2 and `zvariant` 5.15.2. `scripts/check.sh` needs no network for this: the job is CI-only by design. |
| Known-answer tests (KATs) | `cargo test` via `scripts/check.sh` (`pkm-pairing`, `pkm-sync`, `pkm-sync-keys`, `pkm-mesh` `key_vectors`/`key_vectors2` tests) | Fixed synthetic inputs and expected hex/base64 for: the three seed derivations (`root_key`, server content key, recovery wrapping secret + public half), the epoch wrap (plain SHA-256 construction of section 4.3, AAD and framing, plus the recovery wrap), the sync envelope (bucket sizes, exact AAD bytes, one full 4096-byte sealed blob), the membership payload and signature, the session proof layout and signature, the discovery tag, the SPAKE2 transcript messages and confirmation tag, and the pairing envelope open/binding behaviour. The wrap KAT pins the code's plain SHA-256, not HKDF: `docs/sync.md:311` still says HKDF-SHA-256 (section 7 item 6). Deterministic seams used only by tests: `WrappingKey::wrap_with_ephemeral_for_test`, `envelope::seal_with_nonce_for_test`, `Op::payload_for_test`, `Binding::associated_data_for_test`; production randomness is unchanged. No format changed. |
| Fuzzing (`cargo-fuzz@0.13.2`, `fuzz/` own workspace, excluded from the workspace like `crates/pkm-syntax/harness/fuzz`) | Local desktop runs through `scripts/run_heavy.sh` (below); CI workflow `.github/workflows/fuzz.yml` on nightly schedule and manual dispatch only, 120 s per target, never on push/PR | Targets for untrusted bytes: `sync_envelope` (sealed blobs), `sync_responses` (server JSON: heads/changes/epochs/push results round-trip), `recovery_kit` (kit words), `mesh_frames` (hello/ops/history parsing plus store records), `mesh_roster` (roster receive/evaluate), `noise_framing` (length-header cap plus discovery decode). Desktop results 2026-12-11 (300 s each): `sync_envelope` 6,796,638 runs, `mesh_frames` 7,972,282 runs, `sync_responses` 5,410,366 runs and `mesh_roster` 61,366 runs with no crash; `recovery_kit` and `noise_framing` each found one crash class (items 19 and 20), fixed with red-first regression tests. |
| Property tests (`proptest`, already used in the repo) | `cargo test` via `scripts/check.sh` (`pkm-mesh` `properties`, `pkm-sync-keys` `properties`) | Membership: any generated add/remove/rotate sequence signed by authorised devices (members or the root key) converges to the same roster (members and names) on a peer device after a full exchange, and a removed device's entries past the recorded cutoff stay hidden with `accepts_until` equal to the accepted prefix. Epochs: canonical chains open every wrapped epoch, `current` is the last wrapped list entry, chain walks never repeat, and an old wrap is never accepted under a later epoch id. The B3 `remove_stolen` cascade (item 2) is deliberately not driven here: the property covers authorised sequences only, and its regression stays in `tests/membership.rs`. |

What these checks do not cover: the section 7 protocol proposals
(items 1, 2, 4 residual, 18), timing side channels, the web
AES-GCM wrapper, Android Keystore code (not read), and any parser
not listed above (for example the MCP HTTP surface and the Tauri
command JSON). Fuzz corpora and artifacts stay out of the repo
(`fuzz/.gitignore`); only small `seed-*` inputs are committed.
