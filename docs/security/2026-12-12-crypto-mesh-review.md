# Crypto and mesh security review (2026-12-12)

Scope: `origin/main` at `144f8721e13ab03b7f3f39b3fb158d4a6e1610f2` plus the
fixes on this branch. Reviewed by reading the code: `crates/pkm-mesh`,
`crates/pkm-mesh-native`, `crates/pkm-mesh-iroh`, `crates/pkm-pairing`,
`crates/pkm-sync`, `crates/pkm-sync-keys`, `crates/pkm-sync-setup`, and the
key-storage paths that call them. The OS keychain integration is changing
on a separate branch; key storage was reviewed here, not edited.

Method: code reading with line-level tracing of every peer-controlled
length, every signature/MAC/AEAD verification, every nonce draw, and every
key-handling path. Each finding below is either fixed with a failing-first
test or documented as a proposal. "Holds" entries record the checks that
passed, so a future regression is visible.

## Summary

| ID | Severity | Location | Status |
| --- | --- | --- | --- |
| CMR-01 | Low (defense in depth) | `crates/pkm-mesh/src/lib.rs` `receive`/`receive_snapshot` held-position resolve | Fixed |
| CMR-02 | Medium | `crates/pkm-sync-keys/src/wrapping.rs` `unwrap` (low-order X25519 point) | Fixed |
| CMR-03 | Medium | Server rollback/replay of old valid versions (`crates/pkm-sync/src/engine.rs`) | Fixed — device-signed history checkpoints (`544963cb`, `c2bfdaca`, Dec 12) |
| CMR-04 | Low | Recovery-kit derivations use an empty passphrase everywhere (`crates/pkm-mesh/src/membership.rs`, callers) | Fixed — optional Argon2id passphrase (`0dc26fdf`, Dec 12; restore screens Dec 13) |
| CMR-05 | Info | `DeviceKey`/`RootKey`/`WrappingKey` hold secrets without zeroization on drop | Fixed — zeroize on drop (`544963cb`, Dec 12) |
| CMR-06 | Info | Two `chacha20poly1305` versions in the tree (0.10 direct, 0.11 via snow) | Documented |

No critical or high findings were confirmed. The one medium finding that
is small enough to fix on this branch (CMR-02) is fixed with a
failing-first test; CMR-01 is fixed as defense in depth. CMR-03, CMR-04
and CMR-05 were closed after this review (see the per-finding sections
below, updated December 14, 2026): device-signed history checkpoints,
an optional recovery-kit passphrase, and zeroize-on-drop.

## CMR-01 — Held-position resolve consumed peer bytes without verifying the entry

- Severity: Low (defense in depth; see the wire analysis below).
- Location: `crates/pkm-mesh/src/lib.rs`, `Replica::receive` (line 702)
  and `Replica::receive_snapshot` (line 587), held-position early-continue
  paths.
- Impact: when a peer re-sent an entry at a log position this device
  already held, the code resolved the held (possibly dropped) content cell
  from the re-sent bytes after only a position-hash equality check. The
  entry's Ed25519 signature — checked on first placement — was not checked
  on this path.
- Reasoning / reproduction: on the wire this path is not reachable with
  forged bytes today. `store::Reader::entry` builds a loaded cell whose
  digest is SHA-256 of its bytes, and `Version::id` hashes that digest, so
  a forged entry's hash cannot equal the held position hash unless the
  forged bytes are the signed bytes. Compaction always records the digest
  (`dropped_with_digest`), so held cells are digest-carrying. The risk is
  latent: any future constructor that produces a loaded cell with a
  recorded digest different from its bytes would reach the resolve with
  attacker bytes and no signature check.
- Fix: `Replica::verifies_before_resolve` gates every resolve on
  `entry.verify()`; `receive` refuses the entry outright when the held
  position hash matches but the signature does not verify.
- Test: `cmr_tests::a_forged_replay_does_not_resolve_a_digestless_dropped_cell`
  in `crates/pkm-mesh/src/lib.rs`. It models the in-memory cell the path
  consumes (recorded digest `None`, forged bytes present, garbage
  signature) and asserts the shown content never becomes the attacker's
  bytes. Honest note: this test passes both with and without the fix on
  current wire shapes, because the position-hash check refuses the forged
  entry first. It is kept as a regression pin for the invariant "peer
  bytes are never consumed without a signature check", and the red/green
  evidence below is stated accordingly.

## CMR-02 — Epoch wrap accepted low-order X25519 ephemeral points

- Severity: Medium.
- Location: `crates/pkm-sync-keys/src/wrapping.rs`, `WrappingKey::unwrap`
  (line 144).
