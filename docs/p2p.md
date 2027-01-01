# Peer-to-peer sync (design draft)

Draft of December 6, reviewed by Iris the same day (see **Review with
Iris** at the end). The user's decision below supersedes the hub proposal;
nothing here is built. The goal, from the user: devices pair by scanning a QR code and then
sync with no further setup, with as little dependence on a server as
possible. The connection order agreed with the user is a direct connection
first, then the user's own always-on device, then a free public relay with
caps as the last fallback.

## Decision (December 6): devices sync directly, with no server

The user decided that sync should run between the user's devices directly
and only: no sync server and no hub that the others depend on. Any two
devices that are online at the same time exchange what the other is
missing, so a change reaches every device through whichever devices meet,
even if two of them are never online together. This replaces the hub as
the goal; the hub sections below stay as the record of the first draft.
The self-hosted server already built remains available but is no longer
the main path.

What this means, plainly:

- **No server stores the vault, even encrypted** (changed on December 29:
  [the user's own server](#the-users-own-server-as-a-mailbox-december-29) may
  keep sealed changes until the devices have them). Devices authenticate
  each other with keys exchanged at QR pairing. Connecting across the
  internet may still use helpers (see below), which see encrypted traffic
  and connection metadata but no notes.
- **A change needs a path of meetings.** If the phone is only online by day
  and the laptop only at night, they sync only when some device meets
  both. An always-on device the user already has (the server host, a home
  desktop) can run as an ordinary peer that is simply online more often.
  The protocol treats it like any other device, but in practice it is the
  one that makes sync timely, and it holds a full copy of the vault.
- **Finding each other.** On the same network, devices find each other
  directly (local discovery). Across the internet, two devices behind home
  or mobile routers usually need a meeting point to start a connection
  (hole punching), and sometimes a relay that forwards encrypted bytes it
  cannot read. That relay stores no notes, but it sees IP addresses,
  timing, and sizes. A setting can turn it off; then devices behind
  different routers usually cannot connect, and sync runs on the local
  network or with a device reachable from the internet.
- **Prior art.** Syncthing already syncs files between devices without a
  server, with encrypted transport. The difference here is the
  integration: Markdown-aware merges, conflict copies the editor
  understands, pairing by QR, and one app, with no separate tool to
  install and configure.
- **Not every device is equal.** Desktops and a server host can be online all the
  time. Android syncs while the app is open, and around the clock when the user
  switches that on ([background sync](background-sync.md)). The web app syncs only while its tab is open, by
  connecting out to one of the user's devices.

## Mesh design sketch (for review with Iris)

The current engine relies on a server to order changes (see the next
section). Without one, the order comes from the devices:

1. **Per-file version vectors.** Each file version carries a vector of
   (device, counter) entries and its content hash. A version replaces
   another only if its vector dominates; concurrent versions are merged by
   the existing three-way merge when a common ancestor is known, otherwise
   kept as a pending record (both versions in history), chosen the same way on every device so all
   devices end up with the same files.
2. **Pairwise reconciliation.** Two devices exchange a summary (each
   device's highest counter seen), then send only the versions the other
   lacks. A device forwards versions it learned from others, so changes
   travel through any chain of meetings.
3. **Deletions and renames** travel as versions too (tombstones), removed
   only once every paired device has acknowledged them.
4. **Device keys.** Each device has a key pair; pairing by QR adds the
   other's public key to a signed membership list that also syncs.
   Revoking a device removes its key, and the others stop talking to it.
   The vault key for at-rest encryption of copies stays as today.
5. **Transport.** QUIC with pinned device keys: local discovery first,
   hole punching across the internet, an encrypted relay only when needed
   and only if allowed. iroh (Rust, Android-capable) is the first
   candidate.
6. **Web.** A browser cannot accept incoming connections. The web app
   would connect out to one of the user's devices (through the relay over
   WebSocket or WebTransport) and sync with it like any other peer while
   the tab is open.

Build order: the reconciliation model and its tests with three to five
in-process devices that meet in random orders (convergence, merges,
conflict copies, deletions, a device returning after a long time, a
revoked device), then two real devices on one network, then QR pairing,
then the internet path with hole punching and the optional relay, then
Android and the web.

## Review with Iris: the mesh (December 6)

Iris reviewed the sketch above as a design. Her verdict: the goal is
coherent, but four things decide correctness and the sketch left them
open: what a device proves it has, how concurrent versions are ordered,
when deletions may be forgotten, and who may change membership. Her
points, adopted unless noted:

- **History is per-device signed append-only logs**, hash-chained, with a
  device incarnation that changes on restore or reinstall. Version vectors
  are at most a derived index. A "highest counter seen" summary cannot show
  holes when versions are forwarded one by one; whole logs travelling in
  order can. Signatures come with membership.
- **No CRDT for note text.** External editors write whole files; content
  merging stays a deterministic policy.
- **Visible files are a function of the set of heads.** Version IDs come
  from the path, sorted parents, and content hash, never from a device,
  time, or arrival order. Concurrent heads are ordered by ID; a clean
  merge needs one common ancestor and the same merge algorithm version
  (pinned, compared before syncing); otherwise the lowest ID keeps the
  path and every other head becomes a copy named by its version ID
  (`Plan (conflict 3f9edc47).md`, lengthened if taken), never by a device
  name or clock. Repeated delivery creates no new copies. Binary files
  never merge.
- **Deletions are never collected on a timer.** They stay while any member
  may still hold the file; a device restored from backup loses its old
  acknowledgements. Reclaiming them needs explicit membership removal or a
  signed compaction floor with a visible user decision.
- **Membership is a hash-chained, signed log with epochs.** A single device
  must not silently add another (a stolen device could add an attacker).
  Options: a vault root key kept in the recovery kit, or a quorum of
  current devices, with a deliberate exception so the last remaining
  device can revoke a lost one. Revocation is eventual, and it cannot
  erase what a revoked device already copied; rotate the vault key so new
  data is protected. Iris's follow-up recommendation: a root key, not a
  quorum. With 2 to 4 devices a quorum has no usable setting (1-of-n lets
  one stolen device rewrite membership, 2-of-n deadlocks when a device is
  lost), and a "last device may revoke" exception lets two partitions
  each sign a valid-looking roster. The root key lives only in the
  recovery kit (mnemonic plus passphrase) and is derived when a membership
  change is made; it signs a roster with an epoch. Without the kit, an
  existing device may add a replacement but not remove devices, and the
  roster shows as unverified.
- **User decision (December 6):** devices approve each other. Any member
  device may add a device it approves and remove any device; the recovery
  kit's root key overrides devices. Rules: membership changes are signed
  operations in a DAG; an operation counts when its signer was a member in
  its causal past (or it is signed by the root key); a removal wins, so it
  takes away the additions of that device it saw and those made
  concurrently, and only a later addition restores a device (changed from
  an observed-remove set after Iris's review of December 6); devices that remove each other
  concurrently are both removed, and the kit restores the owner's; an
  addition signed by a device that another member removes concurrently
  does not count (repeated until nothing changes), so a stolen device
  cannot add an attacker while it is being removed. Additions it made
  before anyone removed it stay, and the device map shows who added each
  device so the user can remove those as well.
- **Roles differ by platform.** Desktop and server host are full peers; Android is
  an occasional peer (Doze, background limits; a foreground service is a
  visible trade-off; push would need Google's servers); a web tab is an
  outbound-only client while open. The merge rules are the same everywhere,
  the availability is not.
- **Simulation before transport.** Twelve test groups: convergence under
  random schedules and permutations, forwarding holes, chains of
  intermediaries, merge determinism, pending-conflict records, deletion and rename
  cases, rewind and restore, membership and revocation, crash and
  durability, scale, web and Android interruptions, and security. No QUIC
  work until groups 1 to 9 pass.
- **Wording.** "No server at all" overstates it: a relay, hole-punching
  helpers, and the web app's host are servers, and an always-on server host peer
  holds a vault copy. The accurate promise: no server stores the vault;
  optional relays see only encrypted traffic and connection metadata (IP
  addresses, timing, sizes). With the relay off, devices behind different
  routers usually cannot connect. Syncthing also encrypts transport, so
  encryption is not the difference; the integration is. The plain-language
  section above is corrected accordingly.

### How quickly text arrives (December 25, 2026)

- The editor saves about a second after the first unsaved letter and again
  every second while typing goes on; it does not wait for a pause. Each save
  wakes the mesh, which sends at once. So do writes by MCP and the agents.
- A save made while a session with that device still runs, or in the same second
  as the last contact, starts another session right after it. It does not wait
  for the next 30-second round.
- The service counts the writes it made to the vault (`MeshStatus.writes`), and
  the desktop app waits for that count (`mesh_writes`, a long poll of at most 20
  seconds) instead of looking at the time of the last round. The open notes are
  read again at once; lists at most every two seconds.
- The open note takes a change from elsewhere in without being opened again:
  caret, selection and undo stay, letters not saved yet are put back at their
  place in the new text, and only the same words changed on both sides show the
  conflict banner. The text a banner holds is kept until it is answered, also
  when writing goes on.
- "Keep mine" replaces only what the banner showed. What the note got since is
  merged in; if that changed the same words again, the banner asks once more.
- Undo takes back one's own steps only, moved to where their text is now; a step
  whose text the other side changed is refused.
- `scripts/desktop_live_typing.mjs` drives all of this with two real desktop
  apps, `crates/pkm-mesh-native/tests/live.rs` with two services.

### A device that wants to sleep (January 1, 2027)

A phone that syncs with its app closed tells each peer at the end of a session
how many seconds it wants to be left alone (an extra exchange with the tag 12;
who does not know it ignores it). The peer then dials it only when it has
something the phone has not: another frontier, list of devices, private record
or guest since the two last met; or when the time is over, so a phone that was
missed is still found. An app in front says 0. It is a wish and no right: a peer
that calls anyway is answered (`crates/pkm-mesh/src/pace.rs`).

Known: three devices that all add lines at the very end of one note at once can
still get a conflict (12 of 400 random runs; nothing is lost).

Decisions taken in the first model (`crates/pkm-mesh`, December 6):

- A path is a file's identity; a rename travels as a delete and a create.
  The create names the versions it goes on from (December 30; before, the view
  took any file with the same bytes for the new name, which hid equal notes;
  step 3 of `docs/sync-auto-merge.md`): an edit concurrent with a rename lands at
  the new name with the edit, and two renames of one note collapse to the
  smaller author device's name, the other name staying in history. (Stable
  file IDs would break when external editors move files.)
- An edit concurrent with a delete wins; the note stays.
- A clean merge is a view computed from the heads, not a stored version:
  every device holding the same entries shows the same bytes, and the
  merge becomes a version when a device next writes the file.
- Writing a conflicted note goes on from the shown side and leaves the
  conflict open (December 30; before, any save settled it). Deleting it takes
  the shown side away, so the other one comes back. A legacy
  on-disk conflict copy written by an older version keeps working as a note
  of its own (writing it settles the original in favor of the shown
  winner). No new copies are written: conflicts pend as records.
- Peers compare log summaries before exchanging anything, so a log that
  differs at a shared position (a restore that kept its incarnation) is
  refused as a fork, never skipped or merged.
- Every log entry is signed by its author device; the author is the
  device's public key. A removal records how much of the removed device's
  history the remover had accepted. Whatever that device wrote later stays
  in the history but is hidden on every device that knows the removal (a
  hidden head gives way to its nearest visible ancestors), so devices that
  synced with a stolen device before hearing of its removal agree with the
  others once they meet, and edits built on hidden entries still sync.

### Saved state and crashes (December 6)

A device's membership operations and log entries are saved as framed
records (`pkm_mesh::store`: length, checksum, payload), kept outside the
vault like the batch and recovery state. The module decides what to append
and reads it back; the caller writes and syncs the file, so it also builds
for WASM (OPFS later).

- Nothing leaves a device before it is saved: `connect` saves both devices
  first. A device that sent an entry it had not saved and then crashed
  would write a different entry at the same position, and every peer
  refuses that fork (test `sending_unsaved_entries_then_crashing_forks_the_log`,
  which shows why the order matters; crashes in the random search below
  cannot fall inside one `connect`, so this test is what covers the order).
- Opening reads records until one is short or damaged and keeps that
  prefix, so a write torn by a crash costs only what it was writing. If
  bytes were dropped, peers may hold entries the device lost, so it starts
  a new incarnation instead of reusing those positions (test
  `damaged_bytes_keep_the_prefix_and_start_a_new_incarnation`, which fails
  without the new incarnation). Signatures are checked on reading, so
  tampering at rest is refused like tampering in transit.
- Random search: three devices write, meet (some connections drop), crash
  between connections (unsaved edits are lost) or while saving (the new
  bytes torn at a random byte), 40 seeds by default; no fork, and the
  devices converge (`crashes_at_random_points_never_fork_and_devices_converge`).
- Not covered yet: restoring the saved state from a backup copy, which the
  device cannot detect when opening; the app must start a new incarnation
  when it knows it was restored (`Replica::restored`). Unsaved edits live in
  the note files, which the step that writes views to disk will reconcile.

### Vault folders (December 6)

`pkm_mesh::disk::reconcile` keeps a vault folder and a device's view in
step through a `Disk` trait that the shared core implements with
revision-checked writes (`Vault::sync_*`, as the server path does):

1. Scan the folder. A file whose revision differs from what the mesh last
   agreed with (`Applied`) is an edit made outside the mesh, recorded on
   top of the versions that file showed, not on top of whatever arrived
   since: an editor saving over an older version must not silently replace
   a newer one; it merges or conflicts instead. A remembered file that is
   gone was deleted there.
2. Save the device: nothing reaches the folder before the mesh holds it
   durably.
3. Write the view: new files, changed files (only if the file still has
   the revision just scanned; otherwise the write is refused and the next
   pass takes the edit in), renames by case, deletions.

- Folders keep the spelling already on disk (`notes/b.md` lands in an
  existing `Notes/`), because Windows and Android hold one folder for both.
- Two files with one identity on Linux (`Plan.md` and `plan.md`): the one
  the mesh knows syncs, the other is left alone and reported as shadowed so
  the UI can ask the user to rename it; a rename by case never lands on it.
- Crashes: losing `Applied`, or a damaged copy of it, costs nothing, since
  re-taking a file equal to the view records nothing. Heads with identical
  bytes (the same change reached twice) show as one file, so this holds
  for binary files too (`MERGE_ALGORITHM` is now 2: view rules changed).
- Tests (`tests/disk.rs`, in-memory folders that behave like Linux or
  Windows): byte-exact copies (BOM, CRLF, no final newline, binary), an
  edit in the middle leaving other bytes alone, deletions and concurrent
  edits, an editor saving during a write (never overwritten; fails when
  edits are recorded on the current heads), a lost `Applied`, folder and
  case spellings, shadowed files, a device crashing after a reconcile
  (fails without saving first), and 40 random schedules of folder edits,
  reconciles, meetings, and lost `Applied` ending with every folder equal
  to one shared view.
- `pkm-mesh-native::VaultDisk` implements `Disk` with the shared core's
  `Vault::sync_*` (revision-checked, staged, synced, audited), so the mesh
  writes notes exactly as the server path does. Checked on two synthetic
  vaults in temporary folders, edited directly on disk
  (`crates/pkm-mesh-native/tests/vaults.rs`): byte-exact notes (BOM, front
  matter, CRLF, no final newline) and binary attachments, an edit in the
  middle leaving every other byte alone, deletions, concurrent edits that
  merge, overlapping edits that leave a conflict copy file, hidden folders
  that sync (`.obsidian/app.json`), and per-device hidden files that do not
  (`.obsidian/workspace.json`), by the shared exclude rule in `pkm-sync`.
- `pkm_mesh_native::state::MeshState` keeps a device in a private state
  folder outside the vault: `device.key` (created once, 0600 in a 0700
  folder on Unix), `mesh.log` (records appended and synced before anything
  leaves the device; a torn record is cut off when opening), and `applied`
  (replaced atomically). `reconcile` stops before touching the vault folder
  if saving the log fails. Tests (`tests/state.rs`): restart with nothing
  new recorded, a torn record cut off, permissions and the secret never in
  the log, and two devices syncing, restarting, and syncing again.
- The sync session (`pkm_mesh::session::run`) runs over any ordered,
  reliable connection that carries whole messages (`Conn`): hello (same
  vault, same merge algorithm), proofs (each device signs the other's
  random challenge and the connection's channel binding with its device
  key), membership both ways and saved, a verdict from each side, and only
  then history both ways, saved before sending and after receiving. The
  initiator and responder take turns, so blocking connections never wait
  on each other with full buffers. Tests (`tests/session.rs`, two threads
  over channels): a full sync, a removed device that learns of its removal
  and receives nothing, a relay joining two connections refused by the
  proofs, another vault refused, and 20 random schedules of sessions
  dropping after any message that never leak to a removed device and
  converge. Mutation checks: without the verdict 2 tests fail; without the
  proof check 1 fails.
- Transport decision (Iris's advice, December 6): one TCP connection with
  Noise for the LAN step, and the same messages on one iroh stream for the
  internet path later. Iroh 1.6 is stable and lists Android, but brings
  about 300 crates and NDK work that the LAN step does not need; TCP gives
  the single ordered stream the session needs. Noise uses fresh keys on
  both sides (NN); the session's proofs sign the handshake hash with the
  device keys, so a relay terminating two handshakes is refused.
  `pkm_mesh_native::noise::NoiseConn` frames messages into Noise chunks.
- `pkm-mesh` (in `pkm-mesh-native`) is a command-line tool for synthetic
  vaults: `create` (recovery words to a private file, never the terminal),
  `invite` and `join` (first a pasted create operation, replaced by code
  pairing below), `approve`, `remove` (with what the device
  admitted), `serve`, and `sync` (reconcile, one session, reconcile;
  vault writes need `--allow-write`). Test `tests/processes.rs`: two
  processes pair, sync byte-exact notes (BOM, CRLF, no final newline) over
  localhost, merge edits made on both sides, and a removed device's session
  is refused with nothing new reaching its vault.
- `pkm-mesh run` keeps a device going: it accepts peers at any time and,
  every `--interval` seconds, reconciles the vault and syncs with each
  `--peers` address; each session reconciles before and after, so a local
  edit leaves in the next session. One session runs at a time; a failed or
  unreachable peer is printed and skipped. An incoming session waits at
  most a second for the device's state and is then refused, and rounds get
  up to half a second of random jitter: two devices connecting to each
  other at the same moment otherwise each held their state while waiting
  on the other until the read timeout. Test: an edit made while two
  `run` processes are going reaches the other vault.
- Pairing (`pkm_mesh::handshake`, `pkm_mesh_native::pair`, December 24; it
  replaced the six-digit code of December 6). One device shows a QR code and
  the same code as nine characters; the other scans or types it; both people
  confirm on their own screen. The new device tries the addresses in the QR
  code, a call on the local network and a relay at the same time, and uses what
  answers. SPAKE2 proves the code, so it never crosses the connection; the
  window ends after ten minutes or five wrong codes. With relays off or an own
  relay set, neither device contacts the project's relay. The protocol and its
  limits are in [crypto.md](crypto.md), 4.5. When it fails, the app names the
  step (find, confirm, copy) and what to do: both devices report whether a VPN
  is on, whether the system lets the app use the local network, and how each
  relay answered. `pkm-mesh pair` shows the code on the terminal and
  `pkm-mesh join` reads it from standard input; `approve --device KEY` stays
  for adding by key. `scripts/pairing_networks.py` pairs real processes in
  separate network namespaces: a plain network, a router without broadcasts, a
  relay only, a VPN with a kill switch on either side, a sleeping device, an
  expired and a wrong code.
- Paired devices remember where the others were (`contacts.rs`), so they meet
  again on a network that passes no broadcasts, and a group that met through a
  relay keeps it.
- LAN discovery (`pkm_mesh_native::discovery`, December 6): with
  `--discover PORT`, `pkm-mesh run` broadcasts a 35-byte UDP datagram every
  interval (prefix, version, a random number per process to ignore its own,
  a 16-byte tag, its TCP port) and syncs with every device of the vault it
  hears. The tag is SHA-256 over the vault's identity (its create
  operation's id) and the hour, so another network's devices see random
  bytes that change each hour; tags from the hour before and after are
  accepted for clock skew. A former member still knows the vault's identity
  and could notice the vault's devices on a network it is on; it still
  cannot sync. Hearing a tag only adds an address to try (64 at most), starts
  a round for it at most once in 30 seconds, and is answered with this
  device's own announcement at most once in 5 seconds: the session checks keys
  and membership. A broadcast to 255.255.255.255 leaves through one network
  only, the tunnel when a VPN is on, so each local network's own broadcast
  address is used too. Android may drop broadcasts it receives; the
  answer goes to it directly, so one direction is enough for both to send at
  once, and a newcomer finds a pairing member by
  a call the member answers directly. The
  browser cannot listen and will use the internet path. On the laptop and the
  server host (Iris, December 6) broadcast arrived in one direction only, likely a
  host firewall; one direction is enough, because the side that hears
  dials. `--announce HOST:PORT` sends to a known host instead.
- The internet path (`crates/pkm-mesh-iroh`, December 6): iroh 1.6 with
  ring, without its default metrics and port mapping. A device's iroh key
  is its device key, so the membership list doubles as the address book.
  That is safe because every signature made with the key is
  domain-separated: TLS 1.3 signs its fixed CertificateVerify prefix, the
  iroh relay handshake signs 32-byte BLAKE3 keys derived under its own
  context, and session proofs sign `pkm-mesh session 1\0` followed by
  more than 32 bytes. Address lookup through n0's DNS (which would publish
  signed records under the key) and n0's public relays are never enabled:
  without a relay, devices connect directly (same network, IPv6, a
  reachable address); with the user's own `iroh-relay` (optionally behind a
  private CA), devices that know only each other's key find each other and
  hole-punch, and the relay sees only encrypted traffic and metadata. One
  QUIC stream carries a session, framed like Noise, and the channel binding
  is TLS keying material exported under `pkm-mesh session binding`.
- `pkm-mesh-net run` (in `pkm-mesh-iroh`) is the internet counterpart of
  `pkm-mesh run`: each interval it dials every other member by key, through
  the user's relay (`--relay-link FILE` or `--relay URL`, `[--relay-ca PEM]`) and at any
  `--peer KEY@HOST:PORT`, and it accepts sessions all the time. `pkm-mesh pair`
  stays on the local network; the app pairs over a relay too. `docs/self-hosting.md`
  shows the user's own relay (`pkm-relay`), which serves only devices with
  its token.
- In the desktop app (December 22) the running service has this path too,
  off by default (Settings → Sync → Outside your home network; the plan is
  `docs/design/p2p-internet.md`). `MeshService` knows only the `Internet`
  interface (`pkm-mesh-native/src/internet.rs`); `pkm-mesh-iroh` implements
  it, so `pkm-mesh` and `pkm-mcp` do not carry iroh. One service holds the
  device and runs both paths. Each round syncs over the local network first,
  then dials the members not met there, each on its own thread; one that
  does not answer is tried less often, up to every five minutes. The
  membership check of every session is unchanged. `pkm-mcp --mesh` has no
  setting for it yet, so an always-on server host still serves the local network only.
- The relay's link (`https://HOST/#token=…`), or `off`, is the file `relay` in the
  device's private state folder (0600; no file means the user has not chosen), never in `mesh.json`, status or
  logs. The app shows the host and how the relay answers. A new device
  gets the link in pairing.
- Two defects fixed with it: a round dialed remembered local addresses with
  no time limit and never forgot them, so a laptop away from home stalled
  (now 3 seconds, and an address only heard of is forgotten until it
  announces itself again); and the internet path waited for one client's
  stream before accepting the next (now each on its own task, at most 32 at
  once, 10 seconds to open a stream).

### Case and Unicode spellings (December 6)

Windows and Android shared storage hold one file for `Plan.md` and
`plan.md`, and for a composed and a decomposed accent. The mesh groups
versions by `pkm_core::paths::path_key` (NFC, case folded; the same key the
server path uses), so on every platform those spellings are one file:

- Two devices creating `Plan.md` and `plan.md` concurrently conflict like
  any two creations: the lowest version ID keeps the path in its own
  spelling, and the other side pends as a record.
- Writing another spelling of an existing note renames it (a rename by case
  in Explorer), and deleting any spelling deletes it.
- When heads disagree on spelling, a spelling that differs from their
  common ancestor's wins (a rename by case concurrent with an edit keeps
  both); otherwise the lowest version ID decides.
