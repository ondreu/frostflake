# UI brief

A checklist for drafting the unified UI of Frostflake. Desktop (Windows,
Linux), web, and Android share one design system and one set of screens,
adapted to screen size and input. Draft with synthetic notes only. Write all
copy in English and keep it ready for translation (Czech later).

## Principles

- The vault is a folder of plain Markdown files and attachments; the app
  never locks notes in. Edits change only what the user changed.
- Works offline first; sync runs in the background and never blocks typing
  or saving.
- One look everywhere: shared tokens (color, type, spacing, radius,
  shadow, motion) and components; light and dark themes.
- Keyboard first on desktop and web, touch first on Android; both fully
  usable on each.
- Accessible: contrast, focus rings, screen reader labels, text scaling,
  reduced motion, touch targets of at least 44 px.
- Calm and dense enough for long notes; a custom look, not a stock template.

## Screens and areas

### First run and vaults
- Create or open a vault: a folder on desktop, browser storage on web, app
  storage or a chosen folder on Android. Switch between vaults.
- External vaults (such as an existing Obsidian folder) can open read-only;
  show that state clearly.
- Set up sync: server address, optional private certificate, device name;
  or pair with another device by QR code (show and scan).
- Vault key backup: E2EE means a lost key loses the synced data. Offer an
  export or recovery code, explain it once, and remind the user later.
- Vault profile (see `plan.md`, "Vault profiles"): a short setup step on
  create, import, or first open. A preset dropdown (Kepano (flat), Folders,
  PARA, Johnny Decimal) above two sliders, folder nesting (flat to deep)
  and structure (plain notes to templates with required metadata). Presets
  only move the sliders. Changing it later in settings never moves files;
  a separate, previewed migration does.
- Built on the desktop (December 7): the welcome screen when no vault is
  open (recent vaults with a Read-only badge for folders from other apps,
  Create a vault with the name, the folder, and the profile step, and Open
  a folder), shared through a `VaultHost` interface for web and Android.
  Still to come: switching vaults from inside the app, sync setup, and the
  recovery kit step.

### Main layout
- Sidebar: folder tree (create, rename, move, delete), favorites or recent
  notes, tags. The profile decides: a flat profile hides the folder tree and
  shows saved views (filtered tables or lists over metadata, Bases-style); a
  folder-first profile shows the tree; a mixed one shows both.
- "New note" creates an object of a type (Note, Person, Project, Meeting,
  ...), each with a template, target folder, and default metadata; folder and
  values can use variables like `{{year}}` and `{{title}}`. Show where the
  note will land before creating it.
- Note area with tabs or history (back and forward).
- Side panel: outline (headings), backlinks, outgoing and unresolved links,
  properties (frontmatter), tags.
- Mobile: one pane at a time with clear back navigation; bottom or top bar
  for search, new note, and sync status.

### Editor
- Rich editing (Tiptap) with a source Markdown mode toggle.
- Headings, lists, task checkboxes, quotes, code blocks, tables, links,
  `[[wikilinks]]` with autocomplete, tags, embedded images and attachments
  (paste and drag and drop).
- Properties editor for frontmatter (keeps unknown YAML as text).
- Save state always visible: saved, saving, not saved (with the reason).
- The note changed elsewhere (another device, an agent, or another app)
  while being edited: show it and offer reload, compare, or keep editing
  into a merge.
- Files that are not UTF-8 text open read-only or as attachments.
- Android: a toolbar above the keyboard for Markdown actions.

### Finding things
- Quick open by note name (Ctrl+P), command palette.
- Search over all notes with highlighted passages; filters by folder and
  tag; results jump to the passage.
- Tasks view: open and done tasks across the vault, filters by folder, tag,
  and date.
- Move or rename with a preview of the links that will be updated.

### Sync
- A small status indicator everywhere: synced, syncing, changes waiting,
  offline or retrying, stopped (with the reason).