- Impact: `unwrap` fed the stored ephemeral public key straight into
  `diffie_hellman` and the KDF. With a low-order point (for example the
  all-zero point) the shared secret is the all-zero value for every
  recipient secret, so the sealing key depends only on attacker-known
  values: the ephemeral point and the recipient's public key are both
  public (stored with the vault). Anyone could then forge a wrap for any
  epoch id that opens under any device's wrapping key, and a malicious
  server (or relay) could plant attacker-chosen epoch keys that every
  device accepts — silent vault-key substitution on the server path.
  `x25519-dalek` 2.x `diffie_hellman` does not reject low-order points;
  RFC 7748 contributory-behaviour checking is the caller's job.
- Reproduction: the failing-first test
  `cmr_tests::an_order_one_ephemeral_point_is_refused_at_unwrap` forges a
  wrap with the all-zero ephemeral point sealed under the public KDF
  (shared secret all zero, recipient public key known) and asserts
  `unwrap` refuses it. Without the fix the forged wrap opens and the test
  fails at "unwrap must refuse a low-order ephemeral point instead of
  opening a wrap sealed under an attacker-known key" (exit 101). With the
  fix the test passes.
- Fix: after `diffie_hellman`, refuse an all-zero shared secret with the
  same plain `"invalid wrap"` error as every other failure — no oracle.
- Status: fixed on this branch. Red/green evidence: with the check
  removed (test kept) the test fails, exit 101; with the check present it
  passes, exit 0 (the build desktop through `scripts/run_heavy.sh --wait`).

## CMR-03 — Server rollback/replay of old valid versions

- Severity: Medium. Status: FIXED (closed after this review, December 12,
  2026; see Resolution below).
- Location: `crates/pkm-sync/src/engine.rs` (fresh device starts from
  server `heads`; existing device replays from `checkpoint`; a server-set
  `rewound` flag rebuilds from heads and re-pushes local bytes as edits
  of the older heads).
- Impact: every object the server serves is individually valid
  (AEAD-bound, revision-checked), so a consistent older snapshot is
  indistinguishable from a legitimately restored server. A malicious or
  compromised server can roll every client back to an earlier vault state
  without an error, and withhold or reorder versions within the bounds
  the head/checkpoint logic tolerates.
- Resolution (December 12, 2026): implemented as proposed. A device-signed
  checkpoint binds vault, sequence, canonical head digest and epoch
  (`544963cb` primitive on `iris/crypto-18`; `c2bfdaca` wires it through
  the shared engine, native service/CLI and the web worker end to end).
  The server stores the latest checkpoint per signer; every pull checks
  before applying anything; a listing below the pinned high-water mark
  or below the newest member-signed checkpoint is refused with a typed
  code (`history_rollback`, `history_trimmed`, `checkpoint_replay`, and
  kin). A legitimate backup restore takes the explicit user-confirmed
  re-baseline in Settings -> Sync / MCP / CLI (CMR-04 work). Tests:
  `history_checkpoint_attacks.rs` (primitives) and wire-level
  `history_checkpoints.rs` against a real server. Withholding service
  remains detectable only. See `docs/crypto.md` 4.10 and open issue 18.

## CMR-04 — Recovery-kit derivations use an empty passphrase at every call site

- Severity: Low. Status: FIXED (closed after this review, December 12,
  2026; see Resolution below).
- Location: `crates/pkm-mesh/src/membership.rs` (`root_key`,
  `server_content_key`, `recovery_wrapping_secret`, `recovery_public`
  all take a passphrase) and every caller passes `""`
  (`crates/pkm-mesh-native/src/setup.rs`, `crates/pkm-sync-native`,
  `crates/pkm-sync-web`, `apps/desktop/src-tauri/src/sync_setup.rs`).
- Impact: the 24 words are the sole secret. Anyone who obtains the saved
  kit file (or a photo of the words) derives the root signing key, the
  server content key, and the recovery wrapping secret with no second
  factor. A passphrase field exists in the API but is never used, so the
  "24 words and a passphrase" story in `docs/p2p.md` overstates the
  protection.
- Resolution (December 12, 2026; user decision): the first option.
  `RecoveryKit::generate_with_passphrase` / `from_words_with_passphrase`
  (`0dc26fdf` on `iris/cmr04-restore`, merged via gate `14f741b`) derive
  every kit key from Argon2id over the passphrase with the words seed as
  a domain-separated salt (m=64 MiB, t=3, p=1); a kit made with a
  passphrase cannot be restored from the words alone, and a kit without
  one is byte-for-byte unchanged (no migration or compatibility shim).
  Restore screens and tools ask for the passphrase (`463aa4fa`, then the
  December 13 follow-ups). The kit file still holds only the words
  (0600); the passphrase is kept separately by the user. See
  `docs/crypto.md` 4.11 and 7.7.