- Known limit: folders that differ only in spelling (`Notes/` and
  `notes/`) hold distinct files, so writing views to disk must use one
  folder spelling. That belongs to the step that writes views to disk.
- Tests: `names_differing_only_in_case_or_unicode_form_are_one_file`,
  `a_rename_by_case_only_is_one_file_with_the_new_spelling`,
  `a_case_rename_concurrent_with_an_edit_keeps_both` (eight texts, so both
  ID orders occur; it fails when the lowest ID picks the spelling), and the
  random schedules,
  which now mix spellings and check that no view shows two files with one
  identity. Without folding, all four fail.

### Removal without key rotation (December 6)

The plan called for rotating the vault key after a removal so new data
stays out of a removed device's reach. In the mesh the membership check
does this instead, and there is no shared vault key to rotate. It holds
while the device stays removed, every peer enforces membership on every
connection, and the transport keeps the order below; Iris's review (below)
narrowed the first wording, which claimed it unconditionally.

- Every connection is between two device keys and exchanges membership
  operations before any notes. A device therefore holds a note written
  after a removal (by a device that knew of it) only once it has heard of
  that removal itself, and from then on it refuses the removed device.
  Through any chain of meetings, the removed device never receives such a
  note. Test: `a_removed_device_never_receives_what_is_written_after_its_removal`
  (random meetings among five devices, writes, and connections that drop
  part way, including between membership and notes). It fails when the
  membership check is skipped, and when notes travel before membership and
  a connection drops between the two.
