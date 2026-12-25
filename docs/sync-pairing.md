# Server sync setup without pasted secrets

> Pairing between devices without a server changed on December 24, 2026: see
> [crypto.md](crypto.md) 4.5. This page is about pairing through a sync server.

Status: designed by Iris, decided by Claude on December 7, 2026. Building is
split into tasks; see `plan.md`. Customer-ready rule: no vault ID, token, or
key is typed or pasted. Browsers cannot use the mesh, and Android on mobile
data uses the server too.

## Joining a server-synced vault

The sync server is a blind, short-lived mailbox for a SPAKE2 exchange
between an existing device and the new one. The server is never a PAKE
peer, and it never sees the 6-digit code or the vault key.

1. The existing device calls `POST /v1/vaults/{vault}/pairing` with its
   device token. The server creates a slot and returns a random slot ID and
   a join link. The device makes the 6-digit code locally
   (`pairing::new_code()`), then shows the code, a countdown, and the join
   link.
2. The new device opens the join link (or types the server address; see
   decision 1) and enters the code. Both devices exchange opaque SPAKE2
   frames through `POST/GET /v1/pairing/{slot}/messages`.
   The first unauthenticated `POST` binds the joiner side to a secret; its
   response carries that secret once. Every later joiner `POST` and `GET`
   must send it in `X-Pairing-Secret`. A different unauthenticated
   client gets the same 404 as an unknown slot and changes nothing; it
   cannot read the member's frames.
3. Inside the PAKE channel, the new device sends its device public key and
   name. The existing device shows the name and a 16-hex fingerprint, as
   mesh pairing does. The member accepts exactly one PAKE frame and then
   one key-confirmation frame. A second or replayed PAKE frame, or a bad
   confirmation tag, makes the member cancel the slot; the server also
   ends the slot on a third joiner frame.
4. On approval, the existing device calls `POST /v1/pairing/{slot}/approve`
   with its token. In one transaction, the server creates the device and
   its token, bound to the slot and the approved public key, and returns
   the token to the existing device. The existing device then seals
   `{vault_id, server_content_key, device_token}` with the PAKE session key
   and posts it to the slot. The new device decrypts it and starts syncing.
5. Limits:
   - one active slot per vault, with a five-minute TTL;
   - one PAKE attempt per slot: a wrong code consumes the slot;
   - caps on message size and count;
   - per-device and per-IP limits on creating slots;
   - either side can cancel (`DELETE /v1/pairing/{slot}`).

A network attacker sees TLS traffic, the slot URL, timing, and sizes.

A malicious server can:
- deny service;
- withhold or replay data;
- issue tokens;
- record PAKE transcripts.

It cannot decrypt the key or the notes. The code relies on a vetted SPAKE2
implementation, the same as the mesh, with no server-side code verifier.

## First device

On first start with an empty store, `pkm-sync-server` creates a high-entropy
one-time setup code and stores only its hash. `pkm-sync-server setup-code`
prints it to the terminal, never to the normal log.

`POST /v1/setup {setup_code, device_name}` creates the vault and the first
device token, uses up the code, and returns the vault ID and the token. The
device makes the keys locally (see "Keys"), shows the 24-word recovery kit,
and uploads only ciphertext.

The CLI commands `create-vault`, `add-device`, and `revoke-device` stay for
automation and recovery. The self-hosting guide stops using them in its
normal steps.

## Keys

The user sees one 24-word recovery kit. Two keys are derived from it,
domain-separated:
- the existing mesh membership root;
- the server content key, shared by every server-synced device.

Mesh-only devices do not need the server key. A mesh group that adds a
every device gets the server key at kit creation: the device derives both
keys and stores only the server content key in the OS keyring. Mesh-only
devices do not need it. If the kit is lost, a new server key is made and
backed up separately.

## Mesh and server together

A bridge device (usually the desktop or the server host) runs the mesh and server
sync over the same vault, through one coordinator and one save lock.
Mesh-only devices see server changes while the bridge is reachable. There
is one bridge per group for now.

## Removing a device

Its server token is revoked at once. Every request with it gets the same
404 as an unknown token, its long polls close, and it leaves the device
list. The mesh removal is separate.

This is token revocation, not cryptographic revocation: the device keeps
what it already downloaded and the content key it holds. The UI says so
plainly.

Server key rotation is implemented in `pkm-sync-native::rotation` (December 8,
2026). A remaining device creates a new `KeyEpoch`, wraps its key for every
active device from the registered X25519 wrapping keys, and publishes it with
`POST /v1/vaults/{vault}/epochs`; concurrent candidates settle on the lowest
epoch ID. The device then re-encrypts every head and its blobs under the new
epoch, one head at a time, with a durable checkpoint in `rotation.json` before
and after each write. Old blobs stay read-through the `KeyRing`; garbage
collection, the recovery-kit wrap, pruning, rate limiting, and web multi-epoch
loading remain part 2b. A removed device has no wrap for the new epoch and is
refused its blobs. The desktop Remove command now calls
`SyncService::request_rotation` after the server revokes the device; the service
runs the job on a background thread and resumes a saved checkpoint when it
starts again. Failed runs retry with exponential backoff. `SyncStatus` exposes
`key_rotation_pending` and a `key_rotation` progress record (epoch, rotated and
skipped counts, attempts, error, retry delay) with no key material. The UI
rendering of this progress belongs to the UI pass.