## CMR-05 — Secret key types do not zeroize on drop (info)

- Status: FIXED (closed December 12, 2026, with CMR-03 in `544963cb`):
  `DeviceKey`, `RootKey` and `WrappingKey` now zeroize on drop
  (`zeroize` is a direct dependency of `pkm-mesh` and `pkm-sync-keys`).
- Location: `crates/pkm-mesh/src/membership.rs` (`DeviceKey`, `RootKey`),
  `crates/pkm-sync-keys/src/wrapping.rs` (`WrappingKey`),
  `crates/pkm-sync/src/envelope.rs` (`VaultKey`).
- `VaultKey` zeroizes its bytes on drop (best effort). `DeviceKey`,
  `RootKey`, and `WrappingKey` hold their secrets in plain arrays with no
  `Drop` impl and no `zeroize` dependency; clones and temporaries (for
  example the `StaticSecret` copies in `wrapping.rs`) linger in freed
  heap until overwritten. For a local-first app whose threat model is a
  stolen device file rather than a memory-disclosure bug, this is
  acceptable, but it should be a stated decision, not an accident.
  Resolution: `zeroize` added; `Drop` implemented for the three types
  (best effort, as with `VaultKey`).

## CMR-06 — Two chacha20poly1305 versions in the tree (info)

- Location: workspace `Cargo.lock`: `chacha20poly1305` 0.10.x (direct,
  used by `pkm-sync`, `pkm-sync-keys`, `pkm-pairing`) and 0.11.0 (pulled
  by `snow` 0.10 for the Noise transport).
- Both are current RustCrypto releases; the duplication is a maintenance
  note, not a vulnerability. The supply-chain CI job covers advisory
  checks. Consider aligning on 0.11 when `snow` moves, so there is one
  AEAD implementation to audit. No code change.

## Checks that held

Recorded so regressions are visible. Each was verified by reading the
code on this branch; line numbers are on the reviewed tree.

- Noise pattern: `Noise_NN_25519_ChaChaPoly_BLAKE2s` (`noise.rs:20`).
  Both sides contribute fresh ephemeral keys; transport nonces are
  snow-managed counters. The session proof then signs the Noise handshake
  hash (`session.rs` `proof_message` + `verify_strict`), so a relay that
  terminates two handshakes cannot forward a proof from one connection to
  the other. Proof replay across connections fails on the binding;
  replay within one connection is bounded by fixed-size Hello/Proof and
  the ordered message state machine.
- Relay trust (iroh): the channel binding is TLS exported keying
  material (`pkm-mesh-iroh/src/lib.rs` `export_keying_material`), and the
  device key is the iroh key, so the QUIC handshake itself authenticates
  the peer. A relay sees ciphertext and metadata only; it cannot
  impersonate a device without its key. Address lookup stays cleared
  (`clear_address_lookup`), so no signed records are published under the
  device key. Domain separation between the TLS CertificateVerify, the
  iroh relay handshake, and the session proof (`pkm-mesh session 1\0`
  prefix, >32 bytes) was checked in `membership.rs`/`session.rs`.
- Pre-auth buffering caps: `PRE_AUTH_CAP` 64 KiB before the proof,
  `AUTH_CAP` 128 MiB after (`crates/pkm-pairing/src/conn.rs`);
  `NoiseConn::recv` refuses by header before buffering, iroh grows the
  buffer only as bytes arrive. Peer-controlled lengths elsewhere:
  `Reader::count` refuses a count larger than the remaining bytes
  (`store.rs`), and `parse_ops`/`parse_history`/`parse_wants` allocate
  via `Vec::with_capacity(count)` only after that check — so a count
  field cannot force an allocation beyond the message already received
  (which the caps bound).
- SPAKE2 pairing: one online guess per window (mesh accepts one
  connection; the server mailbox caps a slot at two "new" frames and
  cancels on the second, then `accept_joiner` runs its cancel callback
  on any error). Codes are rejection-sampled without modulo bias
  (`pake.rs` `new_code`). The HMAC tag comparison uses
  `mac.verify_slice` (constant-time). `PakeJoiner`/`PakeHost` are
  one-shot (`state.take()`). The wrong-code path sends the same
  `WRONG_CODE` constant on every failure and no code material in errors.
  Note: `answer == WRONG_CODE` comparisons in `pairing.rs`/`sync-setup`
  compare against a public constant, not a secret, so plain equality is
  not a timing leak.