- Iris's review found a hole the test above did not reach: the stolen
  device re-adds itself before it hears of its removal. The removal had not
  seen that addition, so the observed-remove set kept the device. Now an
  addition signed by a device that is being removed concurrently never
  counts, also when it would keep its signer a member (test
  `a_stolen_device_cannot_keep_itself_by_re_adding_itself`, which fails
  without the fix). The cost: an approval a device made while someone was
  removing it must be repeated after the recovery kit restores it.
- Also from Iris's review: a member that had not heard of the removal
  could approve the stolen device again (the thief asks it to), and the
  observed-remove set kept that approval. Now a removal wins over an
  addition of the same device made concurrently; only an addition made
  after the removal (a deliberate re-approval, or the kit) brings it back
  (test `a_removal_wins_over_a_concurrent_re_approval_of_the_same_device`;
  the earlier test that encoded the opposite rule now checks a re-approval
  made after the removal). A kit re-adding the stolen key itself would
  give it access again, so the kit restores owner devices, and the UI
  warns before re-adding a device that was removed as stolen.
- Iris's second round (at `14a210a`): a device that had already been
  removed could still call remove; its removal silently did not count, so
  after the kit restored that device the thief was back. `Device::remove`
  and `Device::approve` now refuse when the device is not a member
  (`NotAMember`), and the kit's root key removes instead
  (`Device::remove_with`; test `a_removed_device_cannot_remove_and_the_kit_can`).
  Re-adding a removed device with the kit under the same key restores it
  fully, including what was written while it was removed; to replace a
  stolen device, pair a new device (new key) instead. `Device::remove_stolen`
  removes a device and everything it admitted in one call, so the removal
  screen cannot leave an accomplice behind
  (test `remove_stolen_takes_the_devices_it_admitted_too`).
