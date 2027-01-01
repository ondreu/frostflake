# Attachments: open by type

Status: built on branch `claude/attachments-open` (December 9, 2026). User
requirements of December 9: images of all common formats open in the app,
both embedded and from the explorer; CSV opens in the existing grid; text and
code files open read-only as plain monospace text (a code editor comes
later); every other format opens in the system's default app on desktop and
Android, and as a download in the browser, with Open in a new tab where the
browser can show the type.

## Design

**One classification, in the core.** `pkm_core::file_kind`
(`crates/pkm-core/src/file_kind.rs`) gives a `FileKind`: `note`, `base`,
`sheet` (`.csv`, `.tsv`), `canvas`, `image {mime}`, `text {language}`, `pdf`,
`media {mime}`, or `other {mime}`.

- `classify_name(path)` uses the extension alone (case-insensitive). Listings
  use it and read no files.
- `classify(path, head)` also reads the first 512 bytes. Magic bytes win over
  a wrong extension. It recognizes PNG, JPEG, GIF, WebP, BMP, ICO, TIFF,
  ISO-BMFF (AVIF, HEIC/HEIF, MP4, M4A, QuickTime), PDF, and ZIP. A ZIP is
  further told apart as ODF (by its `mimetype` entry) or OOXML (by `word/`,
  `xl/`, or `ppt/`).
- A text extension whose head holds a NUL byte becomes `other`. A file with
  no extension is `text {plain}` when its head is UTF-8, `image/svg+xml` when
  its root element is `<svg`, and `other` otherwise.

Opening a file always uses `classify`. The web module exports it as
`pkm_file_kind`, and the desktop as the `file_kind` command.

**Listings.** `Vault::list_notes` (desktop, MCP `list_notes`) and the web's
`folderPage` now list every visible file. Non-note files come as
`{kind: "file", path, name, file_kind}`. The quick switcher, `list_paths`,
and canvas file cards stay notes-only.

**Reading.** In `pkm-vault-fs` (`src/attachments.rs`), `file_kind`,
`read_attachment(path, max)`, `read_text(path, max)`, and `external_path(path)`
share one validated open:

- the path is relative, made of normal components only, with no hidden
  component;
- the client's folder scope is checked;
- folders are opened without following symlinks;
- the file must be a regular file and not a symlink.

`external_path` also canonicalizes the file and the root and requires the file
to lie inside the root. Its result is the only path ever handed to the OS.
All of these only read, so they work on read-only external vaults.

**Host API** (`packages/ui/src/host.ts`), one implementation per host:

| Method | Desktop (`tauri-host.ts`) | Android (same file) | Web local-first (`browser-host.ts`) | Web server mode |
| --- | --- | --- | --- | --- |
| `fileKind(path)` | `file_kind` command | same | store bytes → `core.fileKind` | same, memory store |
| `attachmentUrl(path, mime)` → `{url, release}` | `read_attachment` bytes → Blob → object URL; release revokes | same | OPFS/IndexedDB bytes → object URL | `ServerSession.objectUrl`; release goes through `releaseUrl`, and a wipe revokes the rest |
| `convertImage(path)` | `decode_image` → PNG object URL | same | `null` | `null` |
| `readText(path)` | `read_text` (2 MiB) | same | bytes → strict UTF-8 (2 MiB) | same |
| `openExternal(path)` | `open_external`: the default app through the opener plugin, called from Rust | `open_external` returns `{how: "android", path, mime}`, and `window.FrostflakeOpener.open` sends an ACTION_VIEW intent | download through an `<a download>` object URL | the same, with the session's object URL |
| `revealInFolder` | `reveal_in_folder` (selects the file) | `null` | `null` | `null` |

