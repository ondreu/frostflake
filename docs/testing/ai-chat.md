# AI chat: first slice (December 21, 2026)

User request: the AI workspace should be "the ultimate way to chat with your
PKM, or build and edit it with the help of AI". Decisions: any model
endpoint first; the key in this browser only; no dock until a model is set
up. Design: [docs/design/ai-workspace.md](../design/ai-workspace.md).

## What changed

- Settings → AI (provider, address, write-only key, model with the
  provider's list, AI changes mode, send the open note).
- The AI workspace chats: conversations kept on the device, streamed
  answers in Markdown with working wikilinks, activity rows for what the AI
  read, change cards with before/after, Apply / Discard / Undo, Stop.
- The dock returns once a model is set up, showing the same conversation.
- Tools run through the existing `NoteHost` calls; writes are proposed
  changes applied through revision-checked writes.

## Tests

- Unit: `packages/ui/tests/ai-chat.test.ts`, 16 tests: config keeps the
  key apart; readiness; key redaction; SSE parsing across split chunks;
  OpenAI-compatible and Anthropic streams with tool calls split over
  deltas; a refused key gives a sentence without the key; the agent loop;
  exact-match replace in bytes; path resolution; read-only refuses writes;
  Discard writes nothing; Apply changes only the passage and Undo restores
  every byte (UTF-8 frontmatter); a note changed after the proposal is not
  overwritten; append and create with Undo.
- Browser: `scripts/web_ai_chat_probe.mjs` (wired into
  `scripts/web_checks.sh`) against a fake OpenAI-compatible provider served
  by `page.route`; no real model is called. 8 checks: setup in Settings
  (key saved, never shown again, not stored with the config, sent only as a
  header; model list); the dock appears; read → card → nothing written
  before Apply → exactly the proposed bytes after Apply → Undo restores every
  byte; Discard writes nothing and the model is told; conversations persist
  across a reload; the key never appears in the page; a 401 that echoes the
  key reads as "The provider refused the key." with the key replaced;
  phone chat in read-only mode offers no write tools and sends no
  Authorization header.
- RED before: on `claude/ai-placeholders-1797875890` (09bc69b) the probe
  fails 7 of 8 checks (no Set up AI, no Settings → AI; only "the key never
  reaches the page" passes, trivially). GREEN after:
  8/8 in Chromium, light and dark.
- `scripts/web_ai_surfaces_probe.mjs` updated (Tools waits for a model,
  AI settings is live, Set up AI shown) 4/4; `web_shell.mjs` passes;
  all unit tests pass; web and desktop typecheck.

Scenarios run: synthetic two-note vault (OPFS) on desktop 1440×900 and phone
412×915, light and dark. Firefox not run locally.

## Screenshots

`ai-chat/before-*` (the disconnected workspace of #158) and
`ai-chat/after-*`: Settings → AI, the dock, a proposed change, the applied
change with Undo, and the phone chat, light and dark.

## Review fixes (December 21, second head)

Reviewer findings on #159: (a) the *Apply, then undo* mode wrote without an
Apply click; (b) note content went to the provider without the user seeing
it first; (c) the key was kept in plain text in localStorage.

- (a) The mode is gone; every change waits for **Apply**. A stored
  `writeMode: "undo"` reads as Ask first.
- (b) Consent cards: the open note, and every step's read or search
  results, wait for **Send**; **Don't send** withholds them and the model is
  told. Stop or a reload answers no.
- (c) The key is in memory and, when remembered, AES-GCM encrypted in
  IndexedDB under a generated non-extractable key; with no IndexedDB (the
  no-trace server mode) it stays in memory. It is never in localStorage.

Tests, RED on the previous head's sources (6 of 21 fail: the stored
auto-apply mode writes without Apply; the open note and read results reach
the model without consent; the key record and memory-only behaviour) and
GREEN after (21 of 21):
`the config never holds the key, and an old auto-apply mode reads as Ask
first`; `a remembered key is stored encrypted under a key that cannot be
exported`; `the key stays in memory only where nothing can be encrypted, or
when not remembered`; `results that carry vault content wait for consent;
declined ones never reach the model`; `the open note is sent only after the
user says yes, and not at all after no`; `a proposed change is never written
without Apply, even with the old auto-apply setting`.

Browser probe, 8/8 in Chromium, light and dark (twice each): only two
modes; the key nowhere in localStorage, one IndexedDB record with a
non-extractable key and no plain key bytes; nothing sent while a consent
card waits; the cards name the note and the size; **Don't send** keeps the
note out of the request; the remembered key works after a reload; a key not
remembered stores nothing; the phone's search results wait for consent.

Screenshots: `ai-chat/before-review-*` (Settings with three modes, the phone
chat sending at once) and `ai-chat/after-*` including `after-desktop-consent`
and `after-phone-consent`, light and dark.

## Rebased on main after #160 (December 21)

Conflicts resolved in `shell.tsx` (the side panel's inspector / AI-alone /
rail column now gets the chat props in both dock positions, and the AI
column, grip and rail button exist only while a model is set up),
`web_shell.mjs` (no AI-alone step without a model), `editor.tsx` and
`workspace.css` (both sides kept). The side-panel probe's "AI dock apart
from the inspector" check now sets up a model first, since the dock does not
exist without one. Runs on the rebased head, Chromium: side panel 15/15 and
AI chat 8/8 (light and dark), AI surfaces 4/4, `web_shell.mjs`, graph panel
8/8, hearth fixes, all unit tests (833). `after-desktop-ai-alone*`: the chat
dock alone in the right column.

## Second review fixes (December 21)

1. **A new provider address asks again.** A conversation remembers the
   address its turns went to and the vault content they hold (as consented).
   When the address in Settings differs, also after a reload, the next message
   first shows "Send to {new host}?" with the earlier items ("Earlier: …") and
   a line naming the earlier host. Nothing goes out while it waits; Don't send
   drops the earlier exchange from what the model gets (the conversation stays
   on screen). Only the trailing slash is ignored when comparing addresses.
2. **A failed write asks before it is sent.** A write tool's outcome is sent
   without asking only when it is one of the fixed answers (writing off,
   declined, "Done: the user applied this change."). Any other outcome (a
   failure names the note and can describe it) goes through the consent card
   as "Outcome of “{change}”" with the note's path.
3. **Readable links, a real Stop.** Note links in the chat use the note
   wikilink style (`--color-accent-ink`, underlined): contrast 6.1:1 in light
   (was 1.4:1 with `--color-accent`) and 8.9:1 in dark. Stop is a labelled
   secondary button with a square icon instead of a red ×.

Tests: `ai-chat.test.ts` "a new provider address asks again…" (yes and no,
across a reload) and "a failed write asks before its note path goes to the
model" (yes and no) fail on 342372e and pass now (23/23). The probe adds the
address-change flow after a reload, Stop's label and link contrast ≥ 4.5 in
both themes (9/9 light and dark). Screenshots: `before-fixes-*-consent*`
(pale links, × Stop) and `after-*`, plus `after-desktop-address-changed*`.
