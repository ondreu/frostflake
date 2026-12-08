# Web server mode

Status: reviewed design, December 8, 2026. Not implemented.

Web server mode is an optional way to open a server-synced vault in a browser
without leaving vault data in that browser. It is intended for a work or public
computer: the user approves a temporary session from the phone, the vault is
downloaded and decrypted into the tab's memory, every feature works as in the
normal app, and closing or ending the session leaves no app-controlled vault
data behind. A slower start is acceptable; missing features are not.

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
  a mesh-only vault has no web server mode in this design.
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