## Decisions on the open questions (December 7)

1. **Join address.**
   - The existing device shows the join link with a copy button (a QR code
     later). The link carries the slot ID.
   - A new device may instead type the bare server address. This works only
     while the server has exactly one active slot; otherwise the app asks
     for the link.
2. **The server is trusted for authentication and availability only**,
   never for confidentiality.
3. **The setup code** is printed only by `setup-code` on the terminal,
   never to stdout logs, so it stays out of container logs.
4. **Browser key storage.** The content key is wrapped by a non-extractable
   WebCrypto key in IndexedDB, never in plaintext in `localStorage`. The
   existing strict CSP is the XSS defense. Copying the browser profile
   copies access, as with any signed-in app; this is documented.
5. **One recovery kit** covers both mesh and server, through derived keys.
   A lost kit means a new server key; existing devices keep syncing.
6. **Removal** in the prototype is token revocation with honest wording. The kit is the user's ultimate authority: a removed device that kept the kit words can derive the recovery key and read future epochs; revocation cannot revoke the owner's kit.
   The rotation job and its desktop trigger make the content-key epoch
   available; the 2b cleanup work is still required before calling every
   removal path secure.

## Recovery kit decision (December 7)

One kit per vault, created once, whichever comes first: a mesh group or the
first server setup.

- At kit creation the device derives both keys: the mesh membership root,
  unchanged, and the server content key. The existing recovery-kit screen
  and confirmation are reused. Only the server content key goes into the OS
  keyring; the kit and passphrase are never stored there.
- First server setup on a device whose mesh group was created after this
  change uses the server content key saved at group creation.
- Legacy mesh groups (created before this change) have no saved server key.
  They show: “Create a new recovery kit to use a sync server.” The device
  then makes a new kit through the normal kit screen. No hidden generated
  key is kept or reused.
- First server setup with no mesh group creates the kit through the same
  screen, then continues.
- Every device that joins receives the server content key in its sealed
  pairing envelope: server pairing as built, and also mesh pairing. The
  mesh envelope change is versioned so existing pairing tests keep passing.
- Recovery on a new device: entering the kit derives both keys. Since December
  24, 2026 a passphrase set at the first setup opens a server vault by itself,
  and so do the words ([crypto.md](crypto.md) 4.12).

## Web pairing step 3 plan

The web app reuses the shared UI flows in `packages/ui/src/sync-setup.tsx`.
`pkm-sync-web` exposes the native setup operations to TypeScript: set up the
first server with a setup code and recovery-kit confirmation, join by link
and code, add a device, poll approval, list devices, and revoke.

Storage and threat model:

- The server token is a bearer credential, so it is not put in
  `localStorage` or in the app settings JSON. It is encrypted at rest with
  AES-GCM under a non-extractable WebCrypto wrapping key kept in IndexedDB.
  The content key is wrapped the same way. Both are unwrapped only in memory
  for the duration of a request or sync round.
- Non-extractable keys stop JavaScript from exporting the wrapping material;
  they do not stop script running in the app origin from asking the app to
  use it. The strict CSP and the existing no-HTML-injection rendering remain
  the XSS boundary. A copied browser profile copies the wrapped values and
  the wrapping key, exactly like a copied signed-in profile; this is stated
  in the UI and the guide.
- The setup code and pairing code live only in screen state. The recovery
  words are shown once, and the downloaded recovery file is the only copy;
  no code, token, or content key appears in status text, errors, or logs.
- IndexedDB is origin-bound. A server origin change or a cleared profile
  requires joining again; there is no silent key export or recovery.

Tests: fake-IndexedDB unit tests for wrapping and clearing, a browser setup
and join test against a local `pkm-sync-server`, a v1 peer compatibility
case, and a check that status, errors, and the page never print the token or
content key. Android remains on the same shared screens after the web path
is proven.

## Build order

1. A shared pairing module (SPAKE2 plus a transport-agnostic PAKE channel,
   extracted from the mesh), the server's setup, pairing-slot, device-list,
   and revoke endpoints, and key derivation from the kit.
2. `pkm-sync-native::setup`: create with a setup code, start and approve
   pairing, join, list devices, revoke. Then Settings → Sync on the
   desktop: Add device, Remove, the approval sheet, and joining.
3. `pkm-sync-web` exports and the web screens: the wrapped key and the
   recovery-file download.
4. The bridge coordinator for mesh plus server; Android on the same
   screens.
5. Updates to the self-hosting guide.

## Merge algorithm version

`MERGE_ALGORITHM` in `crates/pkm-mesh/src/lib.rs` is 17. A peer on an
older version is refused during Hello with the existing `MergeAlgorithm`
error. Both sides must use the same merge rules before any note moves.