`openExternalLabel` and `canOpenInTab` let the UI name the action ("Open with
default app", "Open with another app", "Download").

**Views** (`packages/ui/src/attachments.tsx`), routed from `openPath` in
`editor.tsx`:

- image → `ImageView`: fit to the window, Full screen through `fullscreen.tsx`,
  open with another app, and Show in folder.
- text → `TextView`: a read-only `<pre>` with the language hint.
- sheet → the existing grid (`sheet.tsx`), now also for `.tsv`, which the
  core's delimiter detection reads.
- media → `MediaPage` (`sound-embed.tsx`): the player notes and canvases have,
  and `ExternalFile` under it. See "Sound and video" below.
- pdf, other → `ExternalFile`: name, type, and the external action;
  in the browser also Open in a new tab for PDF, audio, and video.

**Embeds** (`preview.tsx`):

- The syntax projection emits `embed` spans (`![[x.png]]`, `![[x.png|300]]`,
  `![[x.png|300x200]]`) and `image` spans (`![alt](src)`).
- An embed or wikilink is resolved with `resolveLink` among every visible
  file on the desktop, Android, and the web. `[[doc.docx]]`, `[[folder/doc.docx]]`,
  `[[photo.png]]`, and `[[report.pdf]]` reach the existing file; `[[Note]]`
  still reaches `Note.md`, and a missing name still reports missing. Images
  render through `AttachmentImage`; other embeds keep the previous wikilink
  rendering.
- A Markdown image with a vault-relative or note-relative path (percent-decoded,
  `..` may not leave the vault, no hidden folders) renders the same way.
- Clicking an embedded image shows it large over the note; its bar opens the
  image view. How embeds look and work: `docs/design/note-embeds.md`.

**Sound and video.** One player everywhere: a note, a canvas card and a file's
own tab. A file of any size is played piece by piece and never held in memory:

- Windows, macOS and Android: the app's own address (`vaultvideo`, `video.rs`),
  which answers with at most 2 MB at a time.
- Linux: WebKitGTK's player opens no address of an app's own, so the app serves
  the open file to itself (`media_server.rs`): 127.0.0.1 only, a free port, and
  for each opened file an address with 32 random bytes that ends when the file is
  closed, the page is loaded again or another vault is opened. The address stands
  for one file; no path is taken from a request, and the vault checks the path,
  the read scope and links at every seek. A request that names another host, or
  that says it comes from a page on the web, an artifact or a frame, gets the
  same bare 404 as a wrong address. Nothing is logged. The rest of the device can
  reach the port, as with every local server; the random address is what keeps
  other programs out, and a program of the same user can read the vault anyway.
  Windows and Android do not use it: their own scheme works, and Android allows
  no plain http.
- Web: an object URL of the `File` itself, which the browser reads from the disk
  as it plays. A browser that keeps the vault in IndexedDB has no such file: 64 MiB
  there, as for every attachment.
- What does not play says which codec is missing (`video-codecs.ts`), also when
  the player gives the sound without the picture, and is a file to open with
  another app.
- WebKitGTK sometimes stands still when a file of 80 Mbit/s or more plays on after
  a jump, with any server. The player notices and starts it again (`unstick.ts`),
  twice at most until it has played for a while.
- GStreamer reads only the first 2 GiB of a WAV file (3 h 6 min of 48 kHz stereo).
- WebKitGTK now and then takes an Ogg file for one of no length. The player then
  loads it again, which gives the right one.

**Recording sound.** The file is Ogg Opus, mono, 48 kbit/s (about 21 MB an hour);
each of its pages stands alone, so a file that was cut off plays up to there. AAC
in `.m4a` only where a browser records no Opus or cannot play it from Ogg, and
`.aac` from quick capture on Android 9 and older.

- *Until it is saved* it lies outside the vault on this device and never syncs:
  `recordings/` in the app's private data folder (`recordings.rs`, only for the
  user, each with a lock), or the browser's own database `frostflake-recordings`
  (`recordings.ts`, a Web Lock). Sound goes there every second and is on the disk
  before the next piece, so a crash or a power cut takes the last one or two
  seconds. It is removed only once the vault has the file (through the same import
  as every attachment), when the user deletes it, or with its vault. A temporary
  session keeps it in memory and says so.
