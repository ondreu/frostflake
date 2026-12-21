# AI workspace: chat with the vault, and build it with the AI

Status: first slice built (December 21, 2026). Branch `claude/ai-chat`.

User decisions (December 21): the workspace should be "the ultimate way to
chat with your PKM, or build and edit it with the help of AI"; the first
backend is **any model endpoint** (an OpenAI-compatible server or Anthropic)
rather than only an agent over MCP; on the web the **API key lives in this
browser only, never synced**; while nothing can connect the dock **is not
shown at all**; the "Local only" chip is gone; the disabled starters stay
until a model is set up. AI writes follow the three-mode setting of
December 12 (`plan.md`), with **confirm before apply** as the default.

## What the user gets

- **Settings → AI**: provider (OpenAI-compatible or Anthropic), address,
  API key (write-only: once saved it is never shown again, only removed),
  model (typed, or picked from the provider's own list after **Check
  connection**; the app names no model), **AI changes** (Read only / Ask
  first / Apply, then undo), and **Send the open note**. A plain sentence
  says what leaves the device: the notes the AI reads go to the chosen
  provider; on a local server they stay on the network.
- **AI workspace** (tab, also the phone's AI tab): conversations on the
  left (new, search, reopen, delete), the chat on the right. The open note
  rides along as a removable chip. Answers render as Markdown with working
  `[[wikilinks]]`. What the AI looked at shows as quiet activity rows
  ("Searched "ice"", "Read Hub") with links to the notes.
- **Change cards**: every write the AI wants is a card with the exact
  before/after text. In *Ask first* nothing is written until **Apply**;
  **Discard** tells the AI it was declined. In *Apply, then undo* reversible
  changes are written at once with **Undo**; a change that cannot be
  reversed still asks first. *Read only* offers the model no write tools.
- **Dock** under the context panel, once a model is set up: the same
  conversation in compact form, for quick questions beside a note.
- **Stop** ends a running answer; a stopped turn leaves any open card
  unapplied.

## How it works

| Module | Role |
| --- | --- |
| `packages/ui/src/ai-config.ts` | Device-only config (`pkm-ai`) and key (`pkm-ai-key`, separate so the config never carries it); `redactKey` |
| `packages/ui/src/ai-providers.ts` | Streaming adapters for `/chat/completions` (OpenAI-compatible) and `/v1/messages` (Anthropic, with the browser-access header); one event stream of text, tool calls, done; errors as sentences without the key |
| `packages/ui/src/ai-tools.ts` | Tools over `NoteHost`: `search_notes`, `read_note`, `list_folder`, `note_links`, `list_tags`, `notes_with_tag`, `list_tasks`; writes `create_note`, `replace_in_note`, `append_to_note`, `move_note` as proposed changes |
| `packages/ui/src/ai-agent.ts` | The loop: stream, run tools, feed results back, until an answer (step limit 12); the system prompt |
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
from provider error text. The web app's CSP already allows `https:` and
`localhost`; a plain-HTTP server elsewhere on the network needs HTTPS (or the
desktop app). Local servers must allow the app's origin (CORS; for Ollama
`OLLAMA_ORIGINS`).

## Not yet

- Desktop keychain storage for the key (desktop uses the same device
  storage for now); an agent over MCP (Iris on the NAS) as a provider.
- Skills and Connections (still labelled Planned); attaching several notes
  or a folder; images.
- Running the chat probe in the `web-firefox` CI job (it runs in Chromium
  through `scripts/web_checks.sh`).
