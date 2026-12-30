# Web server mode

Status: reviewed design, December 8, 2026. Engine implemented on branch
`claude/web-server-mode`, December 9, 2026, without visual UI; see
[Implementation (December 9)](#implementation-december-9). Part 2 (branch
`claude/web-server-mode-2`, December 9): extension by a fresh approval,
rotation from a durable browser device, and the design for attachments on
open; see [Part 2](#part-2-december-9).

Web server mode is an optional way to open a server-synced vault in a browser
without leaving vault data in that browser. It is intended for a work or public
computer: the user approves a temporary session from the phone, the vault is
downloaded and decrypted into the tab's memory, every feature works as in the
normal app, and closing or ending the session leaves no app-controlled vault
data behind. A slower start is acceptable; missing features are not.

A vault that syncs directly between devices needs none of this: see
[Private session](private-session.md) (December 30, 2026). Its page leads here
for a vault with an own server. On the app's own address (`&shared=1`) this mode
leaves the service worker and the notebooks of that browser alone and never
opens `signed-out.html`; on a session address of its own nothing changed. Both
ask before the tab closes with words that are still on their way.

This document records the product and security decisions, the parts that cannot
be promised, and the work that must exist before the mode can be described as
complete.

## Summary of decisions

- One session, one tab, one ephemeral server device. It is approved from the
  phone with the existing pairing code flow and is valid for 8 hours by default.
- The session key, the server token, the vault key, the decrypted notes, and
  the search index live only in the tab's memory. There is no OPFS, IndexedDB,
  localStorage, sessionStorage, cookie, CacheStorage, or service worker.
- The vault is bootstrapped as a stream: immutable versions are fetched and
  decrypted one file at a time, then the full-text index and derived views are
  built in a worker. Attachments are loaded only when opened.
- Edits go through the existing sync engine with an in-memory store. A lost
  connection produces a visible blocking state and keeps unsent edits in memory;
  it never falls back to browser storage.
- A web session is a **server-path device**, not a mesh member. A tab that keeps
  no state cannot safely carry the mesh's persistent signed log and incarnation
  state. Server mode therefore requires a vault that syncs through the server;
  a mesh-only vault has no web server mode in this design. It has a
  [private session](private-session.md) instead, as a guest and not a member.
- The token is revoked immediately on logout, expiry, or remote removal. The
  mesh needs no vault-key rotation, but the server path's rule does require
  rotation on removal. Rotation is not built yet. Until it is, server mode can
  promise “no local trace” and token-limited access, but not the full
  server-path removal guarantee. This is a release gate, not a footnote; see
  [Key rotation](#key-rotation).
- A dedicated origin is required. Sharing an origin with the local-first web
  app would let a normal-mode service worker or cache interfere, and
  `Clear-Site-Data` on logout could delete another vault's OPFS/IndexedDB data.

## 1. Threat model

### What “leaves nothing” can promise

The claim is narrow and testable:

> After the session ends, this browser has no vault data, vault key, session
> token, note bytes, attachment bytes, or search index in app-controlled
> browser storage.

It does **not** promise that plaintext never exists outside the tab. It cannot
promise anything about operating-system memory, swap, hibernation, crash dumps,
the browser process, a compromised browser or extension, screenshots, the
clipboard, or files the user chooses to download or print.

The honest trust boundary is:

- The sync server sees ciphertext, encrypted metadata, file counts, bucketed
  sizes, version counts, device identity, and request timing. It does not see
  note plaintext or the vault key.
- The serving origin sees the usual HTTP metadata, but must not receive note
  plaintext or the token in a URL, cookie, or log.
- The browser and its extensions are trusted to run the delivered code
  faithfully. A malicious extension, a compromised browser, a keylogger, or a
  person with control of the machine can read the decrypted vault while the
  session is open. No web application can prevent that.
- A person who can observe the screen can photograph it. The app can hide the
  content on blur or when the tab is hidden, but it cannot prevent an OS
  screenshot or a camera.

### Risks and controls

| Risk | What the app can do | What remains |
| --- | --- | --- |
| OS swap or hibernation | Keep the working set in memory, lock the session on idle, and give the user a “End session” action. | The OS may swap or hibernate browser memory; JavaScript cannot `mlock` memory. Recommend full-disk encryption and disabled hibernation on shared machines. The app cannot detect or prevent this. |
| Crash dumps | Do not ship a crash-reporting SDK; do not put vault text in error messages or console logs. | Browser and OS crash dumps may contain heap memory. A site cannot disable them. Recommend a managed browser policy that disables crash uploads and local dumps. |
| Browser HTTP cache | `Cache-Control: no-store, max-age=0` on every response, including HTML, JavaScript, WebAssembly, API responses, errors, redirects, and attachment blobs; `fetch(..., { cache: "no-store" })`; no ETag-based revalidation; HTTPS only. | Some browser or intermediary caches may still retain memory copies for the life of the request. `no-store` is the correct control but cannot be audited inside a closed browser. |
| Back/forward cache (bfcache) | `no-store` normally keeps the page out of bfcache; also wipe on `pagehide`, and on `pageshow` with `persisted === true` lock the session, drop all keys and buffers, and reload the login screen. Do not put note data in `history.state`. | A browser may retain a page snapshot despite the header, or restore one without a reliable event. This is best-effort, not a guarantee. |
| Session restore | Keep no app state in storage; require a fresh phone approval after a reload or restore; use a generic page title and URL; disable form autofill for anything except the one-time code. | A browser may restore a tab, form values, or a page snapshot. The app can detect only the reload it receives. Session restore must be treated as a fresh login, never as a restored vault. |
| Password manager or autofill | No username or password field. The pairing code is a one-time field with `autocomplete="one-time-code"`, cleared after use. Never put the vault key or token in a form. | A password manager may still offer to save the one-time code or the page state, and a user may paste data into another app. The code is short-lived and single-use; the app cannot control the manager. |
| Browser extensions | Strict CSP, no third-party scripts, no remote frames, `frame-ancestors 'none'`, Subresource Integrity on static assets, and a visible “use a clean private window” warning. | A content script or extension with page access can read the DOM and often the page's messages. The app cannot detect or disable it. This is outside the guarantee. |
| Screenshots and screen sharing | Hide note content behind a privacy curtain when the tab loses visibility or focus; require a click to reveal again; never put note text or vault names in notifications or the title. | OS screenshots, screen recording, remote support, and a camera cannot be blocked. |
| Blob URLs and attachment bytes | Keep a registry of object URLs; revoke every URL on close, logout, `pagehide`, and error; keep an LRU limit for open attachments. | Browsers may spill large `Blob` or `ArrayBuffer` data to disk under memory pressure. There is no portable browser API that guarantees “memory only” for blobs. The design limits attachment size and documents this residual. |
| Downloads, print, clipboard | Only on explicit user action. Warn that a download or copied text leaves the session. Do not auto-download or auto-copy. | A user-initiated file, printout, or clipboard entry is outside the app and remains after logout. |
| Malicious or compromised machine | Show a plain warning that server mode protects against a shared browser profile, not a compromised computer; lock on demand. | Keyloggers, remote-control tools, malicious browser builds, and a compromised OS can read everything. Out of scope. |
| Server or network attacker | End-to-end encryption with the existing vault-key envelope; TLS; tokens only in `Authorization`; CORS and Host checks; no token in URLs or logs. | The server still learns metadata and traffic patterns. A malicious server can deny service, replay, or withhold data; it cannot decrypt without the key. |
| User leaves the tab open | 8-hour expiry, expiry warnings, a visible countdown when less than 15 minutes remain, and a lock screen after expiry. | The tab's memory exists until the browser discards it. Remote removal cuts server access but cannot erase an already-open tab's memory; closing the tab or expiring the session is the local wipe. |

### Concrete browser controls

These are requirements, not suggestions.

1. **Every response is `no-store`.** The static HTML, JavaScript, WebAssembly,
   fonts, API responses, error bodies, and encrypted attachment responses all
   carry `Cache-Control: no-store, max-age=0`. Add `Pragma: no-cache` for old
   intermediaries. Do not use a service worker, an HTTP cache, or a CDN cache
   in front of the session origin.
2. **No service worker.** Do not register one. On boot, if
   `navigator.serviceWorker.controller` is non-null, refuse to open a session
   and show a clear message; unregister any registration for this origin before
   proceeding. A normal-mode service worker must never be able to serve this
   origin.
3. **Clear-Site-Data on logout.** Send
   `Clear-Site-Data: "cache", "cookies", "storage"` on the logout response,
   over HTTPS, from the dedicated session origin. The app uses no cookies and
   no storage; the header also clears leftovers from a previous version or a
   mistake. It does not clear bfcache, swap, crash dumps, or another origin.
4. **No browser persistence.** Do not call OPFS, IndexedDB, localStorage,
   sessionStorage, CacheStorage, cookies, or the File System Access API for
   vault data, keys, tokens, settings, recent files, or search. Do not use the
   Cache API. Web Locks may be used for coordination; they are not storage.
5. **No secrets in the page shell.** Do not put the token or vault key in a
   URL, fragment, title, `history.state`, `window.name`, a form field, a
   `data-` attribute, or a log. Keep the token in a closure/WASM memory and send
   it only in the `Authorization` header. Clear `window.name` on boot.
6. **Blob URLs are tracked and revoked.** Every `URL.createObjectURL` result is
   registered, and the registry is cleared on close, logout, `pagehide`, and
   errors. Prefer decoding images to `ImageBitmap`/canvas and releasing the
   source bytes where the feature allows it. The browser-spill residual remains.
7. **Privacy curtain.** On `visibilitychange` to hidden and on window blur,
   cover note content without destroying the session. Require a deliberate
   click or keypress to reveal it again. This is a shoulder-surfing and
   screenshot mitigation, not a security boundary.
8. **No third-party runtime code.** The session page loads only the app's own
   bundled assets and talks only to its configured sync server. No analytics,
   error reporting, fonts, or scripts from third parties. Keep the existing
   `frame-ancestors 'none'` header.
9. **Explicit warnings.** The login screen says what the mode does and does not
   protect. It must not imply that a compromised computer, extension, or
   screenshot is covered.

`Clear-Site-Data` is supported by current Chromium and Firefox; Safari support
and exact behavior must be checked in the browser matrix before release. If a
browser cannot honor the header, the app still wipes its own references and
navigates away, but it must not claim the stronger guarantee for that browser.

## 2. Session device

### Where it fits

A web server session is a **server-path ephemeral device**. It is approved by an
existing device (the phone) through the server's pairing flow and is recorded
in the server's device list with a public key, a label, a creation time, and an
`expires_at`. The token is valid only for that session and is never renewed
silently.

It is not a mesh member. Mesh membership needs a persistent `device.key`, a
hash-chained `mesh.log`, and saved `Applied` state; losing that state across a
tab close would look like a crash, a fork, or a new incarnation, and the mesh
correctly refuses to treat that as the same device. A no-storage tab cannot be
a reliable mesh peer. The web session therefore uses the server path only. A
vault that is synced only by the mesh has no server to bootstrap from, so it has
no web server mode. If the product later supports a hybrid vault, a web session
must remain a server-only guest and its versions must enter the mesh through a
normal member; that is a separate design.

### Pairing and lifetime

1. On the phone, Settings → Sync → “Add a web session” creates a one-time
   pairing slot and shows a six-digit code. The slot is valid for five minutes,
   one active slot per vault, and one PAKE attempt per slot, matching the
   existing server pairing rules.
2. The web page asks for the code and starts the PAKE. The phone shows the
   requesting device and asks for approval. Approval creates a device row of
   kind `web-session`, bound to the approved public key, with
   `expires_at = now + 8 hours` by default.
3. The server seals `{vault_id, server_content_key, device_token, expires_at}`
   with the PAKE session key and returns it to the page. The page unwraps it in
   memory. The server never sees the vault key; the page never writes the token
   or key to browser storage.
4. The token is an absolute lease. It does not slide on activity, cannot be
   refreshed by the page, and has a maximum of 8 hours. Extending it requires a
   new approval on the phone. The UI warns at 15 minutes and 5 minutes, then
   locks at `expires_at`. A clock difference is handled by using the server's
   expiry time and treating an authentication failure as expiry.
5. On explicit logout, the page first stops sync, then calls the revoke
   endpoint with its token, then wipes its memory and navigates to a signed-out
   page. If the revoke call cannot reach the server, the page still wipes; the
   server-side token expires at `expires_at` and the device row is cleaned up.
6. On expiry, the server rejects the token with `401 session_expired`, closes
   the session's open long polls/SSE, and marks the device expired. The page
   wipes on its own timer even if it cannot reach the server.
7. The phone can remove the session at any time from Settings → Sync. Revocation
   is immediate for server access; open requests and long polls fail. The page
   wipes when it sees the authentication failure or its next expiry check. If
   the page is offline, remote removal cannot erase its in-memory copy; it only
   guarantees the server will not serve it again. This limit must be in the UI
   copy or the help text.

The existing server pairing implementation creates durable device tokens. This
design needs a distinct `web-session` device kind and an `expires_at` field; it
must not silently turn an ordinary durable device into an expiring one.

### What happens to its entries after removal

- **Server path (v1).** A session's edits are ordinary server versions
  attributed to the `web-session` device. Removing the session revokes its
  token and stops new versions; it does not delete or roll back versions the
  session wrote while it was valid. That is deliberate: removal is an access
  control, not an undo. The phone's device/activity view shows the session and
  its last activity, and the normal history/conflict review can be used to
  inspect or revert suspicious changes. A stolen token can write until it is
  revoked; the owner cannot distinguish those writes from legitimate ones
  after the fact.
- **Mesh path (not used in v1).** There are no mesh-signed entries from a web
  session because it is not a mesh member. If a future design makes a web
  session a mesh member, the mesh's existing rule applies: entries signed while
  the device was a member remain part of the history, while writes made after
  its removal are hidden everywhere, and edits built on hidden entries still
  sync. Removal does not rewrite history. The current design avoids that
  complexity and the persistent-state contradiction by keeping the web session
  off the mesh.

### Key rotation

The two paths have different rules, and they should not be conflated.

- **Mesh: no vault-key rotation.** `docs/p2p.md`, “Removal without key
  rotation”, is explicit: every connection exchanges membership before notes,
  so a removed device does not receive notes written after its removal by a
  device that knew of the removal. The limits are also explicit: data the
  device already copied, and data written by a device that had not yet heard of
  the removal, remain out of reach of this mechanism. There is no shared vault
  key to rotate in the mesh.
- **Server path: rotation is required by the written rule.** The self-hosted
  server stores ciphertext for devices that may not be members. `docs/p2p.md`
  says a removal there must rotate the vault key, rewrap the new key to each
  remaining device, and re-encrypt head versions. `docs/sync.md` records
  rotation as a later step and is not implemented yet. A web session holds the
  vault key, so it is a server-path device for this rule, not a special case.

**Recommendation.** Treat every server session end as a removal for token
purposes, and rotate the server vault key for remote removal or suspected
compromise. For ordinary 8-hour expiry, the strict server-path guarantee also
requires rotation; the design should queue it rather than pretend token expiry
alone is equivalent. Because rotation is not implemented, server mode must not
claim the full server-path removal guarantee until it is. The first release can
be labelled “no local trace, token-limited access” and must say that a session
that copied its key could decrypt future ciphertext if it regained server
access. That is weaker than the persistent-device removal story.

The rotation job, when built, should run on a remaining device: generate a new
vault key, wrap it for every remaining device, write new-key versions for the
heads, keep old blobs until the new heads are durable, and retire the old key.
It must not require the browser session to cooperate. A session end can revoke
the token immediately and leave rotation pending if no remaining device is
online; the vault shows “key rotation pending”. Rotation cost grows with head
bytes and device count, so daily sessions may rotate several times a day; batch
or rate-limit the job. This is a product decision, not something to hide in a
footer.

## 3. Loading

### Streamed bootstrap

The browser must not download a zip of the whole encrypted vault and then
buffer it in memory. It streams immutable server versions and releases each
ciphertext after decryption.

1. **Approval and preflight.** Complete pairing, confirm the token and expiry,
   check TLS and server reachability, and estimate memory from the server's
   encrypted metadata. Nothing is downloaded before approval.
2. **Snapshot.** Read the server sequence/heads once and pin that snapshot for
   bootstrap. Fetch the encrypted metadata records for the heads: path,
   revision, size, content mode. Decrypt metadata in the page, build the path
   list, and release the metadata ciphertext. This gives the UI its list and
   the memory estimate.
3. **Note stream.** For each head, fetch its immutable chunks, decrypt them,
   verify the plaintext revision and size, parse the note, and keep only the
   plaintext bytes and the derived structures. Do not write a temporary file,
   OPFS entry, or IndexedDB row. Open the first note as soon as its bytes are
   ready; the rest of the list fills in as the stream progresses.
4. **Derived views.** Build backlinks, the explicit-link graph, bases, tags, and
   note metadata from the parsed notes. Build the full-text BM25 index in a
   dedicated worker from copies of the notes. The UI may show title/path
   matches while the index is warming; full-text results appear when the worker
   reports ready. This is a loading state, not a missing feature.
5. **Sync.** Start the existing sync engine in its worker with an in-memory
   replica and in-memory state. Long polls carry new versions; each edit is
   queued immediately. No bootstrap artifact is reused as local state.
6. **Attachments.** At bootstrap, decrypt only attachment metadata and sizes.
   On open, fetch the needed blobs/chunks, decrypt into memory, and release
   them when the viewer closes. Keep a small LRU (for example 100 MiB total,
   25 MiB per attachment) and revoke every object URL on eviction. A file over
   the no-trace limit is refused with a plain message, not silently skipped.

The first note can be readable before the whole vault is decrypted, but the
product contract still says the whole vault is downloaded into memory: search,
graph, backlinks, bases, and tags need all notes. The stream is an
implementation detail that keeps peak transient memory below “ciphertext plus
plaintext plus index at once”.

### Background search index

The full-text index uses the same `pkm-retrieval` BM25 engine as native and the
existing web host, not a browser body scan. The worker owns the postings and
term counts; the page owns the plaintext notes for editing. The worker receives
notes in bounded chunks and yields between chunks so the UI stays responsive.

Measured baselines from `docs/verification.md`:

- 500-note synthetic vault: WASM query median 6.906 ms (min 6.463, max 8.226).
- 2,000-note vault: BM25 building was about 150–190 ms of a query in the
  native 4-CPU measurement; cached BM25 terms brought the hybrid query to a
  p50 of about 117–127 ms. The full-text index alone is much cheaper than the
  semantic embeddings.
- pkm-web WASM bundle: 2,178,604 bytes.

The full-text index is cheap enough to rebuild on every session. The expensive
part is semantic search: the native cold embedding run was 307 s for 2,000
notes (18,189 passages) on a 4-CPU container, with a 29.1 MB vector file and
157–176 MiB peak RSS. A browser WASM embedding run is not measured and may be
slower. At 20,000 notes that extrapolates to roughly 50 minutes of embedding;
“slower start” cannot mean a 50-minute blank screen. The design therefore treats
semantic search as a background capability, not part of the interactive
bootstrap, unless an encrypted index is available.

### Optional encrypted search index on the server

Storing the full-text BM25 index is possible but not worth much: rebuilding it
for a 20,000-note vault should take seconds, and the index would add server
metadata and download time. The valuable cache is the **semantic vector index**,
which is expensive to compute.

If the user enables it per vault:

- The client serializes the semantic vectors and a manifest of
  `{path, revision, content_hash}` plus the model identity and index format.
  Encrypt it with a key derived from the vault key using HKDF with a distinct
  info string, a random 192-bit nonce, and XChaCha20-Poly1305. Pad it to a
  coarse bucket. Store it as an encrypted blob through the sync server, not as a
  readable note.
- On a new session, download the blob, decrypt, verify the manifest against the
  current heads, and use it only when every note revision matches. Otherwise
  rebuild only changed notes; a format or model mismatch discards the cache.
- Never use deterministic encryption or deduplicate blobs, or the server learns
  equality between index versions.
- Re-encrypt or discard the index when the vault key rotates. The index contains
  terms and vectors, which are sensitive even without the note bodies.

What this leaks to the server: the existence, size, and age of the index; roughly
the note count and vocabulary size; when a session downloads it; and update
frequency. Those correlate with vault size and activity, but not with note text
or query terms. The server already sees file counts, bucketed sizes, version
counts, device identity, and timing, so the marginal leak is coarse size and
timing, not content. The user must opt in; it is not on by default.

### Memory limits and large vaults

The page estimates the peak before downloading note bodies:

```
peak ≈ plaintext note bytes
     + parsed note objects and link/graph structures
     + BM25 postings and term counts
     + semantic vectors and model if semantic search is enabled
     + 2× transient decrypt/parse buffers for the file being processed
```

Measured and planning figures (synthetic 2 KB notes, 4 KiB padding for metadata
and note chunks, no attachments):

| Notes | Plaintext notes | Metadata on wire | Full-text/structural peak | With local semantic vectors | Interactive full-text target |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | ~2 MB | ~4 MiB | ~50–100 MiB | ~200–300 MiB | 1–3 s |
| 5,000 | ~10 MB | ~20 MiB | ~150–300 MiB | ~500–700 MiB | 4–10 s |
| 20,000 | ~40 MB | ~80 MiB | ~400–700 MiB | ~800 MiB–1.2 GiB | 15–40 s |

These are estimates, not a benchmark. They assume a desktop-class browser, no
attachments open, and the full-text index only. The semantic figures extrapolate
the 29.1 MB vector file per 2,000 notes and the 68 MiB model; the browser WASM
model and index may be larger.

Hard rules:

- Use `navigator.deviceMemory` when available, plus a measured allocation
  headroom estimate. Do not trust it as exact; treat it as an upper bound on
  what to attempt.
- Default cap: 1.5 GiB estimated peak, or 50% of reported device memory,
  whichever is lower. Hard ceiling: 2 GiB. Leave headroom for the browser,
  the editor, and the OS; a tab that touches the limit is already at risk.
- If the estimate is over budget before note bodies are downloaded, stop and
  show the fallback. Do not start a doomed bootstrap and then crash mid-way.
- If allocation fails during bootstrap, stop, wipe what has been decrypted,
  and show the fallback. Never spill to storage.
- Attachments are outside the bootstrap budget but bounded separately. A vault
  with many large attachments still fits the no-trace mode as long as they are
  opened one at a time under the LRU cap.
- A 4 GB or unknown-memory machine should refuse the 20,000-note/semantic case;
  a 1,000–5,000-note full-text session is the realistic target there.

Fallbacks, in order:

1. **Refuse with a clear message.** “This vault is too large for no-trace mode
   on this browser. Open it in the installed app on your own computer, or use a
   machine with more memory.” This is honest and keeps every feature working
   where it is offered.
2. **Server-assisted search with a server-held key**, only as an explicit
   per-vault opt-in that the user must understand is less private: the server
   can read note text and query terms. It is the plan's last resort, not the
   default. It must not be silently enabled for a large vault.
3. **A folder-scoped session** is not a substitute for “every feature”; if it
   ever exists, it is a separate reduced product, not this mode.

### Start-time estimates

Measured inputs:

- 500-note full-text query: 6.9 ms per query in WASM.
- 2,000-note BM25 build: about 150–190 ms native; a browser worker is expected
  to be slower, perhaps 2–4×, but this is not measured.
- Sync edit delivery: 0.5–1.8 s end-to-end in the self-hosting run; long-poll
  pull was 0.3–0.9 s. These are latency, not bulk throughput.
- Bundle: 2.18 MB WASM, downloaded on every start because responses are
  `no-store`.
- Semantic cold start: 307 s per 2,000 notes native, 4-CPU container.

No bulk sync throughput number exists in the verification records. The
following uses **10–30 MB/s effective HTTPS plus decrypt** on a work LAN, and
shows the sensitivity to 3–8 MB/s on poor Wi-Fi. It is a planning estimate and
must be measured on the first implementation.

Wire estimate: a 2 KB note is padded to a 4 KiB chunk; its metadata record is
another 4 KiB. Thus 1,000 notes ≈ 8 MiB, 5,000 ≈ 40 MiB, 20,000 ≈ 160 MiB before
protocol overhead. Attachments are excluded.

| Notes | Wire bytes | Transfer at 10–30 MB/s | Decrypt, parse, structure | Full-text index | Interactive target | Semantic warm-up (local, native baseline) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | ~8 MiB | 0.3–0.8 s | 0.3–1 s | 0.1–0.4 s | 1–3 s | ~2.5 min |
| 5,000 | ~40 MiB | 1.3–4 s | 1–3 s | 0.5–1.5 s | 4–10 s | ~13 min |
| 20,000 | ~160 MiB | 5–16 s | 5–15 s | 2–6 s | 15–40 s | ~50 min |

At 3–8 MB/s, the 20,000-note transfer alone is roughly 20–55 s, so a poor
connection can turn the 15–40 s target into a minute or more. That is still a
usable “slower start” for full-text, but it is another reason semantic search
must not be on the critical path.

The 2.18 MB bundle adds roughly 0.1–0.7 s at these speeds plus a round trip; it
is not the dominant term. If the session origin has no cache by design, every
reload pays this again. That is the price of `no-store`, and it is acceptable
for a work session.

## 4. Writes

### In-memory store and the existing sync engine

The sync engine keeps the same version/merge/conflict behavior, but its replica
and sync state are in memory:

- Add a `MemoryStore` (notes, metadata, attachments) and `MemorySyncState`
  (bases, outgoing queue, last sequence) behind the existing interfaces. The
  engine's worker opens those instead of OPFS/IndexedDB. No state file, no
  state folder, no recovery journal on disk.
- An edit updates the in-memory note, creates a revision, and enqueues it on
  the existing outgoing path. The UI shows “Saving…” until the server accepts
  the version; only then does it show “Saved”. An optimistic local edit is not
  evidence that the server has it.
- The server's compare-and-swap, merge, and conflict-copy rules apply exactly
  as in normal sync. A concurrent edit produces the normal conflict copy and
  the review UI, all in memory. There is no local merge journal to survive a
  crash; a crash loses unsent drafts, which the UI must say.
- Opening a second tab for the same vault creates a separate session/device or
  is refused by a Web Lock. Do not share a worker, token, or in-memory store
  across tabs. The simplest safe rule is one server-mode tab per browser; a
  second tab shows “This vault is already open in another tab” and offers to
  close the new one. Cross-tab coordination without storage is possible with
  Web Locks, but a second reader/writer adds no product value here.

### Connection loss

The app must never tell the user that an edit is saved when it is only in
memory. When the connection drops:

- Show a non-dismissible status banner/modal: “Can't reach your sync server.
  Your changes are still in this tab, but they are not saved to the server.
  Keep this tab open and reconnect.” Keep the unsent revisions in memory and
  retry with the existing backoff. Editing may continue into memory, but the
  global save state stays “Not saved”.
- Do not write a fallback copy to OPFS, IndexedDB, localStorage, a cookie, or
  a downloaded file. Do not use a service worker to replay requests.
- Block logout and tab close with a clear confirmation while unsent edits
  exist. A `beforeunload` warning is useful where browsers allow it, but it is
  not a guarantee; the in-memory copy can be lost if the process is killed.
- If the connection returns, flush the pending revisions in order, then clear
  the banner. If the server rejects a revision because of a conflict, show the
  existing conflict review; do not overwrite.
- If the session expires while edits are pending, stop sync and show a blocking
  dialog: “Your session expired. These changes were not sent. Copy them or
  reconnect from your phone before closing this tab.” Offer “Copy changes”
  (explicitly leaves the browser), “Ask my phone to reconnect” (a fresh
  approval may preserve the tab's memory), and “Discard and end”. Do not
  silently discard the user's work.
- If the server returns `401 session_expired` or `404 removed`, wipe all keys
  and notes only after the pending-edit decision above; the session is over,
  but losing text without a choice is worse than a blocked dialog.

The normal “offline retry keeping the edit” web check is the model, but it must
be re-run with the memory store and with a test that inspects storage APIs: no
OPFS/IndexedDB/localStorage call may occur during a failed write.

### What is not recoverable

- A tab crash, browser kill, or power loss loses unsaved in-memory edits.
- A reload without a fresh approval loses the session, by design.
- A remote removal cannot erase the memory of an offline tab.
- A user-initiated download, print, or clipboard copy leaves the session.
- A compromised browser or extension can copy plaintext at any time.

These are stated in the login help and the logout dialog, not hidden in a
privacy page.

## 5. UI copy

No restyling is approved. These are strings and states for the existing
components; visual design waits for the user.

### Login

Title: **Open a vault for one session**

Body:

> This computer will not keep a copy. The vault stays in this tab and is erased
> when you close it, end the session, or after 8 hours. You need your phone to
> approve access. This mode protects a shared browser profile, not a compromised
> computer, browser extension, or screenshot.

Primary action: **Start a session**

After starting:

> Enter the 6-digit code shown on your phone.

Then:

> Waiting for approval on **[phone name]**…

Footer/help:

> Use a private window if this computer is shared. Do not save the code in a
> password manager.

Errors:

- “That code is wrong or has expired. Ask your phone for a new one.”
- “This browser cannot open a private session. Close other tabs of this app
  and try again.” (when a controlling service worker or an unsupported browser
  is detected)
- “This vault is too large for no-trace mode on this browser. Open it in the
  installed app on your own computer, or use a machine with more memory.”

### Expiry warning

At 15 minutes:

> **Your session ends in 15 minutes.** Send your changes before then. After
> that, this tab locks and you'll need your phone to open it again.

At 5 minutes:

> **Your session ends in 5 minutes.** Any changes that are not sent will stay
> in this tab only until it closes.

At expiry:

> **Session ended.** Nothing was left on this computer. Start again from your
> phone.

If pending edits exist at expiry:

> **Session ended — some changes were not sent.** Copy them before closing this
> tab, or reconnect from your phone. They are not saved on the server.

### Logout

Title: **End this session?**

Body:

> This tab will erase the vault and its key. Anything not sent to the server
> will be lost. You'll need your phone to open it again.

Actions: **End session** / **Keep working**

If unsent edits exist:

> **End this session and lose the changes?** These changes have not reached the
> server. You can copy them first.

Actions: **Copy changes** / **End and lose changes** / **Keep working**

After logout:

> **Session ended.** This tab no longer has your vault. You can close it.

### Disconnected

Banner:

> **Not connected.** Your changes are still in this tab, but they are not saved
> to the server. Keep this tab open and reconnect.

Action: **Retry now**

### Removed remotely

> **This session was ended from another device.** The vault was erased from
> this tab. Start again from your phone if you still need access.

## 6. Open questions

1. **Rotation gate.** Do we implement server-path vault-key rotation before
   server mode ships, or ship the token-only version with the narrower label?
   The recommendation above is to implement rotation first for the full
   server-path guarantee, but that is a schedule decision. If token-only is
   accepted, the UI and docs must say that removal does not rotate the vault
   key.
2. **Dedicated origin.** Confirm that server mode gets its own origin (for
   example `work.example.com`), not a path on the local-first app. Without it,
   a normal-mode service worker can interfere and `Clear-Site-Data` can remove
   another vault's local data. The recommendation is “required”, not a setting.
3. **Semantic search at scale.** At 20,000 notes, local semantic warm-up is
   about 50 minutes in the native baseline. Choose: encrypted semantic index on
   the server (recommended), background warm-up with full-text first, or
   explicit server-side search with a server-held key (least private). The
   first two can coexist.
4. **Size threshold.** Confirm the default refusal threshold and memory cap
   above. The proposal is 1.5 GiB estimated peak or 50% of device memory, with a
   2 GiB hard stop; 20,000 full-text notes are in range on 8 GB machines,
   20,000 with local semantic vectors generally are not.
5. **Downloads, print, and clipboard.** “Every feature” may include saving an
   attachment or copying a note. These leave the browser and contradict
   “leaves nothing” if done. Proposal: allow with an explicit warning and never
   auto-download; ask whether any of them should be disabled entirely in this
   mode.
6. **Session extension.** Is a fresh phone approval enough to extend the same
   tab and preserve unsent edits, or should every extension create a new
   session? The default 8-hour lease is fixed; this is only about the recovery
   path at the warning boundary.
7. **Device-local settings and vault profiles.** Theme, recent files, and the
   vault profile are device-local today. A no-storage session cannot read them.
   Should server mode use defaults/in-memory settings only, or should the vault
   profile be carried in the encrypted session bootstrap? Typed notes and bases
   need an answer before “every feature” is true.
8. **Multiple sessions and read-only access.** Should the phone be able to
   approve several concurrent web sessions, and should one be read-only? A
   read-only session is safer for a public computer; the current plan assumes
   full edit access.
9. **Browser matrix.** Confirm Chromium, Firefox, and Safari behavior for
   `Clear-Site-Data`, bfcache, `no-store`, and blob memory. Safari is the most
   likely to need a narrower promise; do not generalize the Chromium result.
10. **Server mode for mesh-only vaults.** The design says no: there is no server
    to bootstrap from, and a no-storage tab cannot be a mesh member. Confirm
    that the product will say “sync this vault through the server to use web
    server mode” rather than offering a broken choice.

## Decisions on the open questions (December 8)

Decided by the coding session after Iris's review, following the user's
request that the mode be seamless (every feature, a slower start is
acceptable). The user may revisit any of them.

1. **Rotation first.** Server-path vault-key rotation is built before server
   mode ships; it also closes the same gap for an ordinary removed device on
   the server path (a stolen laptop). No "token-only" release.
2. **Dedicated origin: required**, not a setting.
3. **Semantic search:** full-text is ready first and semantic search warms up
   in the background; the encrypted semantic index on the server follows as a
   speed-up. No server-held key.
4. **Size limits:** as proposed (1.5 GiB estimated peak or 50% of device
   memory, 2 GiB hard stop, refuse before downloading bodies).
5. **Downloads, print, clipboard:** allowed, each with a clear one-line
   warning that the file or text leaves the browser; never automatic.
6. **Extension:** a fresh approval from the phone extends the same tab and
   keeps unsent edits.
7. **Settings and profiles:** the vault profile and the user's appearance
   settings travel in the encrypted session bootstrap, so typed notes, bases,
   and the theme work as at home; nothing is written locally.
8. **Multiple and read-only sessions:** several concurrent sessions may be
   approved; read-only is an option on the approval screen, off by default.
9. **Browsers:** Chromium, Firefox, and Safari are each verified; where one
   cannot meet a promise, the login screen says so for that browser.
10. **Mesh-only vaults:** the app says "sync this vault through your server to
    use it from other computers" instead of offering the mode.

## Validation before implementation is called complete

No code is changed by this design. The checks that must exist when it is built:

- A browser test that instruments OPFS, IndexedDB, localStorage,
  sessionStorage, cookies, CacheStorage, and service workers and fails on any
  vault, key, token, or note access.
- A response-header test that every session response is `no-store`, and a
  logout test that `Clear-Site-Data` is sent and the signed-out page cannot
  restore the vault.
- A bfcache/session-restore test: navigate away and back, reload, and restore a
  tab; the app must lock and require a fresh approval, with no plaintext shown.
- An 8-hour expiry test using a shortened server lease, including the 15/5
  minute warnings, server `session_expired`, and local wipe.
- A remote-removal test: revoke from another device, verify open polls close,
  the page wipes on the next failure, and an offline page is documented as not
  remotely erasable.
- A disconnect test: pending edits stay in memory, the blocking message is
  visible, no storage API is called, reconnect flushes, and a reload loses the
  unsent edit with the warning shown.
- Bootstrap tests at 1,000, 5,000, and 20,000 synthetic notes, measuring actual
  wire bytes, interactive time, peak browser memory, and full-text index build
  time; the estimates in this document must be replaced with measurements.
- A semantic-index test: encrypted at rest, manifest mismatch rebuilds, vault-key
  rotation invalidates it, and the server sees only size and timing.
- A memory-limit test that refuses before downloading note bodies and never
  leaves a partial vault in the tab.

## Implementation (December 9)

The engine of the mode is built; the visual UI waits for the redesign. What
exists, by layer:

- **Server** (`crates/pkm-sync-server`): devices have a `kind`
  (`device` or `web-session`), `read_only`, `expires_at`, `created_at`, and
  `ended_at`. A session is created by the normal pairing approval with
  `kind: "web-session"` and a lease of at most 8 hours (default 8 hours). Past
  its lease every call answers `401 session_expired`; long polls and the event
  stream end at the lease. A session cannot administer the vault (pairing,
  device list, removing other devices, publishing epochs, listing wrapping
  keys: `403 forbidden_for_session`); a read-only session cannot push or upload
  (`403 read_only`). `DELETE /devices/self` ends it. `GET /epochs` reports
  `rotation_due` while an ended device still holds the current canonical
  epoch key. `GET /heads` is paged by sequence (see decision 13).
- **Pairing** (`crates/pkm-pairing`, `crates/pkm-sync-setup`,
  `crates/pkm-sync-native`, `crates/pkm-sync-web`): the joiner asks for a
  session in its confirm message; the approving device sees `session: true`,
  approves with a lease, read-only flag, and an optional bootstrap blob
  (at most 4 KiB), and wraps every stored epoch key for the new device in the
  same approval. The joiner receives a `SessionGrant` (device id, expiry,
  read-only, bootstrap) inside the sealed envelope. `pkm-sync-client
  add-session` approves sessions from the command line; `remove-device`
  removes one.
- **Rotation**: the native `SyncService` starts one rotation when the server
  reports `rotation_due`, spaced at least 5 minutes apart and at most 5 a day.
- **Web app** (`apps/web/src`): `entry.ts` installs the storage guard
  (`storage-guard.ts`) before any app module loads when the address has
  `?mode=server`; every other address loads the local-first app unchanged.
  `server-worker.ts` holds the token, the vault key, and the wrapping key, and
  keeps the vault (`MemoryStore`) and the engine state (`MemorySyncState`,
  both in `memory-store.ts`) in memory; it runs the normal sync engine.
  `server-session.ts` is the host API: one `ServerSession` with typed states
  (`server-rules.ts`), the save state, the countdown and warnings, expiry,
  removal, disconnection, logout, and wipe. The full-text index is built in
  `search-worker.ts` from the notes as they arrive (`FindIndex` in
  `pkm-retrieval`, exported through the core module). `server-main.tsx` is a
  bare, unstyled page for the checks, with the section 5 copy as plain text.
  `public/signed-out.html` is where logout lands; the session origin serves it
  with `Clear-Site-Data` (`deploy/web/Caddyfile`).

### UI hooks the redesign must provide

The host API is `ServerSession` (`apps/web/src/server-session.ts`); the copy
is `COPY` in `apps/web/src/server-rules.ts`. The redesign renders one view per
`ServerState.kind`:

| State | What the UI shows | Actions it calls |
| --- | --- | --- |
| `login` (`problem`: text or null) | `COPY.loginTitle`, `loginBody`, `loginHelp`; a pairing link (or server address) field and a 6-digit code field; `problem` as an error | `start(address, code)` |
| `pairing` | `COPY.enterCode` / `COPY.waiting(phone)` | none |
| `estimating` | a short "checking the vault size" line | none |
| `too_large` (`estimate`, `peak`, `budget`) | `COPY.tooLarge` | none (the session is already ended) |
| `bootstrapping` (`received`, `expected`) | progress | none; `store` is readable as files arrive |
| `ready` | the editor (`store` as a `NoteStore`, `search()` as the host's search); the global save state (`save`: `saved` / `saving` / `not_saved`, copy `COPY.saved` / `saving` / `notSaved`); the countdown (`secondsLeft`); the warning banner when `warning` is 15 or 5 (`COPY.warning15` / `warning5`); a non-dismissible banner when `connection` is `disconnected` (`COPY.disconnected`); a read-only marker when `readOnly`; "search index building" until `searchReady` | `retryNow()` on the banner; `logout(false)`, which returns `{ended: false, pending}` when unsent edits exist so the UI asks with `COPY.logoutPending` (Copy changes / End and lose changes / Keep working) or `COPY.logoutTitle` + `logoutBody`; then `logout(true)`; `changesText()` for Copy changes (with a one-line warning that it leaves the browser); `objectUrl(path, type)` to show an attachment (revoked on wipe); `extend(address, code)` under `COPY.extendAction` / `extendBody` (for example next to the 15- and 5-minute warnings), with a pairing link and code field as at login |
| `extending` (`pending`) | `COPY.enterCode` / `COPY.waiting(phone)`, and the pending paths if any; the vault stays readable and editable | none; `extend` resolves `{ok: true}` (back to `ready` with the new `expiresAt`) or `{ok: false, problem}` (back to the previous state; show `problem`) |
| `expired` (`pending`) | `COPY.expired`, or `COPY.expiredPending` with the pending paths | `changesText()`, `discard()`; with pending paths also `extend(address, code)` ("reconnect from your phone") |
| `removed` (`pending`) | `COPY.removed`, with the pending paths if any | `changesText()`, `discard()` |
| `logged_out` | the page moves to `signed-out.html` | none |

Also: `hasUnsent()` for the tab-close confirmation (the page registers
`beforeunload`); `document.body.dataset.curtain` is `on` while the tab is
hidden, for a privacy curtain over the content; the approval screen on the
phone or desktop needs a read-only switch (off by default) and should show
that the request is a web session (`MemberStatus::Approve { session: true }`).

### Decisions made without the user

1. **An approval wraps every epoch key for the new device, and the server
   requires it.** A device approved after a rotation could otherwise not read
   anything written since, because nobody wraps keys for it until the next
   rotation. Alternatives: let the new device ask for wraps later (no device
   is online to answer), or rotate at every approval (costly, and a session
   cannot rotate). Native and web approvals both send the wraps; an approving
   device without a wrapping key refuses with `missing_epoch_key`.
2. **The server flags `rotation_due`; a durable device rotates.** A session
   cannot rotate (it may not publish epochs or read other devices' wrapping
   keys), and the server holds no keys. The native sync service rotates when
   the flag is set, spaced 5 minutes apart and at most 5 times a day, so a
   stream of short sessions does not rotate constantly. Alternative: rotate
   immediately on every logout from the approving phone (needs the phone
   online at that moment). Since part 2 a durable browser device rotates the
   same way (decision 20); a session never does.
3. **Sessions cannot administer the vault but can remove themselves.** The
   design gives a session the vault, not the device group.
4. **The server is the authority on expiry.** The tab counts down from
   `expires_at` with its own clock and locks at zero; a skewed clock can lock
   a little early or late, and the server refuses the token at the lease
   either way (`401 session_expired`), which the tab also treats as expiry.
5. **Expiry or removal with unsent edits keeps them until the user chooses.**
   The tab stops syncing and shows the pending paths with Copy changes and
   Discard and end; with no unsent edits it wipes at once.
6. **Closing the tab does not call the server.** The token lives in a worker
   that dies with the tab, and a `keepalive` request from the page would need
   the token in the page. The session device ends at its lease, and
   `rotation_due` then starts the rotation. Logout does revoke at once.
7. **Attachments are downloaded with the bootstrap**, and counted in the
   memory estimate, instead of on open: the engine pulls every file and has
   no "known but not downloaded" state, and skipping a body would look like a
   local delete. See Blocked.
8. **The memory estimate** is 64 MiB + 2 × (note and attachment bytes) + note
   bytes again (the index's copy) + 16 KiB per note, against the design's
   budget (1.5 GiB or half of `navigator.deviceMemory`, never above 2 GiB).
   The vault is measured from heads metadata alone (`estimateVault`) and
   refused before any body is read; the session device is then removed. A
   `?budget=` test hook can only lower the budget.
9. **"Ready" means the first sync round has delivered the vault.** Files are
   readable through `store` while they arrive (the `bootstrapping` state);
   search is ready separately (`searchReady`), built in a worker.
10. **Logout lands on a static `signed-out.html`** that the session origin
    serves with `Clear-Site-Data: "cache", "cookies", "storage"`, and every
    session response is `Cache-Control: no-store`. A `pagehide` wipes the tab
    and a page restored from the back/forward cache reloads into the login.
11. **The storage guard replaces the storage APIs before the app loads.** The
    shared UI keeps its settings and layout in `localStorage`; in this mode
    that is an in-memory `Storage`, and IndexedDB, Cache Storage, OPFS,
    `persist()`, and service worker registration throw and are recorded. A
    controlling service worker, or one registered for the origin, blocks the
    login with the design's message (and is unregistered).
12. **One session tab per browser**, held with a Web Lock; a second tab shows
    "This browser cannot open a private session. Close other tabs of this app
    and try again."
13. **`GET /heads` is paged** (200 per page, by sequence). A single heads
    response was capped at 8 MiB, which stopped every new device, native or
    web, at about 1,500 files. The client keeps only heads at or below the
    first page's sequence `S`; anything written while it pages arrives with
    the changes after `S`, so the result is the vault exactly at `S`.
    Alternative: raise the response cap (memory and abuse risk grow with the
    vault).
14. **A pairing host that ends right after approving no longer deletes the
    slot**; the joiner still has to read the sealed envelope (the server
    expires the slot). This raced in `add-session` and could in the desktop.
15. **Read-only sessions** are in the protocol and the approval options; the
    choice on the approval screen is a UI hook.
16. **The bootstrap blob** (vault profile and appearance settings, decision 7
    of December 8) travels in the grant, at most 4 KiB, and the page receives
    it; applying it to the shared UI waits for the redesign's settings model.

17. **Extension keeps the engine state** and swaps only the credentials
    (part 2). The state holds no device identity, so unsent edits push as
    ordinary successors of their base under the new token. Alternative (the
    earlier recommendation): drop the state so the first round merges the
    edits as local changes. Checked against `Engine::apply`: with no state, a
    local file that differs from the head is an untracked occupant and is
    moved aside to a numbered name, so every unsent edit would reach other
    devices as a new file ("Plain 2.md") instead of an edit.
18. **Extension is allowed from `ready` and from `expired` with unsent
    edits** (`COPY.expiredPending` already says "reconnect from your phone"),
    not from `removed`: removal was a deliberate act on another device.
19. **The ended device answers `404 not_found`, not `401`.** After an
    extension or logout the old token is refused with the server's answer
    for an ended device (`404`, which the page already reads as removal);
    only a lease past its end answers `401 session_expired`. The browser test
    asserts the 404. Alternative: a distinct `401 session_ended` (a server
    and client change with no user-visible gain).
20. **A durable browser device rotates like a native one**, with the same
    shared policy, and does not try to detect whether a native device is
    online: concurrent rotations settle through the server's epoch tie-break
    (`Lost{winner}`) and its one-publish-per-5-minutes limit. Alternative:
    a presence signal from native devices (none exists, and it would race).
    The policy's spacing and daily count live in the tab's memory, as on a
    native device's process; a reload resets them, and the server's limit
    still holds.
21. **The web checkpoint is sealed** in the secret store (`server-keys.ts`)
    under the sync config's scope, like the token and the content key, and is
    cleared with it. The first wiring wrote it as a plain `rotation.json` in
    OPFS; the browser test now refuses that. Native keeps its checkpoint in
    its private state folder, as before.
22. **Shared Rust over TypeScript.** The rotation job and policy are one
    crate (`pkm-sync-keys`); the web keeps only the scheduling between rounds
    (`rotation-plan.ts`, pure and unit-tested). The duplicated
    `wrapping.rs` of native and web is now one file.

### Attachments on open (built December 9, 2026)

Web server mode now pulls attachment metadata and content references only;
the bytes are fetched by `Engine::materialize` when `ServerSession.objectUrl`
opens the file. Notes, bases, and canvases stay eager. Native, Android, and
local-first web keep `materialized: true` and behave exactly as before.

The earlier design notes, checked against the engine before the linear first
pull:

- `Engine::apply` calls `content()` for every pulled head before it writes the
  replica, and `content()` downloads, decrypts, and checks the bytes against
  the metadata's revision. The worker only sees the finished write, so the
  download has already happened; a wrapping transport cannot hand the engine
  a placeholder, because the content is authenticated and revision-checked.
- If the worker dropped the body or stored a placeholder instead, the next
  `scan` would read the placeholder's revision as a local edit and push it
  (data loss on every device), or read the missing file as a local delete.
  The `oversized()` exemption only covers `scan`; `apply` still downloads.

The design for the engine change, for its own reviewed pass after the linear
first pull lands:

1. `FileState` gains `materialized: bool` (default true) and keeps the head's
   content reference (blobs, epoch, or the inherited source) for a file that
   is known but not downloaded.
2. `Engine` gains an option `lazy: fn(&Metadata) -> bool`, set only by web
   server mode (attachments: any path that is not `.md`, `.base`, or
   `.canvas`). In `apply`, a lazy file with no local bytes and no tracked
   occupant records its `FileState` with the metadata's revision and
   `materialized: false` and skips `content()`. A remote update of a lazy file
   only replaces the stored reference.
3. `scan` treats a non-materialized file that is absent from the replica as
   unchanged, never as a delete or a rename source.
4. `Engine::materialize(path)` fetches the stored reference, opens and checks
   it against the revision, writes it with `expected: None`, and marks the
   file materialized. The page's `objectUrl(path)` calls it through the
   worker on open. A local delete or rename of a lazy file is an explicit
   engine call that needs no bytes (a tombstone, or a metadata-only version
   with `Content::Inherit`).
5. The memory estimate (decision 8) then counts note bytes only, plus the
   attachments actually opened; `objectUrl` refuses an attachment that would
   pass the budget.

Tests for that change: a session opens a vault with a 70 KB attachment and
fetches no attachment blob until `objectUrl`; the attachment then matches byte
for byte; a native device's update of an unopened attachment is not pulled; a
session that never opens it pushes nothing for it, and the laptop keeps it;
deleting it unopened reaches the laptop as a delete.

### Linear first pull (fixed December 9, 2026)

The engine keeps one local view for a pull, updates it from its own writes,
and lists again only after a conditional write loses to an external edit.
A profile of the browser bootstrap then showed the remaining time was not in
the page or workers: the server's `/heads` page query had no index for
`(vault_id, seq)`, so every one of the 200-head pages scanned all heads. The
20 pages at 2,000 notes took 18.0 s of the 25.3 s bootstrap. The new
`heads_by_sequence` index makes each page an indexed range read. The search
index also reads each changed-note batch concurrently instead of one worker
round trip per note.

Measured with `scripts/web_server_large.mjs` on the build desktop, debug server, release
WASM, Chromium (native baseline / browser ready):

| Notes | origin/main native | origin/main ready | branch native | branch ready |
| ---: | ---: | ---: | ---: | ---: |
| 2,000 | 40.2 s | 25.9 s | 3.7 s | 5.8 s |
| 5,000 | 298.6 s | 267.0 s | 10.9 s | 15.2 s |

The Rust listing-count test pulls 12 notes into an empty replica: main lists
13 times, the branch at most 4. The browser profile and the batch-read test
are in `scripts/web_server_large.mjs` (`PKM_PROFILE=1`) and
`apps/web/tests/index-batch.test.ts`.

The built path was checked by `web_server_mode.mjs` (an attachment is absent
before opening, then byte-identical after the Gallery view materializes it),
the lazy engine tests (counting transport, external update, unopened delete),
and the large-vault harness with one 70 KB attachment: 2,000 notes ready in
6.9 s (native 3.8 s), 5,000 notes ready in 18.0 s (native 11.6 s).

The memory budget is now enforced before fetch in `objectUrl`: a file that
would take the session's note-based peak plus the opened attachment bytes past
the bootstrap budget throws a typed `too_large` error ("This file is too large
to open in this session") and no blob is fetched or written. Browser rename
and delete of an unopened lazy path route to `Engine::rename_lazy` and
`delete_lazy`; the next round carries the metadata-only change, and neither
operation fetches an attachment blob. `web_server_mode.mjs` checks a 2 MB
attachment under a 65 MiB budget is refused before any blob request, then
renames and deletes the unopened file and sees both actions on the laptop.
The pre-lazy attachment baseline remains unmeasured.

### Blocked
- **Search by meaning** (decision 3 of December 8) is not in a web session: the
  model would have to be stored on, or downloaded again to, another's computer.
  The full-text search is the same as everywhere.
- **Browsers (December 9):** Firefox 159.0 and WebKit 27.2 passed every
  scenario of `web_server_mode.mjs` and `web_server_rotation.mjs` on the
  the build desktop (Iris, `2cad6ec`, `PKM_BROWSER=firefox|webkit`), including
  logout with `Clear-Site-Data`, bfcache back-navigation without the vault,
  and lazy attachments. One gap: WebKit under Playwright on Linux fails
  `navigator.storage.getDirectory()` with a transient error even on an
  empty origin, so OPFS emptiness after logout is unverified there; every
  other storage API was empty. Real Safari on macOS or iOS is out of scope
  (no Apple hardware).
- **Native `Retry-After` (fixed December 9):** the native HTTP client reads a
  delta-seconds `Retry-After` on `429 epoch_rate_limited`, caps it at one hour,
  and the service waits at least that long before the next publish. HTTP dates
  and invalid values fall back to the existing backoff; the tests are
  `a_retry_after_header_schedules_at_least_that_wait` and
  `an_invalid_retry_after_header_falls_back_to_the_backoff` in
  `crates/pkm-sync-native/tests/retry_after.rs`.

## Part 2 (December 9)

- **Extension** (`ServerSession.extend(address, code)`, worker op `extend`):
  a new web-session device is paired through the normal approval with a new
  wrapping key; the worker waits for any round or long poll in flight, checks
  the approval is for the same vault, installs the new credentials over the
  same `MemoryStore` and `MemorySyncState`, and ends the old device with
  `DELETE /devices/self` and its own token. The page stops the old sync before
  its first await, shows `extending`, and starts a new sync with the new
  grant. A failed approval resumes the old device. Nothing touches browser
  storage. `canExtend` in `server-rules.ts` is the rule.
- **Rotation on the web.** The rotation job, the wrapping keys, and the
  `rotation_due` policy (5 minutes apart, 5 a day) moved into a shared crate,
  `crates/pkm-sync-keys`, used by `pkm-sync-native` and `pkm-sync-web`; the
  checkpoint store is a trait (`CheckpointStore`), a file on native and the
  page's sealed secret store on the web. `pkm-sync-web` exports
  `rotateKeys(settings, host, fresh)` and `RotationPolicy`, and `syncOnce`
  reports `rotation_due` and `rotation_pending`. `WebSync` runs one rotation
  between rounds when the device has a wrapping key: an unfinished checkpoint
  resumes, `rotation_due` starts a fresh one if the policy allows, failures
  back off, and a `429` waits for the server's `Retry-After`. The status
  carries `key_rotation_pending` and `key_rotation` as on native.
  `?rotationSpacingMs=N` is a test hook that can only shorten the spacing.
- **A session never rotates:** its runner has no rotate step, its sync host
  has no secrets scope (it refuses a checkpoint), and the server answers a
  session's epoch publish with `403 forbidden_for_session` (Rust test).
- **The sync server exposes `Retry-After`** to allowed origins
  (`Access-Control-Expose-Headers`); without it the browser could not read the
  wait.
- **Attachments on open** are built; the remaining limits are listed above.

Tests: `web_server_mode.mjs` scenario 7 (extension from `ready` with an edit
held back by aborted pushes, and from `expired` with an unsent edit; the edit
reaches the laptop byte for byte with no conflict or numbered copy; the old
token is refused; no storage use; no secret in the DOM or console);
`web_server_rotation.mjs` (a durable browser device rotates after a session
ends; every head moves to the new epoch and the laptop reads them; the server
holds no wrap of the new epoch for the ended session; the session never
published an epoch; the checkpoint is sealed, not a file in OPFS; a second
ended session's rotation is refused with 429 and waits the server's
`Retry-After`); Rust: `an_ended_web_session_is_rotated_out_by_the_shared_job`,
`a_web_session_cannot_start_a_rotation`,
`a_rate_limited_fresh_rotation_leaves_a_checkpoint_that_resumes`,
`an_allowed_origin_may_read_retry_after`, and unit tests of `DueRotations`,
`checkpoint_pending`, `canExtend`, and the web rotation plan.