- *Web, Windows, Android*: the browser's `MediaRecorder` (`microphone.ts`). Its
  WebM is repacked into Ogg as it comes in (`ogg-opus.ts`), without encoding again.
- *Linux*: WebKitGTK's own recorder gave no Opus and empty MP4 files, so the app
  records with GStreamer, which the web view needs anyway (`microphone.rs`, opened
  at run time). It needs the base and good plug-ins and the one for PulseAudio or
  PipeWire; the AppImage and the Flatpak bring them. What the computer plays is
  listed as a source too and is never taken for a microphone.
- *Quick capture on Android* records with Android's own recorder (`Recording.kt`)
  into the capture, so a cut-off recording goes to the Inbox with it.
- *In the background of a phone* the recording pauses and says so: Android gives
  the microphone to an app behind others only with a microphone service and its
  lasting notification. The screen stays on while it records.
- A full disk or browser ends the recording and keeps what there is. A browser that
  keeps the vault in IndexedDB takes attachments up to 64 MiB, about 3 hours: the
  recording ends by itself there, says why and is saved.

**Images the webview cannot decode.** `AttachmentImage` first gives the
webview the original bytes. On the `<img>` error event it asks the host once
for `convertImage`. On desktop and Android, `decode_image` runs
`pkm_image::to_png` (`crates/pkm-image`, native only, pure Rust `image` crate
with png, jpeg, gif, webp, bmp, ico, and tiff) on a blocking thread. It
refuses input over 64 MiB and images over 100 megapixels before decoding, and
scales to at most 4096 px on the long side. When conversion fails or is not
available, the alt text, the reason, and an "open with another app" button
show.

Measured on Ubuntu 24.04 WebKitGTK 2.52: the library links libwebp but no
libavif, libtiff, libheif, or libjxl, so TIFF, AVIF, and HEIC do not decode
natively there. TIFF converts. AVIF and HEIC open in the default app (see
decision 4).

## Security

- SVG is only ever an `<img>` source, where scripts never run. It is never
  inlined, put in an `<object>`, or opened in a tab. The browser check puts an
  SVG with `<script>` and `onload` in a vault and asserts neither ran.
- No `data:` URLs are made for attachments. Every view releases its object URL
  on close or path change, a late result is released at once, and server mode
  also revokes on wipe.
- Open in a new tab is offered only for PDF, audio, and video. A blob document
  has the app's origin, so an image (SVG), HTML, or text file is never opened
  as a document.
- A plain `.html` file opens as a page in the panel, in a frame with
  `sandbox=""`: no scripts, no origin, no forms, no windows. Before that
  `html-page-document.ts` takes out scripts, handlers, frames, `<base>`,
  `<meta http-equiv>` and links to anywhere but the page itself, and puts in a
  policy that allows only its own styles and `data:` pictures and fonts, so the
  page can ask no server for anything. **Source** shows the file as it is. Its
  scripts wait for **Run scripts** and then run in the artifact sandbox
  ([artifacts](design/artifacts.md)), for this session only, with the same
  questions for anything in the vault; **Stop scripts** takes all of it back.
- Remote images load by default since December 9 (decision 1, user decision),
  with `referrerpolicy="no-referrer"` and `loading="lazy"`, through the URL
  check in `web-embed-url.ts`; the setting "Load remote content (images and
  web embeds)" turns them off. The web and desktop CSPs allow `img-src https:
  http:` for that ([web-embeds.md](web-embeds.md)).
- The default app gets only a path from `Vault::external_path`, opened with the
  opener plugin's `open_path` from Rust. The webview has no opener capability,
  and no command line is ever built. Tests refuse `..`, absolute paths,
  `a/../b`, hidden folders, out-of-scope paths, directories, and symlinked
  files or folders inside or outside the vault.
- Server mode writes nothing to browser storage. Bytes come from the session's
  memory store, and the storage guard checks in `web_server_mode.mjs` still
  pass.

## Decisions made without the user

1. **Remote images in notes load by default** (user decision, December 9,
   2026, reversing this note's first choice of never loading them). The
   setting "Load remote content (images and web embeds)" (Settings → Privacy,
   an app setting on the device) turns them off; then the preview shows the
   alt text and a link that opens in the browser. Web server mode starts with
   it off. Loading a remote image tells its server that, when, and from where
   a note was read; the referrer is not sent. See
   [web-embeds.md](web-embeds.md).
   - Earlier choice: never load. Alternatives: a per-vault setting; a
     click-to-load placeholder per image.
2. **Desktop bytes travel over IPC into a blob URL**, the same lifecycle as the
   web.
   - Alternatives: Tauri's asset protocol, which needs a filesystem scope that
     follows the open vault and exposes absolute paths to the webview; a custom
     `attachment://` scheme handler, which avoids the copy but is a second
     reading path to secure. Sound and video do not go this way since
     December 29, 2026 (see "Sound and video").