- Removal: delivery and self-protection (`iris/mesh-b3`, fixing
  `docs/bugs/2026-12-11-sync.md` B3). The sequential case — alpha
  removes gamma, gamma (not yet informed) removes alpha back through
  the stolen cascade — destroyed the mesh because the cascade ran over
  the caller's stale roster with no self-check and the CLI reported
  success. Now:
  - A device can never remove itself through a cascade.
    `Device::remove` and `Device::remove_stolen` refuse with the typed
    `MembershipError` (`NotAMember` when the caller is not a member in
    its current merged view; `WouldRemoveSelf` when the target or its
    admitted-by cascade would include the caller) before signing
    anything. `remove_stolen` is atomic — both checks run first, then
    each removal is signed directly, so no partial cascade can spread.
    The `pkm-mesh remove` CLI exits non-zero on a refusal and never
    prints "removed N device(s)" for one. Genuine-theft semantics are
    unchanged: removing a device still removes the devices it admitted;
    a cascade that runs through the caller is refused with guidance to
    remove from another device or use the recovery kit (tests
    `a_member_cannot_remove_itself_through_a_cascade`,
    `a_stale_view_cascade_that_would_remove_the_caller_is_refused_without_signing`,
    `probe_seven_sequential_removal_cannot_destroy_the_mesh`).
  - Removal ops reach the removed device. Both `connect` and the wire
    session exchange roster ops — applied through `receive`, which
    verifies signatures — before the membership verdict, so a refused
    session delivers the signed removal op and its signer chain before
    closing (tests
    `a_refused_session_delivers_the_removal_op`,
    `a_removed_device_learns_of_its_removal_and_receives_nothing`).
    A device that learns of its removal stops acting as a member: its
    `remove`/`remove_stolen`/`approve` refuse, and it shows itself as
    removed (`DeviceStatus::RemovedSelf`; "removed (this device)" in
    the CLI, `removed` + `removed_self` in MCP `sync_status`). A
    joining device the roster has not named yet still reads as this
    device, not as removed (test
    `a_removed_device_shows_itself_as_removed_after_a_refused_session`).
    The B3 probes' stale view is covered by the self-check even before
    any session completes.