- Sync envelope: XChaCha20-Poly1305 with a fresh 24-byte random nonce per
  seal (`envelope.rs` `seal`), associated data binding vault, file,
  version, epoch, and part (`Binding::associated_data`), canonical
  bucket padding verified on open, `MAX_BLOB` enforced before decrypt.
  Epoch wraps draw a fresh ephemeral secret and nonce per wrap
  (`wrapping.rs` `wrap_for`). Pairing envelope nonce is fresh per seal
  and AAD-bound to the channel binding (`envelope.rs`). No
  nonce/key reuse path was found; 192-bit random nonces make collision
  negligible, and RNG failure surfaces as `EnvelopeError::Random` rather
  than a reused nonce.
- Membership and revocation: ops are signed (`verify_strict`), parents
  must be known, a second `Create` is refused, and members are computed
  from the causal DAG (`membership.rs` `evaluate`). A removal takes away
  the additions it saw and concurrent ones; only a later addition
  re-admits. The session refuses a non-member peer after membership
  exchange and re-checks `on_round` before every history round is sent,
  so a device removed mid-session stops receiving. Entry cutoffs hide
  what a removed device wrote after its removal (`refresh_cutoffs`).
  A removed device cannot inject: its entries beyond the cutoff stay
  hidden, and its roster ops do not count once it is no longer a member
  in the signer's causal past. Residual, by design: data the removed
  device already copied stays copied, and epochs it already holds stay
  readable on the server path (CMR-03 territory).
- Error/log paths: `PairingSecrets` has no `Debug`/`Display`;
  `Pake`/`PakeJoiner`/`PakeHost` deliberately have none; `VaultKey`
  prints `VaultKey(..)`; `DeviceKey` prints only the first 8 hex digits
  of the public key (the public half). Error strings in the reviewed
  crates do not include keys, codes, or plaintext: envelope errors are
  fixed strings, `StateError::BadKey` carries no bytes, and the wrapping
  errors are one plain `"invalid wrap"` for every failure. The
  `pkm-mesh` binary prints the pairing code and device fingerprints to
  the operator's terminal by design (it is the member's screen); it
  never prints secret keys — `approved.hex()` prints the joining
  device's public key.
- Key storage on this branch (keychain code not edited): `device.key`
  is created 0600 inside a 0700 folder (`state.rs`
  `create_private`/`private_folder`), written once with `create_new`,
  and read back with an exact 32-byte length check. Recovery-kit files
  are `create_new` + 0600 (`setup.rs` `KitDraft::save`). No secret is
  written into the vault or next to notes.
- Dependencies: `snow` 0.10 (Noise, ChaChaPoly/BLAKE2s), `spake2` 0.4
  (`default-features = false`), `ed25519-dalek` 2 with `verify_strict`
  at every verification site, `x25519-dalek` 2 with `static_secrets`
  only where a stored secret is needed, `bip39` 2 restricted to the
  24-word form (`from_words` rejects other lengths), `getrandom` 0.3
  via `fill` with `expect` (a broken OS RNG aborts rather than producing
  a weak key — accepted behaviour for this codebase). `chacha20poly1305`
  is used with `default-features = false, features = ["alloc"]` in the
  direct crates; see CMR-06 for the version duplication via snow.

## Red/green evidence for the fixes

All runs on the build desktop through `scripts/run_heavy.sh --wait`
(synthetic data only).

- CMR-02: test `an_order_one_ephemeral_point_is_refused_at_unwrap` fails
  without the all-zero-shared-secret check (exit 101, panic at
  "unwrap must refuse a low-order ephemeral point…") and passes with it
  (exit 0).
- CMR-01: test `a_forged_replay_does_not_resolve_a_digestless_dropped_cell`
  passes with the fix. Without the fix it also passes — the
  position-hash check refuses the forged entry first on current wire
  shapes (see the finding). The test pins the invariant; it is not a
  red/green proof of an exploitable bug, and the finding is rated
  accordingly.

## What was not reviewed

- The OS keychain integration (changing on a separate branch): the
  reviewed storage code is the mesh state folder and kit file only.
- `crates/pkm-sync-server` internals beyond the pairing slot rules and
  wrap storage already covered in `docs/crypto.md`; server-side
  authorization of blob reads was not re-audited here.
- `crates/pkm-sync-web` and the desktop Tauri command surface: reviewed
  only where they call the kit derivation functions (CMR-04).
- Android-specific storage (`pkm-vault-fs` SAF paths) and the iroh relay
  handshake internals (upstream `iroh`/`quinn`): the review covered how
  this codebase configures and binds them, not the upstream crypto.
- Side channels beyond constant-time tag comparison (cache, power) and
  formal verification of the Noise/SPAKE2 implementations (upstream
  `snow`/`spake2` crates were treated as trusted dependencies).
- `docs/crypto.md` §6–7 findings from the earlier review were
  spot-checked, not re-derived; CMR-03 restated the rollback item from
  that review. It has since been closed (see CMR-03 above); the
  December 14, 2026 update to this document reflects that.