3. **Webview first, conversion on error.** No per-platform format list is
   kept, since distributions build WebKitGTK with different decoders.
   - Alternative: a static list per platform, which would be wrong on some
     distributions.
4. **AVIF and HEIC are not decoded natively.** Both need C libraries (dav1d or
   libaom; libheif with its codec and patent questions) on every target,
   Android included. Where the webview lacks them, the file opens in the
   default app with a message. Android WebView decodes AVIF natively.
   - Alternative: link dav1d and libheif behind a feature.
5. **Limits:** 64 MiB for an attachment loaded into the webview (sound and video are played from the disk and have none). An import is copied piece by piece: no limit in the desktop app, 1 GiB in the browser's own folder and a picked one, 2 GiB for a file shared on Android, and 64 MiB in a vault opened from a server or kept in IndexedDB. Files over 100 MiB do not sync. 2 MiB for a
   text view, 4096 px and 100 megapixels for conversion. Larger files still
   open externally.
6. **An unknown or missing extension lists as `other`**, and opening sniffs the
   bytes. A listing never reads files.
7. **Android shares a copy.** Tauri keeps app-storage vaults in
   `<dataDir>/vaults`, outside `filesDir`, so the bridge (FrostflakeOpener)
   checks that the canonical path is under `dataDir/vaults`, copies the file to
   `cacheDir/open/`, and grants read access to that copy through a FileProvider
   (`cache-path`).
   - Alternative: a `files-path` with `../vaults/`, which FileProvider may
     refuse.