- Details: server, this device, last sync, error text, retry time.
- Conflicts: a list of conflict copies; side-by-side compare; keep one,
  keep both, or merge by hand. Never delete a version without the user.
- Devices: list, add by QR code, remove a lost or stolen device.
- **Device map (user request, December 6).** Settings shows the whole sync
  network as a picture, not only a list: every paired device (for example
  two PCs, a phone, a sync server) as a node. With direct sync (the mesh),
  devices are joined mesh style: connections active now in the accent
  color, connections that existed before but are not active in grey. With
  a sync server in use as well, the devices connected to that server sit
  inside a sphere around it. Each node shows its name, platform, last seen,
  and whether it is online now; removing a device starts from its node.
  Devices whose membership is unverified (see the recovery kit) are marked.
  Data available in the core (December 6): `MeshState::devices()` gives
  every device the vault has named (this one, members, removed ones),
  who admitted it, and this device's last completed session with it
  (time, local network, internet directly, or through the user's relay, and counts). A device's contacts with
  others are known only on that device; edges between two other devices
  are not shown yet. Platform and online-now are not recorded yet.
  Built on the desktop (December 7, `packages/ui/src/device-map.tsx`):
  this device in the middle, the other members around it, labels on the
  outer side; an accent line for a device seen in the last two rounds
  (a session ended then, not a promise it is reachable now, as Iris
  pointed out), grey for one seen earlier, dashed for a member never met
  from here (it still syncs through the others); a legend says so. The
  list below repeats it in words, with "Added by X" (or the recovery kit
  for the first device), a 16-hex fingerprint in groups of four, and the
  removed devices. The top bar pill stays one line: Synced, Waiting for
  your other devices, Only this device, Connecting, or Sync problem.
  Still to come: the sync-server sphere, platform, edges between two
  other devices, removing a device from its node, and pairing from the
  app; the web and Android shells reuse the component once they run the
  mesh.
- **Removing a device.** The removal screen names who approved each device
  and lists the devices the removed one approved, directly or through
  them, checked by default with "Also remove": a thief may have approved
  its own devices before the theft was noticed. It says plainly that the
  removed device keeps what it already copied, and gets nothing new.
- Notices: "the server was restored from a backup, this device sent back
  what it had"; a file too large to sync.

### Agents (MCP)
- Which agents have access: read or write, folder scopes, tokens (create,
  revoke; a token is shown once).
- Activity: the audit log of agent and sync writes, filterable by agent,
  note, and time, with a diff for each change.
- Recovery review: interrupted writes with the live, proposed, and
  displaced versions; acknowledge after review.
- Optionally highlight recent agent changes inside notes.

### Settings
- Appearance (theme, font, size, density), editor defaults, sync, agents,
  keyboard shortcuts, language (later), storage and privacy (E2EE, key
  export), about and version.

## States to design
- Empty vault, empty search, no tasks, no conflicts.
- Loading and first index of a large vault (thousands of notes).
- Errors: disk full, permission denied, "saved, but not confirmed on disk"
  (the write may not survive a crash), sync stopped, wrong vault key.
- Offline; read-only vault; web storage not persistent (ask the browser to
  keep data).

## Platform details
- Desktop: menus and shortcuts that fit Windows and Linux; window title
  shows the vault and note.
- Web: storage persistence prompt, browser storage limits, installable as an
  app.
- Android: back button, share-to-app (save text or a file as a note), small
  screens and landscape, background sync limits.

## Reserve space for later
- Note history (versions of one note).
- Share links for one note: read or edit, expiry, password, single use,
  revoke.
- Note graph (links and similar notes).
- Peer-to-peer sync status (direct, through your own device, or relayed).
- Hosted sync account and plan.

## What a draft should contain
- Static HTML and CSS (or similar) with the tokens as CSS variables.
- Desktop and phone widths, light and dark themes.
- A component sheet: buttons, inputs, lists, tree, tabs, dialogs, toasts,
  status badges, diff view, empty states.
- Synthetic sample notes only.
