# AI workspace: chat with the vault, and build it with the AI

Status: first slice built (December 21, 2026). Branch `claude/ai-chat`.

User decisions (December 21): the workspace should be "the ultimate way to
chat with your PKM, or build and edit it with the help of AI"; the first
backend is **any model endpoint** (an OpenAI-compatible server or Anthropic)
rather than only an agent over MCP; on the web the **API key lives in this
browser only, never synced**; while nothing can connect the dock **is not
shown at all**; the "Local only" chip is gone; the disabled starters stay
until a model is set up.

Review decisions (December 21, on #159): **no vault write without an
explicit Apply**, in every mode (the *Apply, then undo* mode is gone); **no
note content goes to the provider before the user has seen which notes and
how much, and pressed Send** (asked once per step of a reply); the key is
**encrypted at rest on the user's own device, and in memory only where that
is not possible** (the no-trace server mode), never in plain text.

## What the user gets

- **Settings → AI**: provider (OpenAI-compatible or Anthropic), address,
  API key (write-only: once saved it is never shown again, only removed;
  **Remember on this device (encrypted)**, on by default where the browser
  can encrypt it, otherwise kept until the tab closes), model (typed, or
  picked from the provider's own list after **Check connection**; the app
  names no model), **AI changes** (Read only / Ask first), and **Send the
  open note**. A plain sentence says what leaves the device and that nothing
  does before **Send**.
- **Consent cards**: before the open note or anything the AI read or
  searched goes to the provider, a card says "Send to *host*?", lists each
  item (the open note, "Read Hub", "Searched "ice"") with links to the notes
  and its size in characters, and waits. **Send** sends it; **Don't send**
  keeps it on the device and the model is told it was withheld. Stopping the
  reply, or closing the app, answers no.
- **AI workspace** (tab, also the phone's AI tab): conversations on the
  left (new, search, reopen, delete), the chat on the right. The open note
  rides along as a removable chip. Answers render as Markdown with working
  `[[wikilinks]]`. What the AI looked at shows as quiet activity rows
  ("Searched "ice"", "Read Hub") with links to the notes.
- **Change cards**: every write the AI wants is a card with the exact
  before/after text. Nothing is written until **Apply**; **Discard** tells
  the AI it was declined; an applied change that can be reversed has
  **Undo**. *Read only* offers the model no write tools. A device that kept
  the old *Apply, then undo* setting reads it as *Ask first*.
- **Dock** under the context panel, once a model is set up: the same
  conversation in compact form, for quick questions beside a note.
- **Stop** ends a running answer; a stopped turn leaves any open card
  unapplied.

## How it works

| Module | Role |
| --- | --- |
| `packages/ui/src/ai-config.ts` | Device-only config (`pkm-ai`); the key in memory and, when remembered, AES-GCM encrypted in IndexedDB (`pkm-ai-secrets`) under a generated non-extractable key, never in the config or localStorage; `redactKey` |
| `packages/ui/src/ai-providers.ts` | Streaming adapters for `/chat/completions` (OpenAI-compatible) and `/v1/messages` (Anthropic, with the browser-access header); one event stream of text, tool calls, done; errors as sentences without the key |
| `packages/ui/src/ai-tools.ts` | Tools over `NoteHost`: `search_notes`, `read_note`, `list_folder`, `note_links`, `list_tags`, `notes_with_tag`, `list_tasks`; writes `create_note`, `replace_in_note`, `append_to_note`, `move_note` as proposed changes |
| `packages/ui/src/ai-agent.ts` | The loop: stream, run tools, hold results that carry vault content until the user consents, feed them back (or a "withheld" note), until an answer (step limit 12); the system prompt |
| `packages/ui/src/ai-chat-store.ts` | Conversations on this device (`pkm-ai-chats`, last 50), shared by dock and workspace; approvals; Undo |
| `packages/ui/src/agent-dock.tsx` | Workspace, dock, change cards |
| `packages/ui/src/ai-settings.tsx` | Settings → AI |

**Write safety.** Every write goes through the existing revision-checked
host calls (`editNote` with byte patches, `createNote`, `moveNote`,
`deleteNote` to Trash for undoing a created note). A change is planned
against the revision the AI read; if the note changed before Apply, nothing
is written and the AI is told. Undo applies the reverse patch only while the
note still has the revision the AI wrote; otherwise it says to use the note's
history. Edits touch only the quoted passage (`replace_in_note` needs exactly
one match), so bytes outside it are preserved. Nothing is written to the
vault for the chat itself.

**Security.** The key is sent only in the request header to the configured
address, never rendered, logged or stored with the settings, and removed
from provider error text. At rest it is ciphertext: this keeps it out of
plain-text storage, backups and disk images, but code running in the page
could still decrypt it, as it could use it. The web app's CSP already allows `https:` and
`localhost`; a plain-HTTP server elsewhere on the network needs HTTPS (or the
desktop app). Local servers must allow the app's origin (CORS; for Ollama
`OLLAMA_ORIGINS`).

## Not yet

- Desktop keychain storage for the key (desktop uses the same encrypted
  browser storage for now); an agent over MCP (Iris on the NAS) as a
  provider.
- A standing "always send to this local server" choice, so a model on the
  user's own machine does not ask at every step.
- Skills and Connections (still labelled Planned); attaching several notes
  or a folder; images.
- Running the chat probe in the `web-firefox` CI job (it runs in Chromium
  through `scripts/web_checks.sh`).

### Second review (December 21)

- Consent is per provider address. A conversation keeps the address it was
  sent to and what vault content it holds; a different address asks for that
  content again before the next message, and a no drops it from the model's
  history.
- Write outcomes other than the fixed ones (off, declined, applied) are vault
  content: a failure is asked about like a read.
- Stop is a labelled button; chat note links look like note wikilinks.