## Sans-IO setup layer

The current native worker makes these HTTP calls (all JSON unless noted):

- **Claim:** `POST /v1/setup` with `{setup_code, device_name}`; response
  `{vault_id, device_id, token}`. The content key comes from the recovery kit,
  not from the server.
- **Join discovery:** for a bare address, `GET /v1/pairing`; response
  `{slot}`. The join link carries the slot directly.
- **Join mailbox:** `POST /v1/pairing/{slot}/messages` with
  `{data: base64(PAKE frame)}`; the first response may carry
  `{joiner_secret}`. Poll `GET /v1/pairing/{slot}/messages?after=N` for
  `{messages:[{seq,data}]}`. Send the tagged confirmation and read the
  sealed envelope the same way. No token is needed for the joiner; the
  optional `X-Pairing-Secret` is used after the first response.
- **Add device:** `POST /v1/vaults/{vault}/pairing` with a bearer token and
  `{}`; response `{slot, join_url, expires_at}`. Then poll the mailbox,
  `POST /v1/pairing/{slot}/approve` with
  `{device_name, device_public}` and a bearer token; response
  `{device_id, token}`, and send the sealed envelope through the mailbox.
- **Devices:** `GET /v1/vaults/{vault}/devices` with a bearer token;
  response `{devices:[{device,name,revoked}]}`.
- **Remove:** `DELETE /v1/vaults/{vault}/devices/{device}` with a bearer
  token; success is an empty 2xx response.
- **Cancel:** `DELETE /v1/pairing/{slot}` with the member token; used on a
  wrong code, refusal, timeout, or cancel.

The core is `SetupState` with variants for claim, discovery, joiner PAKE
send/wait, member slot/create/wait/approve/send, devices, and revoke. Each
variant holds only public state and, where needed, a `PakeJoiner`,
`PakeHost`, or the opened `Pake` channel. No variant implements `Debug`,
`Display`, or `Serialize` if it can hold a secret.

```text
build_request(&SetupState) -> HttpRequest { method, path, headers, body }
handle_response(&mut SetupState, status: u16, headers, body) -> Next
enum Next {
    Request(HttpRequest),
    Wait { after: Duration, then: HttpRequest },
    NeedApproval { name: String, fingerprint: String },
    Done(SetupResult),
    Failed(SetupError),
}
```

`HttpRequest` and `SetupError` carry no secret in their Debug output. In
particular, `Authorization: Bearer …` and `X-Pairing-Secret: …` header values
are redacted, and no request, error, status, or state Debug string contains a
token, key, code, or envelope secret. The
state machine maps 404/409/410/429/401/403 exactly as today
(`NoSlot`/`PairingExpired`, `PairingBusy`, `PairingExpired`, `TooMany`,
`Revoked`). Status text is plain and never includes a code, token, key, or
response body.

Waiting is part of the core: mailbox polling returns `Next::Wait` with the
same native cadence and backoff, so both drivers only sleep (native
`thread::sleep`, WASM `setTimeout`). After the joiner's key arrives the member
returns `NeedApproval { name, fingerprint }`; `state.approve()` or
`state.refuse()` is the explicit UI event, and refusing cancels the slot as it
does today.

Randomness and time are injected: the core takes `&mut impl CryptoRngCore`
for PAKE and code creation, and `now` wherever expiry matters, so the
transcript test is deterministic.

The PAKE machines plug in directly: `PakeJoiner::start/step` and
`PakeHost::start/step` produce the mailbox frames, and `Pake::seal/open`
(plus `seal_secrets/open_secrets`) produce the tagged confirmation and
envelope. The mailbox sequence number is part of the state, not the core's
I/O.

The native worker keeps a thin loop: send `build_request`, get
`(status, body)` through ureq, call `handle_response`, repeat until
`Done` or `Failed`; the existing thread, approval callback, and status
screen stay around it. The WASM worker does the same with `fetch` through
`SyncHost.request`; it keeps the token and content key in the wrapped
store, unwraps only inside the worker, and sends no secret to the main
thread.

Tests: a fake responder drives one full claim/join/add/remove transcript
through `build_request`/`handle_response`; error-status mapping matches the
native messages; a marker secret is absent from every `Debug`/error/status
string; the existing native setup integration tests stay green unchanged.

Implementation status: `crates/pkm-sync-setup` has the core state machine,
`PairingOffer`/`MemberStatus`, offer expiry, cancellation, and the native
`ureq` worker is a thin driver over it. `pkm-sync-web` exposes `SetupSession`
and `SetupKit` over `pkm_mesh::RecoveryKit`; `apps/web/src/setup-worker.ts`
performs every fetch and keeps the token/content key in the wrapped store,
and `setup-host.ts` implements the `SyncSetupHost` methods rendered by the
shared `sync-setup.tsx`. Since December 24, 2026 the web app also
restores an existing vault from the words or the passphrase; before, its restore
screen set up a new, empty vault.