8. **Show in folder** selects the file in the file manager on desktop (the
   opener plugin's `reveal_item_in_dir`). It is not offered on Android or the
   web.
9. **`.tsv` opens in the grid.** The core's sheet parser already detects tabs.
   `base` is a kind of its own, since `.base` files exist.
10. **Embed syntax:** `![[x|300]]` and `![[x|300x200]]` work. The three-part
    form `![[x|alt|300]]` is not parsed as an embed by the vendored comrak fork
    (`wikilink_component` stops at the second `|`), so it shows as text. The
    projection handles it once the parser does.

## UI hooks the redesign must style

All are unstyled except `.att-image` (`max-width: 100%; height: auto`) and
`.att-text` (`overflow: auto; margin: 0`) in `ui.css`. Existing classes
(`note-header`, `crumbs`, `secondary`, `ghost`, `notice`, `wikilink`,
`fullscreen*`) are reused.

| Class | Element | Meaning | Actions |
| --- | --- | --- | --- |
| `att-view` | `section` | An opened attachment in the editor area (header and view) | — |
| `att-image` | `img` | Any attachment image, fitted to its column | — |
| `att-embed` | `img` | An embedded `![[...]]` image (also `att-image`); `width`/`height` from the embed size | click or Enter enlarges it over the note |
| `att-markdown` | `img` | A local Markdown `![](...)` image (also `att-image`) | click or Enter enlarges it over the note |
| `att-pending` | `span` | Still resolving or loading; shows the alt text or label | — |
| `att-broken` | `span` | The image could not be shown: alt text, reason | `openExternal` |
| `att-remote` | `span` | A remote image that is not loaded: alt text and a link | the link opens in the browser |
| `att-missing` | `span` | The embed or image target is not in the vault (a `file-row` that says so) | Edit link |
| `att-image-view` | `div` | Image view: image, actions, message | Full screen, `openExternal`, Show in folder |
| `att-text-view` | `div` | Text view: language caption, error, text | — |
| `att-text-language` | `p` | The language hint (also `secondary`) | — |
| `att-text` | `pre` | The read-only text | — |
| `att-external` | `section` | A file opened elsewhere: name, type, actions, message | `openExternal` (`openExternalLabel`), Open in a new tab (`canOpenInTab`, PDF and media only), Show in folder |
| `att-name`, `att-type` | `p` | File name and MIME type in `att-external` | — |
| `att-actions` | `div` | The button row of the image view and `att-external` | — |

The explorer shows files with the existing row markup and the `file` icon,
with their extension. The redesign may want icons per kind (`file_kind` is on
each entry).

## Tests

- Classification: `crates/pkm-core/src/file_kind.rs` covers every kind, the
  magics, wrong extensions, empty files, ODF/OOXML, SVG, and no extension. The
  web export is covered in `crates/pkm-web/tests/file_kind.rs` and
  `scripts/web_core_abi.mjs`.
- Syntax spans: the `crates/pkm-syntax/src/unit.rs` tests (embed sizes,
  labels, ranges, Markdown images).
- Vault reads, listing, and `external_path` refusals:
  `crates/pkm-vault-fs/src/attachments.rs` and `src/listing.rs`. Desktop
  resolution and attachment link targets:
  `apps/desktop/src-tauri/src/attachments.rs`.
- Conversion: `crates/pkm-image` (synthetic TIFF and BMP round trips,
  downscaling, garbage input, a 20000×20000 header refused before decoding,
  truncated input).
- Browser (`scripts/web_attachments.mjs`, in `web_checks.sh`):
  - PNG, BMP, GIF, WebP, JPEG, and SVG embeds load with a nonzero natural
    size, and `|40` sets the width;
  - the SVG's script and `onload` do not run;
  - no request goes to the remote image's host;
  - explorer image view and full screen, JSON as text, CSV still in the grid;
  - a docx downloads with the exact bytes;
  - every embed's object URL is revoked after leaving the note.
- Server mode: an embed renders through the session's object URL
  (`web_server_mode.mjs`).
- Desktop window (`scripts/desktop_attachments.mjs`, in `desktop_checks.sh`):
  PNG and converted TIFF embeds and views, a JSON text view, and the external
  action shown for a docx. See `docs/verification.md` for the run.

## Verified

- **Android (December 9, 2026).** Built the x86_64 debug APK, installed it on
  the `pkm_test` emulator, and opened attachments from an app-storage vault.
  - `doc.docx` opened from the explorer. The system started
    `ActivityTaskManager: START u0 {act=android.intent.action.VIEW
    dat=content://cz.frostflake.desktop.open/open/doc.docx
    typ=application/vnd.openxmlformats-officedocument.wordprocessingml.document
    flg=0x3000001 cmp=cz.frostflake.desktop/.TestViewerActivity}`.
    The throwaway viewer logged `authority=cz.frostflake.desktop.open
    grantRead=true flags=0x3000001`, read 319 bytes, and computed SHA-256
    `234fe1b5f368c16fd6b82be00dc015cb5fd887b95de7e6f218e62b157d578d53`,
    which equals both `vaults/Smoke/doc.docx` and
    `cache/open/doc.docx`; the vault file was unchanged before and after.
  - The `.open` provider is the distinct class
    `FrostflakeOpenProvider`; Android collapses two providers with the same
    `androidx.core.content.FileProvider` class, which left only `.fileprovider`
    registered and made the viewer reject the `.open` URI.
  - A symlink `escape.docx` inside the vault pointing to
    `/data/local/tmp/pkm-attach/outside.docx` was refused by
    `window.FrostflakeOpener.open`: it returned `false`, no viewer log
    appeared, no `ACTION_VIEW` started, and `cache/open` stayed absent.
  - The embedded `photo.png` rendered in-app as
    `img.att-image.att-embed` with a `blob:` URL; no intent was involved.
  - With the test viewer disabled, the same docx showed
    `No app on this device opens this file type.` and no `ACTION_VIEW`
    started.
  - `scripts/android_test_viewer.sh` adds the throwaway viewer only for this
    verification; it is not part of the app or the production patch.
- **Windows.** `external_path` canonicalizes to a `\\?\` path. Whether the
  opener plugin accepts that form is not tested. If not, strip the prefix
  (for example with the `dunce` crate).
- **PDF in a new tab** in the browser under the app's CSP (`object-src
  'none'`): the blob document inherits the policy, so Chromium's PDF viewer
  may be blocked. Not tested: headless Chromium has no viewer. Download always
  works.
- EXIF orientation is not applied when converting.
- **Lazy attachments in web server mode.** The session keeps attachment
  metadata and materializes the bytes when a view opens the file; notes,
  bases, and canvases remain eager. `objectUrl` refuses a file that would
  exceed the session memory budget with a typed `too_large` error, and browser
  rename/delete of an unopened file goes through the engine without fetching
  its blob. The pre-lazy attachment baseline was not measured.
- **Lazy attachments in web server mode are out of scope.** The session still
  loads every file at start.
- **Android CSV** was not exercised in this run (optional).
- **Android note-link resolution.** In `Smoke.md`, the exact link text
  `[[doc.docx]]` displayed "No file named “doc.docx” yet." while the same file
  opened from the explorer. This is recorded for the coding session, not fixed
  here.

## Annotations (December 23, 2026)

What the person sees is in [ui-spec.md](ui-spec.md) under "Annotations".

- **Writing.** `replaceAttachment` replaces a whole file only while its SHA-256
  is still the one that was read (`readAttachment`); otherwise it returns the
  typed `conflict` and writes nothing. Before that the bytes it replaces go into
  the local snapshot store and are read back; when that fails, or there is no
  store, it answers `original_not_kept` and writes nothing. Only a marked copy,
  whose original is another file, is written without (`ownCopy`).
- **Versions.** A snapshot row made this way has `next`, the hash written in its
  place, and `origin`, the hash of the original. `attachmentVersions` follows
  them, so a renamed file keeps its history. Rows of kind `original` are never
  pruned, nor is the last such row of a file. The history is per device: it is
  not synced, and marks made elsewhere can be read but not changed here.
- **Links to an annotation.** `annotation` is its object number, as in Obsidian;
  `mark` is a hash of its kind and place (`pdf-annotations.ts`). The mark finds
  it when another program renumbered the objects, and keeps another annotation
  with that number from being shown for it. One that was moved counts as gone.
- **Pictures.** The marks, the crop and the original's name and hash are stored in the
  edited file: an `iTXt` chunk in PNG, an `APP9` segment in JPEG, an `FFed`
  chunk in WebP. The original comes from the version history, or for a copy from
  the file beside it. A marked JPEG has no EXIF; the original keeps its own. A blurred part
  is stored as a place, never as the pixels it hides. If the original is moved
  or missing, the edited picture is the new base and the page says so.
- **Blur** keeps the rounded average colours of large blocks. For a secret,
  cropping it away is stronger.
- **PDFs.** pdf.js appends the annotations as an incremental update; notes are
  then turned into standard `/Text` annotations in the appended part only.
- **Same family.** The file as it is now and the new bytes must both be a
  picture, or both a PDF: a note is refused even at its right revision
  (`not_replaceable`), in the browser and in the native vault.
- **Unsaved marks** live in `open-files.ts`, not in the page that draws them, so
  they outlast it. `embed-places.ts` finds the picture's place in the note's
  text and changes it by the normal revision-checked edit, whether the note is
  open or not; when the place is not certain, nothing is written.
- **Code.** `file-tab.tsx` and `file-opening.tsx` load with the app;
  `picture-page.tsx` and `pdf-page.tsx` load when a file opens.