- Transport requirements (Iris's review), because the in-process
  `connect` gets ordering for free and a network does not:
  - Membership and notes travel on one ordered QUIC stream, or notes wait
    for an explicit acknowledgement that the peer has applied the complete
    membership. Separate streams have no ordering between them.
  - Each connection carries a membership generation. When membership
    changes, open connections exchange it again or close; notes from a
    connection set up under an older generation are refused. This also
    fences concurrent connections from the same peer.
  - No 0-RTT or resumed session carries notes before a full membership
    exchange.
  - A relay that only forwards bytes cannot break this. Anything that
    stores and later serves notes (an always-on server host replica) is a peer and
    follows the same rules; a stale server host roster could otherwise leak notes.
  - A connection that drops during membership sends no notes.
- What stays out of reach of any design: notes the removed device already
  holds, and notes written by a device that had not yet heard of the
  removal (they reach the removed device the same way they would with a
  rotated key, because that device would still use the old one).
- A thief can approve devices of its own before the theft is noticed.
  Those are members, so removing only the stolen device leaves them
  receiving new notes. Additions made concurrently with the removal do not
  count (the dispute rule); earlier ones must be removed as well.
  `Device::admitted_by` lists the current members a device admitted,
  directly or through one it admitted, and the removal screen offers them
  (test `removing_a_stolen_device_can_also_remove_the_devices_it_admitted`).
- In the app (Settings → Sync → Devices, December 21) each other member has
  Remove. The question lists the devices it added, ticked, and
  `Device::remove_each` removes exactly what stays ticked. This device is
  never on that list, nor is anything that came in through it, so a device
  can also remove the one that once admitted it, which the CLI's cascade
  refuses. `MeshService::remove_devices` takes the fingerprints the map
  shows, refuses the whole list if one does not name exactly one member,
  tries to save before it answers, and starts a round. If the save fails the
  removal counts in memory only: every round and session saves it first,
  before anything newer, and the status card says "The removal is not saved
  yet" until that works. Closing the app before then loses the removal. A
  device that has not heard of a removal can still send the removed device
  new changes; the question says so. A removed device says so in
  its status card once it has heard. The app cannot yet add a removed
  device back or restore a group from the recovery kit.
- Where a key is still needed: anything that stores the vault for devices
  that are not members, such as the optional self-hosted server, hosted
  sync later, or an encrypted backup. Those keep the vault key of
  `docs/sync.md`, and a removal there must rotate it (wrap the new key to
  each remaining device's key, re-encrypt head versions). That design
  belongs with the server path, not the mesh.
  The mesh's own mailbox does the same in small: a new key at every removal.

### Serverless sync in pkm-mcp (December 7)

`pkm-mcp VAULT --mesh SETTINGS_FILE` makes the MCP process one
of the user's devices. The settings file is JSON, outside the vault:

```json
{"state": "/private/nas.mesh", "listen": "0.0.0.0:7420",
 "peers": ["192.0.2.20:7420"], "discover": 7421, "interval": 30}
```

`state` is the device's private folder (from `pkm-mesh create` or `join`;
since December 7 a relative path is taken from the settings file's folder,
as for the server sync settings); `peers`, `discover`, and `announce` are
optional, and `interval` defaults to 30 seconds. The desktop app takes the
same file: `pkm-desktop VAULT --allow-write --mesh SETTINGS_FILE` (December
7; the same rules below, and Settings → Sync shows the device map). Decisions from Iris's review (December 6):

- `--mesh` requires a server that may write, because it writes what other devices
  changed into the vault, and `--sync` and `--mesh` are exclusive. Since
  December 7 `--sync` requires it too (the user left the
  choice to the coding session; a replica still always pushes once it
  runs).
- The mesh writes through a view of the vault with the agent's scopes off,
  audited as client `mesh`. Its writes use the same revision-checked path
  as the agent's, so a stale agent edit after a mesh write is a conflict,
  and an agent write is taken in before the next session sends anything.
- Opening a device takes an owner lock in its state folder; a second
  process fails to start.
- `sync_status` returns a snapshot taken after each round and session and
  never waits for a session. It shows the mode, state (starting, running,
  error), this device's name and a 16-hex fingerprint, the members with last
  session time, session count, and transport (lan, wan, relay), the last
  reconcile counts, seconds to the next round, recent conflict copies, and
  when the mesh last wrote. It never shows full keys, addresses, relay
  URLs, the state path, removed devices, or membership operations; a
  failed reconcile shows as `reconcile_failed` only, since its message can
  name paths outside the agent's scopes.
- A write result's `sync` field says the write is saved and queued for the
  mesh, how many devices synced in the last 10 minutes, and when the last
  session was; it warns when no device was seen recently or the folder
  could not be reconciled. It does not promise delivery.
- No "sync now" tool: rounds run on the interval, and every incoming
  session reconciles first.
- `list_sync_conflicts` finds the mesh's copies by name
  (`Note (conflict 3f9edc47).md`).

Checked by `scripts/mesh_mcp.py` and the `agent_races` tests (see
`docs/verification.md`). Still open: the internet path (iroh) inside
`pkm-mcp`, and per-device error categories in the status.

## What the current protocol needs from "a server"

Sync today (`docs/sync.md`) relies on one place that:

1. **Orders changes.** Each accepted version gets the next vault sequence;
   devices pull "everything after N".
2. **Decides races.** A push names each file's parent version; the server
   accepts it only if the parent is still the head (compare-and-swap). The
   loser pulls, merges, and pushes again.
3. **Stores sealed blobs and history** while the other devices are offline.
4. **Authenticates devices** with per-device tokens and revocation.

Everything else (encryption, merging, pending records, renames, collisions,
rewinds, the size limit) already runs on the devices. The server never
reads content.

## Proposal: a hub on one of the user's devices

Keep the protocol and run the server role inside one device, the **hub**:
the always-on device if the user has one (server host, home desktop), otherwise the
device the user picks (usually the desktop). The hub embeds the same store
as `pkm-sync-server` (`crates/pkm-sync-server` as a library) next to its own
replica, and the other devices sync with it exactly as with a server. Only
the transport changes.

Why this first:

- No new consistency model. Ordering, compare-and-swap, rewind recovery,
  and every existing test carry over unchanged. A truly serverless model
  (per-device logs, version vectors, deterministic fork resolution) is a
  large redesign; it can come later if the hub proves too limiting.
- It matches the agreed order: the user's always-on device is the hub, and
  a relay only carries connections to it when a direct path fails.
- Self-hosted and hosted servers stay the same thing as a hub that never
  edits notes, so a vault can move between them.

Limits:

- When the hub is off, the other devices cannot sync with each other. They
  keep working and catch up when it returns. A later step could let any two
  devices exchange changes directly and reconcile through the hub
  afterwards.
- Losing the hub's store is the same as restoring a server from an old
  backup, which is already handled: devices send back what it lost.
  Moving the hub to another device reuses the same path.

## Transport: direct, then relay

Use a QUIC peer-to-peer library with hole punching and relays, such as
[iroh](https://www.iroh.computer/) (Rust, Android-capable, open-source relay
server). Each device has a key pair; its public key is its network
identity. A connection is end-to-end encrypted by QUIC between the two
devices, so a relay sees only ciphertext of ciphertext (notes are already
sealed with the vault key).

1. **Direct:** same LAN, IPv6, or a hole-punched path. Expected for most
   home and office networks.
2. **Own device:** the hub is the user's own device; nothing extra.
3. **Relay:** when both sides are behind strict NATs (mobile carrier
   networks), traffic goes through a relay. Options: the project's free
   public relay with per-device rate and monthly volume caps, a relay the
   user runs (it can live next to a self-hosted server), or a hosted relay
   later. The relay never needs the vault key.

The existing HTTP API runs over a QUIC stream, so the client engine and the
hub's store stay the same. Browsers cannot open raw QUIC; the web app would
reach the hub through a relay over WebSocket or WebTransport, or through a
self-hosted server.

## Pairing by QR code

The hub shows a QR code with:

- the vault id and the hub's public key (its address for the transport),
- a one-time pairing secret, valid for a few minutes,
- optionally the current direct addresses, to skip discovery on a LAN.

The QR code never contains the vault key. The new device connects to the
hub, and both run a password-authenticated key exchange (PAKE, such as
SPAKE2 or CPace) over the pairing secret, so someone who only relays or
observes the connection learns nothing. The hub then asks the user on its
screen: "Add device *Pixel 8*?". On approval it sends the vault key and a
new device token over the authenticated channel and records the device.
A photographed QR code is useless after it expires or is used, and never
without the approval on the hub.

Revocation stays as today: the hub removes the device's token and public
key. Key rotation (after a lost device) is a separate, later design that
also applies to servers.

## Phases

1. **Hub over the existing HTTP API on the LAN.** The desktop (or a server host
   service) runs the store and serves it on the local network; devices
   connect by address. Tests: the existing engine tests plus a hub restart
   and a hub that loses its store.
2. **QR pairing with PAKE and approval on the hub.** Tests: an expired code,
   a reused code, a refused approval, a wrong secret, and that the key never
   appears in the QR payload or logs.
3. **QUIC transport with direct connections and hole punching.** Tests on
   the LAN, across two NATs, and with a simulated strict NAT.
4. **Relay fallback with caps,** first self-hosted, then a public one.
   Measure the share of relayed connections and the bytes per device before
   promising a free tier.
5. **Hub moves:** promote another device when the hub is gone, reusing
   rewind recovery.

## Questions for review

- Is a hub on one device acceptable as the first P2P step, given that sync
  pauses while it is off?
- iroh or another transport (libp2p, WebRTC data channels for browser
  reach)? Requirements: Rust, Android, relay that only sees ciphertext,
  self-hostable relay.
- Should a phone ever be the hub? (Background limits on Android make it a
  poor one.)
- PAKE choice and the approval flow; how the web app pairs.

## Review with Iris (December 6)

Iris accepted the hub as the first step and raised these points; they are
part of the design now.

- **Name and promise.** Call it hub sync in the UI and docs. "Direct first"
  means direct to the hub; two other devices cannot sync while the hub is
  off. Edits stay local and queued, and the UI says "hub offline".
  Device-to-device sync stays a later step.
- **The hub is a service.** On Linux and Windows it runs in the background
  with the UI closed; on the server host it is a container. A desktop that sleeps is
  not an always-on hub. The hub's own vault is an ordinary client of its
  own store, not a special code path.
- **Hub moves need an epoch.** Pin the hub's public key and a hub epoch;
  devices refuse an older epoch, and the old hub must be demoted or revoked
  explicitly, so a returning old hub cannot create a second history.
  Tests: a restored store, a replaced hub device, an old hub returning with
  stale state, two devices edited while the hub was off, conflict copies
  after a move.
- **Headless approval.** A server host has no screen: approve a new device from an
  already-paired device, an authenticated admin page, or a CLI command.
- **Transport.** iroh for the first spike; libp2p only if iroh disappoints
  on Android, NAT, or relays; WebRTC only for browsers. The HTTP API does
  not run over QUIC as is: choose HTTP/3 or a small framed request and
  response protocol over QUIC streams before phase 3. Keep the engine on
  the `Transport` trait (`pkm_sync::api` already separates the API from
  the HTTP client).
- **Phase 1 uses HTTPS,** with an internal CA if needed; plain HTTP on the
  LAN would expose tokens and metadata.
- **QR payload:** the hub public key, a relay URL or ticket, and current
  addresses, so the first connection works behind NAT and a device that
  changes networks can find the hub; expiry, one use, an attempt limit, no
  vault key, never logged, and a device name or fingerprint shown before
  approval. Use a vetted CPace or SPAKE2 library; the secret never reaches
  the relay. Test that the secret and key never appear in hub or relay logs.
- **Relays** see ciphertext plus timing, sizes, IP addresses, and device
  keys; say so. Caps need authenticated device identity, not only IP
  limits. Measure the relayed share before calling direct connections the
  common case (carrier and symmetric NATs relay).
- **Bind device tokens to the QUIC identity key,** so a stolen token alone
  cannot connect, and revocation removes both.
- **Phones are not hubs** by default (Android background limits, battery,
  storage); at most a temporary foreground hub with a warning.
- **The web app** cannot hold a QUIC identity or speak raw QUIC. It reaches a hub or server over HTTPS (so the hub must expose HTTPS for web clients)
  and pairs separately: a QR code scanned by a paired phone, or a URL with
  the one-time secret in the fragment, then approval on the hub, which
  returns a token and the vault key.

## The user's own server as a mailbox (December 29)

Two devices that are never on at the same time do not sync over the mesh. The
user's own `pkm-sync-server` can stand in between: the devices leave their
changes there, sealed, and pick them up later. It is a mailbox, not a member and
not a second source of truth. Direct sync goes on as before and does not wait
for it. The Frostflake relay is not part of this and stores nothing.
Code: `crates/pkm-mesh/src/mailbox/`, `crates/pkm-sync-server/src/mailbox.rs`.
Keys and messages: [crypto.md](crypto.md) 4.13.

**What lies there.** One box for a group, under a name made from the group's
create operation:

- *The key list*: a random mailbox key sealed for each member, and the
  membership operations sealed under that key. Signed by the member that made it.
- *One note per device*: how far its logs reach, which bytes it misses, and which
  of the others' missing bytes it does not have either.
- *Parcels*: ordinary signed log entries, at most 1 MiB of text each (one entry
  always travels whole, in sealed pieces of 1 MiB).

**A round** follows the rules of a session:

1. Read the box. Apply the membership from the key list first, then take the
   parcels that hold something new. `Replica::receive` checks them as it checks a
   peer's: signature, position, hash chain, parents.
2. Merge into the live device and save.
3. Say how far this device has come. Only now, because the others delete what
   everyone has by it.
4. Upload what some member lacks and the box does not hold. Delete what every
   member has.

A change that came directly is a log position already held, so it counts once,
and conflicts are the same function of the same entries. There is no cursor to
lose: what to upload follows from what the others say they lack. So an emptied
box fills again, and a device away for months gets what was deleted in the
meantime from any device that comes on later.

**A server restored from an old backup** holds beginnings of logs that every
device already has. A deletion is a later entry in the same logs, so an old
parcel cannot bring a note back. Devices keep the highest number of the key list
they saw; an older one is read, never written under, and replaced. Settings says
that the server went back.

**Removal.** A member writes to the box only under a key list whose recipients
are exactly the members it knows, and whose operations are exactly its own. After
a removal the next member to come makes a new key, seals it for those who stay,
empties the box and gives the server the new list of keys that may log in, all in
one step. The parcels the others still lack are uploaded again. From then on the
removed device is refused by the server, and could read nothing if it were not.
As on every path, a device that has not heard of the removal still writes for the
old group; it hears of it from the box before anything else. Until one member
that knows has reached the server, the removed device can still log in there.
Within one device a removal and the sending of a key list never overlap: the list
is checked against the live members directly before it goes, and a removal waits for
one that is on its way, also when the visit was given up meanwhile.

**Bounds.** A parcel stays until every member has it. A member that has not come
to the mailbox for 60 days is not waited for (until then, one that never came
counts as having nothing, unless this device met it directly). Small parcels are
put together. A box holds 10 GiB unless the server says otherwise; a full one
refuses uploads and Settings says so. Nothing is deleted that the deleting device
does not hold itself, and nothing is left out or deleted on a label that was not
compared with its parcel. The list of what lies there is read in parts of about
2 MiB, all from one state of the box.

**Setup.** Each device takes the step itself: address and a one-time code from
the server (`mailbox-code`). A device that the box already lists as a member needs
only the address. A code always works, also when the server is new or was taken
over by a device removed since; it empties the box, and the devices fill it. Off
again takes this device's note away; when the last one leaves, the server deletes
the box. An app recognises a server that can do this by `GET /v1/mailbox`. The
app keeps the address and how far the devices were, without a code or a key: in
a 0600 file in the device's state folder, and in the browser's storage beside
the rest of the device's state.

**What the server sees:** the box's name, the devices' public keys and so how
many there are, which device comes when, from which address, how many parcels it
leaves and of what size (in steps of 4 KiB to 64 KiB, then powers of two), when
the members change, and when all have something. Not: names of notes, devices or
the notebook, paths, text, keys, or who wrote what.

**What it can still do:** refuse service, delete, or hold parcels back. It cannot
do that to direct sync, and loses no note by it. A changed or invented parcel
does not open or does not verify; a swapped or repeated one is a position already
held or one that does not fit. What was held back is asked for again, and a list
that went back is noticed.

**Not solved here:** a device does not learn the server's address from the
others. What only travels between own devices or is asked from a member (AI
setup, chats, versions kept elsewhere) still needs both on at the same time. An
edit from the last seconds before the app closes goes out when it opens again.
Turning sync between devices off altogether does not tell the server, which then
counts the device for 60 days. `pkm-mcp` uses a server that the app set up and
cannot set one up itself. And a server on its own does not restore a notebook when all devices are
gone.

A device that made the only copy of a change, left it in the box and never
came back is the reason a parcel waits for as long as one that lacks it is
expected.

## Guests: private sessions (December 30)

A browser on somebody else's computer can work with the vault for some hours
without becoming a device. It has a key in memory and a grant that a member
signed, asks a member for files and changes over the relay, and is on no list of
members. Members look at the grant before every answer and tell each other of
grants and ends after each session, on the same connection. Nothing has to be
exchanged for new when one ends. Mailboxes carry no grants. What it can do, its
limits and who can attack what: [private-session.md](private-session.md).

A guest can also come through a **link** (January 1, 2027): a record beside the
grants, signed by the device that made it and passed on and ended the same way.
Whoever proves its key knocks at a member, which lets them in as the link says
and signs an ordinary grant that names the link. A link for some notes holds the
versions of those files; what a guest is told is the folder cut down to what
descends from them. [links.md](links.md).

## Setting up from an app

The app sets up the same LAN mesh without a terminal. `MeshConfig::for_app`
writes a private settings file (0600, folder 0700) with `state` as the
relative path `mesh`, `listen` `0.0.0.0:0`, discovery on UDP port `7421`,
a 30-second interval, and no peers. A relative state path stays relative on
every save, so moving the settings file moves the state folder with it.

Creating a group starts with a recovery kit kept in memory. Its primary
action writes the 24 words to a new file that only the user can read. If the
user does not save it, they re-type three random positions from the words on
screen. The words are never logged, put in status, or written to app
settings.

Adding a device keeps the member-shows-code direction. The member opens a
pairing window, shows a six-digit code and, when discovery cannot find it,
its LAN `IP:PORT` addresses. It sends a small unencrypted beacon on the
chosen UDP port with only a process instance and the listening port; the
beacon carries no code, name, address, or key. The newcomer also calls out
(nine fixed bytes) and gets the same beacon back, and keeps looking until a
member waits. It types the code
and sees the member's name and 16-hex fingerprint before the member approves
or declines. The code is used up by the first connection, whether it was
right or wrong, and the window closes on approval, refusal, cancellation, or
its lifetime. A newcomer whose state folder already holds a device is refused
before it connects.

Pairing status is safe to show and serialize: the code appears only in the
waiting state, never a key. Errors say whether the code was wrong, the member
declined, the address could not be reached, or the folder already has a
device. Full member keys are public identities and may appear in the
service's session log, but never in pairing status or errors.

### What a device keeps while people type (December 25)

An open note saves every second, and every save is a version. What stays is
bounded so (`crates/pkm-mesh/src/keep.rs`):

- **Bytes of the note.** Kept for the heads and what merging them reads, for the
  newest version of each author in their history (a later merge can only start
  from one of these or from a version the other device keeps by the same rule),
  the same for the bases of those bases down to twelve levels, and for the thinned
  history. Everything else keeps its entry and gives up its bytes at the next
  clean-up, which runs when the log passes 32 MiB or twice its size after the
  last one.
- **The history the user sees.** The last 16 steps, then four each time the
  history doubles. What is listed can always be read.
- **Missing bytes.** A device asks each peer for what it dropped or never got.
  Until they come, the file on disk stays as it is and edits there go on from what
  it held. Only when every member was asked and none has them does the note
  pend as a conflict. A dropped base cannot be fetched when nobody kept it,
  which is why the rule above keeps it on one side.
- **Not bounded: the entries.** Path, parents, digest and signature, about 300
  bytes per save, stay for good. Each log is a hash chain, and a peer checks it
  from the first entry; taking entries out needs a signed floor that all members
  agree on, or live text that travels outside the log. Both change the protocol.
  Accepted for now (user, December 25).
- **A base that is itself in dispute.** When two devices settled one conflict
  differently, the versions a merge would start from disagree, from whichever
  depth (eight, ten or twelve levels) the merge begins. There is then no
  base for the disputed text: the note pends as a conflict that shows both
  sides, and may ask about more than the disputed words. Until December 25 one
  answer stood in for the base, and the other one disappeared from the merge.
- **A version no member has.** A head whose bytes every member was asked for and
  nobody has does not hold the note up: the newest older version that can be
  read stands in for it, and the note pends as a conflict. When nothing of
  the note can be read, its file stays as it is.

`crates/pkm-mesh-native/tests/live_hour.rs` types a simulated hour on two devices
in a 50 KB note and holds these bounds.

### Own devices and versions elsewhere (December 27)

Two things travel on a session's connection without entering the log, because
every member keeps the log for good and a group may have members that belong to
other people:

- **Between own devices** (`crates/pkm-mesh/src/private.rs`): the settings, the
  AI setup with its keys, the app's chats, and which devices are the user's. The app gives the
  service its records and the devices called own (`set_private`), and takes what
  came (`take_private`). Nothing goes across unless both sides say own.
  What the records mean is the app's matter (`own-sync.ts`). A record past the
  limits is left out and what one exchange cannot hold goes in the next; neither
  ends the exchange. "Not mine" ends one that is under way.
- **For every member** (`crates/pkm-mesh/src/ask.rs`): which local versions of a
  note a device keeps, and the text of one. Asked when a history is opened, kept
  nowhere. A path that the answering device keeps out of sync gets no answer.
  Every app reads the list through `AskedVersion::listed`, which drops rows that
  do not say what a list may show.

`.frostflake/connections/` stays on each device in a mesh; the records above
replace it. Both devices must be on at the same time, and a third own device can
pass records on. `pkm-mcp` in the mesh answers about versions and holds no records.

Pairing tells the member's key behind the two names in its first answer, for the
question "Whose device is it?". Both ways work with an app from before (nightly
01a4bfb): an older new device reads the names only, and with an older member the
new device takes the key from the first session and asks after joining.

### Convergence after aborted sessions (December 11, bug B1)

A session's history phase originally moved each direction's missing entries
as one message. Framing is atomic, so a connection that dropped part way
through a long transfer (a busy peer refusing, a kill, a reset) lost the
whole transfer; under churn the drops repeat at the same point, the pair
starves, and the vaults stay permanently different after the edits stop
(`docs/bugs/2026-12-11-sync.md` B1: reproduced with three loopback devices,
1-20 MiB attachments and kill-9 restarts; gamma completed 6 sessions against
44 failures and finished 76 paths behind).

History now moves in rounds of at most 4 MiB of entry content (one entry
always moves, so a single large attachment is one round). Each side applies
and saves what a round landed before sending the next, and the rounds repeat
until one moves nothing either way. The `HISTORY` wire shape is unchanged, so
a peer running the old single-message code still interoperates: it applies
the first round it receives and drops the connection after its one reply,
which the new side reports as a failed session with the landed entries kept;
repeated sessions converge. A drop now costs at most one round anywhere, and
progress is monotone, so aborted sessions cannot wedge a pair.

The accept loops (LAN and iroh) also run one thread per connection instead
of serving incoming sessions inline: a long transfer no longer blocks the
handshakes queued behind it for the session's whole duration.

The bigger term was lock convoy: a running device held its state lock across
reconcile, transfer, and reconcile, so with histories taking minutes to move
every other session on that device failed busy/EOF/reset while one transfer
ran, and the third device of a trio could starve indefinitely (in the repro
above the fix for chunking alone still left gamma at 6 completed sessions
against 110 failures, 90 paths diverged after a quiet settle). Sessions now
run on a snapshot clone of the device without holding the lock; the lock is
taken only briefly to reconcile before, to merge back whatever the session
exchanged (append-only logs and the membership DAG both merge by prefix),
and to reconcile after. A gate rechecked each history round aborts the sends
if the live device has since learned the peer was removed, preserving the
no-leak-to-removed-peers rule the lock used to give for free.

Regression tests: `dropped_long_transfers_still_converge`
(`crates/pkm-mesh/tests/session.rs`, byte-budgeted drops), the disk-level
churn schedules in `crates/pkm-mesh/tests/churn.rs`, and the loopback
process harness rerun (converges in the quiet settle).

Snapshot clones share entry contents with the live device (`Arc`), so a
snapshot is index-sized; before that sharing, unbounded concurrent
clones OOM-killed a 400 MB-history device at ~9 GB RSS in testing.
Admission gates were tried and removed: with contents shared, gating
only starved mutual dials (each side's outgoing session held the slot
its incoming responder needed), while duplicate simultaneous sessions
with one peer are wasteful but correct — entries dedupe on receive and
merge back by prefix.

