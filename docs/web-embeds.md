# Web embeds

Status: built on branch `claude/web-embeds` (December 9, 2026). User
requirements of December 9: websites can be embedded in notes and on canvas;
remote content (images from the internet and web embeds) loads by default,
with one setting to turn it off. This reverses decision 1 of
[attachments.md](attachments.md).

## What Obsidian does

`help.obsidian.md` was not reachable from the build session (its host is not
in the session's network allowlist), so the list below is from the Obsidian
Help pages as known before this work, not re-read today. It should be checked
against "Embed web pages" (`help.obsidian.md/embed-web-pages`), "Embed files"
and "Canvas" before the user relies on it.

| Obsidian | Source | Frostflake |
| --- | --- | --- |
| A raw `<iframe src="https://...">` in a note renders the page (Reading view and Live Preview). Some sites refuse to be embedded. | Embed web pages | Rendered through `WebEmbed`; only `src`, `width`, `height`, `title` are kept. |
| `![](https://www.youtube.com/watch?v=ID)` embeds the video. | Embed web pages | Rewritten to `youtube-nocookie.com/embed/ID` (also `youtu.be`, `shorts`, `live`, `embed`, `m.`, `music.`), `t=`/`start=` kept as `start`. |
| `![](https://twitter.com/user/status/ID)` embeds the post. | Embed web pages | `twitter.com`, `x.com`, `mobile.` rewritten to `platform.twitter.com/embed/Tweet.html?id=ID&dnt=true`. The rendering of that page was not seen (no network). |
| `![alt](https://host/image.png)` shows a remote image. | Embed files ("external images") | Loaded when the setting is on. |
| `![](https://example.com/page)` for a page that is not an image or a known provider: shown as a broken image, not as a page. | Behavior, not documented | Kept as an image (alt text when it fails), as in Obsidian. Use `<iframe>` or a canvas link card for a page. |
| Canvas "Add web page" makes a link card (`"type": "link"`) that shows the page in a frame; the page takes input once the card is selected. | Canvas | Same, see "Canvas" below. |

## Design

- `packages/ui/src/web-embed-url.ts` (pure, tested with `node --test`):
  `safeWebUrl`, `youtubeEmbed`, `xEmbed`, `embedForUrl`, `markdownImageEmbed`,
  `iframeEmbed`. This is the only gate for what a frame or a remote image may
  load.
- `packages/ui/src/web-embed.tsx`: the `WebEmbed` component (bar, frame,
  placeholder).
- Notes (`preview.tsx`): an HTML block that is exactly one `<iframe>` becomes
  an embed; a refused `src` shows "This embed's address is not allowed" and
  the raw text. Any other HTML block is still shown as raw text. A Markdown
  image to YouTube or X becomes an embed; any other remote image is an `<img>`
  with `referrerpolicy="no-referrer"` and `loading="lazy"` when the setting is
  on, and alt text plus a link when it is off.
- Canvas (`canvas-link.tsx`): a link card is a page card or a `WebEmbed` sized
  to the card; see "Sites that refuse framing".
- Hosts: `NoteHost.openUrl(url)` opens an http(s) address outside the app:
  desktop and Android through the `open_url` command (Rust re-checks the
  scheme, then the opener plugin opens the system browser); the web opens a
  new tab with `noopener,noreferrer`.

### The frame

```
<iframe src=… sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
  allow="fullscreen; autoplay; encrypted-media" allowfullscreen
  referrerpolicy="no-referrer" loading="lazy" title=…>
```

- **YouTube gets `referrerpolicy="strict-origin"`** (December 24, 2026): without
  a referrer its player answers "Error 153". It sees the app's address
  (`https://app.example/`), never a note's name. No other site gets one.
- **YouTube in the desktop app.** On Linux and macOS the window's address is
  `tauri://localhost`, which is no referrer. There `video_frame`
  (`web_page.rs`) serves one small page on 127.0.0.1 that holds the player, and
  the frame loads that. The server starts with the first video, answers only
  `/youtube/<id>`, checks the id and the Host header, and sends a CSP that
  allows nothing but the YouTube frame. Windows and Android have an http
  address and use the player directly.

- `allow-scripts allow-same-origin`: most embeddable pages (YouTube, X, maps)
  need scripts and their own cookies or storage. Together the two let a
  same-origin page remove its own sandbox, so they are safe only because the
  frame is never the app's origin: `safeWebUrl` refuses the app's origin
  (compared as URL origins, a trailing dot ignored), the Tauri hosts
  `ipc.localhost`, `tauri.localhost`, `asset.localhost`, and every scheme but
  http and https. Per host: the web app's origin is its own `https://` host
  (refused by the origin check); the desktop app is `tauri://localhost` on
  Linux and macOS (not http, so never matched) and `http://tauri.localhost` on
  Windows and Android (refused by host). The browser check asserts from inside
  the frame that it cannot reach the app's storage, DOM, or globals.
- `allow-popups`: links with `target=_blank` and "Watch on YouTube" work.
  Popups inherit the sandbox (no `allow-popups-to-escape-sandbox`), so some
  pages opened that way may misbehave; the bar's "Open in browser" is the
  dependable way out.
- `allow-forms`: search boxes and logins inside embedded pages.
- Not granted: `allow-top-navigation` (and `-by-user-activation`), so the page
  can never navigate the app; `allow-modals`, `allow-downloads`,
  `allow-storage-access-by-user-activation`; camera, microphone, geolocation
  (the `allow` attribute names only fullscreen, autoplay, encrypted-media).
- Alternatives considered: `sandbox="allow-scripts"` alone (opaque origin):
  safer, but YouTube and most sites fail without their own storage. No
  sandbox: rejected, since the frame could then navigate the app.

### Sites that refuse framing

A page that sends `X-Frame-Options` or `frame-ancestors` shows an empty or
error frame, and a cross-origin page cannot tell the app which (the `load`
event fires either way). So every embed has a bar with the title (or host)
and "Open in browser". **Decision: no load-timeout heuristic.** A timeout
would misreport slow pages and still miss refused ones.

On a canvas a link shows the page itself (user, December 26, 2026), and only a
site that refuses frames is a card, which says so:

- Well-known sites that refuse (`REFUSERS` in `web-embed-url.ts`) are cards on
  every platform.
- Desktop and Android ask the page itself (`page_card` in `web_page.rs`): its
  headers say whether it may be framed, its head gives title, sentence and
  picture. It uses the same guard as `fetch_page`: public addresses only, no
  cookies, a size and a time limit. The card stands there until the answer.
- The browser lets no page read another site, so on the web a site that refuses
  and is not in `REFUSERS` is a blank frame under its bar. "Show as a card"
  settles it for the site (`cardSites` in the settings) and "Show the page
  here" takes it back. Alternative: a probe on our server, which would tell it
  what is read.
- A page in a frame loads when its card comes into sight, so its site learns of
  the visit. The setting below stops that.
- **A native webview over the card on Linux: tried and left out** (December 26,
  2026, Tauri 2.13 with `unstable`, `Window::add_child` under X11). It does show
  a page that refuses frames, but it is a widget on top of the app's own page:
  it covers the board's menus, toolbars and dialogs and the side panel, is not
  cut off at the board's edge
  ([picture](testing/canvas-graph-2026-12-26/native-webview-spike.png)), and is
  placed by window coordinates, so it would have to follow every pan and zoom
  from outside the page. Tauri also puts its IPC object into the foreign page.
- With remote content off the card asks no site for anything and offers "Load":
  this one page, once, not remembered.
- An `<iframe>` written into a note stays a frame: it was asked for.

### Remote content setting

"Load remote content (images and web embeds)", a checkbox in Settings →
Editor, default on. It is an app setting kept on the device (localStorage key
`pkm-settings`, like the other settings), not a vault or profile setting: it is
about what this device sends over the network. When off: images show alt text
and a link; embeds show "Web embed from HOST not loaded." with a **Load**
button that loads that one embed for this view. Read by preview images, note
embeds, and canvas link cards.

### Canvas interaction

The frame has `pointer-events: none` (class `inert`) until its card is active,
so dragging cards, panning, and wheel zoom work over it. A card is active
while it is selected (focused, with writes on) or, read-only, after a click on
it; a click on the background or Escape makes it inert again. Alternatives:
always interactive (breaks panning over large cards, which is the common case),
or an explicit "Interact" button (one more control; may come with the
redesign).

### A sharp board in WebKit

In WebKit whatever has a layer of its own inside the scaled board has all of it
painted at 100% and enlarged: one video or page, and every card is blurred. So on
Linux (`LASTING_LAYER`) pages and videos stand in a second layer beside the board
(`floating.tsx`, `canvas-floats.ts`), and their card holds only the room for them.

- The second layer gets the camera's transform in the same step, so nothing lags.
- Each page is placed over its room, with the card's round corners, and cut out
  (`canvas-cutout.ts`) where a later card, a corner, a dot or a line's grip is over
  it: those are drawn on the board below. Menus, bars and guides are above both.
- The element never moves in the document, so a page is not loaded again and a
  video plays on when a card is chosen, moved or resized.
- Tab goes into it from its card and out to what follows the card; Escape returns
  to the card.
- Limit: a picture with see-through parts that lies on a page shows the page's
  empty card through them, not the page.
- Tried and left out: CSS `zoom` instead of a transform (WebKitGTK lays the page out
  wrong and blurs it). Other engines keep pages and videos in their cards.

### Content Security Policy

- Web (`apps/web/vite.config.ts`, a meta tag in the built page): adds
  `frame-src https: http:` and `img-src … https: http:`. `https:` also matches
  the app's own origin, so the URL check, not the CSP, keeps the app out of a
  frame. `http:` frames are still blocked as mixed content on an https page;
  they are kept for loopback tests and local servers.
- `deploy/web/Caddyfile`: the header stays `frame-ancestors 'none'` (a meta
  tag cannot set it); the page's meta CSP carries the rest.
- Desktop (`tauri.conf.json`): `frame-src https: http:` and the same `img-src`.
  The desktop app has no capability files and no `remote` URLs, so no remote
  origin is granted IPC. `scripts/desktop_embeds.mjs` asserts from inside a
  framed page that `__TAURI_INTERNALS__`, `__TAURI__`, and `ipc` are absent,
  that the parent's globals and document throw, and that an invoke request to
  `ipc://localhost` and `http://ipc.localhost` gets nothing back. Measured on
  WebKitGTK 2.52: `http://ipc.localhost` rejects ("Load failed");
  `ipc://localhost` never answers, because Tauri 2.13 (`Webview::on_message`)
  drops a request without the per-launch invoke key, which only the app's own
  frame receives. With the key, the request's Origin (the framed site) would
  still be refused by the ACL. The test treats "no answer in 10 s" as refused.

### Web server mode

The session origin's CSP is the same built page, so embeds are allowed by
policy. **Decision: remote content is off by default in web server mode**
(`SettingsProvider defaults={{ loadRemote: false }}`; its settings are in
memory, so every session starts off). The mode's promise is that the
borrowed browser keeps no trace of the vault; a third-party page in a frame
keeps its own cookies and storage under its own origin (partitioned by the
top-level site in current browsers), and the mode cannot control or clear a
third-party site's cookies (`Clear-Site-Data` covers only the session origin).
Each remote load also tells the third party that the vault was read, when,
and from which IP. The user can still turn it on for the session or press
Load on one embed. Alternative: follow the normal default (on), which the user
may prefer; it is one line to change. The storage guard is unaffected: a
framed page's storage is not the session origin's.

## Decisions made without the user

1. Embed parsing is in TypeScript, not in the Rust projection (pkm-syntax).
   The core already marks the block as `html` and the image as `image`; the
   URL rules are UI policy and change with providers. This keeps
   `pkm_web.wasm` unchanged in size. Alternative: an `embed` node in the core
   projection, shared with MCP, at a size cost.
2. The raw iframe is tokenized without a DOM, and only an HTML block that is
   exactly one iframe becomes an embed (an allowlist of one element and four
   attributes, as mermaid-view drops elements). The user's HTML never reaches
   any DOM. Alternative: DOMParser, as mermaid-view does; it would accept more
   shapes (an iframe inside a div) at the cost of parsing untrusted HTML.
3. Only YouTube and X are rewritten, as in Obsidian. Vimeo and others work
   through a raw iframe with their embed URL.
4. Sandbox, no timeout heuristic, canvas interaction, the setting's scope,
   and server mode's default: above.
5. `![](https://example.com/page)` stays an image, as in Obsidian (to be
   confirmed against Obsidian Help).

## UI hooks

For the redesign; markup is unstyled and reuses existing classes.

- `figure.web-embed[data-web-embed=HOST]`, plus `canvas-web` on canvas.
- `.web-embed-bar` with a `span` (title or host) and
  `button.secondary` "Open in browser".
- `iframe.web-embed-frame`, `.inert` while it ignores the pointer.
- `.web-embed-off` with a `p` and a "Load" `button`.
- `img.att-markdown[data-remote-image]` for a loaded remote image;
  `span.att-remote` with a link when remote content is off.
- `p.diagram-note` "This embed's address is not allowed: …" above the raw
  block.
- Settings → Privacy: "Load remote content (images and web embeds)".

## Verification

See [verification.md](verification.md) and the dated entry in `plan.md`.

## Not verified

- Obsidian Help was not reachable; the Obsidian column above is from memory.
- Real X pages were not loaded (no network in the checks; the checks assert
  the frame URL only). A real YouTube video played on December 24, 2026 from an
  http address, from `http://tauri.localhost` and from the page on 127.0.0.1.
- Popups from a framed page on desktop (WebKitGTK) and Android.
