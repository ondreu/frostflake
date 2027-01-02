# AI workspace: chat with the vault, and build it with the AI

Status: complete workspace built (December 22, 2026), waiting for the
Reviewer pass on its data-safety paths. The first slice is #159.

User decisions (December 22), from mockups the user approved as a whole:

- **How much the AI asks is the user's choice.** *Ask first* stays the
  default. *Ask once* asks once in each chat. *Don't ask* sends, searches and
  writes by itself. This replaces the December 21 rule "no write without
  Apply in every mode" for people who choose it. In every mode the chat lists
  each step, every change has Undo, and nothing is deleted for good.
- **AI that is not set up is invisible**: no dock, tile, menu entry or empty
  page. It stays findable in Settings and the command switcher. Someone who
  already has conversations keeps the tile. This replaces "the disabled
  starters stay until a model is set up".
- **Skills live in the vault**, in `.frostflake/skills/`, so they sync.
- **Agents work through the vault**, not only a model API: a message from any
  device reaches an agent by sync and its answer comes back the same way.
- **The AI is seen writing in the note**, with the app's own smooth caret.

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
  names no model), when it asks, and **Send the open note**. A plain sentence says what leaves the device and that nothing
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
| `packages/ui/src/ai-tools.ts`, `ai-tool-specs.ts`, `ai-tools-*.ts`, `ai-vault-tools.ts` | Tools over `NoteHost`, the host calls the app's own views use; a short everyday set goes with each message and the rest comes by group ([below](#tools-by-group-december-23)) |
| `packages/ui/src/ai-agent.ts` | The loop: stream, run tools, hold results that carry vault content until the user consents, feed them back (or a "withheld" note), until an answer (step limit 12); the system prompt |
| `packages/ui/src/ai-chat-store.ts` | Conversations on this device, one list per vault in IndexedDB (`pkm-ai-chats`, `ai-chat-disk.ts`), shared by dock and workspace; approvals; Undo |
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

## The complete workspace (December 22)

**Attachments.** The + in the message box adds notes, a folder, an image from
the device or an image from the vault. The consent card lists every item with
its size. A folder that does not fit names the notes left out. A device image
goes only to the model: it is not saved in the vault, nor in the kept
conversation. A model that refuses images is named in the chat.

**Skills** are Markdown files with a one-line `description` and the
instruction as the body. They run on the open note (Skills page, note menu),
on selected text (context menu) or by `/` in the message box. Saving is
revision-checked, other frontmatter is kept, and removal goes to the Trash.

**How much it asks** (Settings → AI): one preset sets three rows (sending,
changing notes, searching). *Never ask* for sending holds for one address:
another address starts with Ask first again. The consent card offers "Always
send to this server" only for `localhost`, `127.x` and `::1`; it is the same
setting. These are device settings and never sync.

**Writing in the note.** With Ask first the suggestion shows in the note, with
Apply and Discard below it. A change is saved once, by the same
revision-checked write as before, and only then does a caret marked AI play
the change back. Typing or clicking ends the playback at once; reduced motion
and the switch in Settings skip it. The bar under the note offers Show change
and Undo.

**Web research.** `web_search` asks the chosen service (Tavily, Exa, SearXNG,
Anthropic's own search, or keyless DuckDuckGo short answers and Wikipedia).
`read_page` opens only addresses that a search returned or the user typed, in
every mode, so a note's text cannot be carried out in an address the model
invents. The desktop app fetches pages itself, refuses addresses on the
user's own network, and cleans them with Defuddle (MIT); the web app reads
through the search service.

**Charts and pages.** `show_chart` draws bars or lines from the data the model
gives, with views, a tooltip and a table. `show_page` runs HTML in the
existing artifact sandbox without network. Both can be saved as a note or
added to Hearth.

**Create with AI** in Hearth's Add a card sends only the description. The card
is previewed with made-up data, next to the list of what it will ask for.
After it is added it is a foreign card like any other: Run and every prompt.

**Agents.** An agent is a program such as Claude Code, or one that connects
over MCP.

- Messages are immutable files, one per event, in `.frostflake/chats/`
  ([format](../format/README.md)), so two devices never write the same file.
  They sync end-to-end encrypted like everything else.
- `/claude do this` on a line of a note shows a Send button under the line.
  **The text alone never starts anything**, so an imported or synced note
  cannot give an agent work. The message holds the line and the note as it
  was; the note is not changed. Its state shows under the line and beside its
  chat in the list: Waiting, Working, Needs you, Done. These are not tasks.
- Who starts the agent: the desktop app while it is open, or
  `pkm-mcp agents /vault` on a server ("Your own agents" below). Program,
  arguments and folder live only in that device's own settings, never in the
  vault, so nothing synced can choose what runs. The program is started
  directly, without a shell, and gets the message on standard input.
- **A read-only vault is not written, not even by the service.** Every write
  asks first whether editing is on. While it is off, no agent is set up and no
  work starts. If editing is turned off during a run, the answer is kept in
  that device's own state file and written when editing is back on.
- One AI file that is damaged or over 1 MiB is skipped; the rest still show.
  The limit is the same on the web and in the desktop app.
- An agent already connected over MCP uses `list_chats`, `read_chat` and
  `append_chat_reply`. A read-only client cannot answer. A client limited to
  some folders sees none of the three, because a message can hold any note.
- Only messages from devices the agent's computer knows start it. Until
  December 30 whoever could write to the vault could.

| Module | Role |
| --- | --- |
| `ai-composer.tsx`, `ai-attach.tsx`, `ai-attachments.ts` | Message box, pickers, what is sent |
| `ai-thread.tsx`, `ai-chart*.ts(x)`, `ai-artifact.tsx` | The conversation and its cards |
| `ai-pages.tsx`, `ai-agents-page.tsx` | Agents, Skills, Connections |
| `ai-in-note.tsx`, `ai-writing.ts` | Suggestion, caret and bar in the note |
| `ai-research.ts`, `ai-clean-page.ts` | Search and pages |
| `ai-files.ts`, `ai-agents.ts`, `ai-skills.ts`, `agent-lines.tsx` | The three vault folders and the line in a note |
| `ai-card.ts`, `hearth-create.tsx` | Create with AI |
| `crates/pkm-core/src/ai_files.rs`, `crates/pkm-vault-fs/src/ai_files.rs` | The same rules and guarded file access in Rust |
| `crates/pkm-agents` | Starts agents, one job at a time per agent, with a time limit and Stop |

Checks: `packages/ui/tests/ai-workspace.test.ts`, `crates/pkm-agents/tests`,
and `scripts/web_ai_workspace_probe.mjs`, all with fake providers.

## Agents of the app, ready-made skills and a calmer chat (December 25)

User decisions (December 25): there is always one agent, "Frosty", and the user
adds any number, each with a name, instructions, provider, model and memory;
five skills come ready made and can be edited; the chat never jumps and always
says what it is doing; an artifact has one small menu instead of four buttons;
the "Agent work" board is gone, but a job that needs the user stays noticeable.

- **An agent** is a file in `.frostflake/assistants/` and its memory one in
  `.frostflake/memory/` ([format](../format/README.md)); both sync and go to the
  Trash. Frosty can be changed and set back, never deleted.
- **Its connection** is kept per device (`pkm-ai-agent:<vault>:<id>`) and, since
  December 26, offered to the other devices without the key (below): as in
  Settings, perhaps with another model, or its own address, model and key. The
  shared key never goes to an agent's own address, nor the other way round; a
  key is dropped when its address changes. An agent's ID ends in random letters,
  so a new agent never inherits a deleted one's memory or key.
- **What it may do** (Ask first and the rest) and web search follow Settings.
  How often it asks before sending belongs to its own address.
- **Memory.** `remember` and `forget` are change cards: Apply, Undo, and
  forgetting is asked about in every mode. The memory is vault content, so the
  consent card lists "What Frosty remembers" before it is first sent in a chat,
  again for a new line and for a new address, and shows the new lines. A yes for
  the whole chat ("Once a chat") does not cover lines that came later; "Never
  ask" does. Instructions are not asked about;
  the form says that they go with every message.
- **A chat keeps its agent.** Picking another one starts a new chat. Chats from
  before have no agent and go on with Frosty, as do those of a deleted one. If
  an agent's file cannot be read (too large, not text), nothing is sent: only a
  file that is really gone means Frosty. Such an agent or memory can still be
  moved to the Trash, unread and whole.
- **Ready-made skills** are `/shorten`, `/translate <language>`,
  `/meeting notes`, `/summarize` and `/sources`. They are in the app; editing one
  writes a file of that name, and removing the file brings the original back.
- **The chat holds still.** Markdown is drawn while it arrives instead of being
  swapped in at the end, the thread follows its end only while the reader is
  there, and the line over the message box always takes the same height.
- **Needs you.** Outside agents that wait are on top of the list, and the number
  is on the AI button, the dock and the phone's AI tile. A card that waits for
  the user in the chat counts too.
- **Errors** never hold a provider's own words, which may quote what was sent.
  They give the status and, where the failure is a known one, its name in the
  app's words.

| Module | Role |
| --- | --- |
| `ai-assistants.ts`, `ai-agents-page.tsx` | The agents' files and memory, and their page |
| `ai-doing.ts`, `ai-thread.tsx` | What is happening, and the thread that holds still |
| `canvas-card.tsx` (`CardMarkdown`) | Markdown while it is written, with Mermaid |

Checks: `packages/ui/tests/ai-assistants.test.ts`,
`scripts/web_ai_agents_probe.mjs` (a fake model that answers slowly; positions
are measured in every frame).

## Chats per vault, vault tools and MCP (December 23)

- **Chats belong to a vault.** Each vault has its own list on the device.
  Chats from before that stay untouched under the old key and are offered in
  every vault as "Older chats"; opening one moves it there. Provider, address,
  model and key can be shared by all vaults or belong to one.
- **What the chat can do** now matches the MCP server for canvases, drawings,
  artifacts, objects and tasks (`ai-vault-tools.ts`). They write through the
  same host as the app, with the same cards, Ask first, conflicts and Undo. A
  new object type cannot be undone, so it asks in every mode.
- **MCP** stands beside OpenAI-compatible and Anthropic as a provider: no
  model runs in the app; Settings shows one instruction to paste into one's own
  agent (`ai-connect.tsx`). `pkm-mcp` is built from source, and a vault kept by
  the browser cannot be opened by it.
- **No notes about sending.** The question before sending stays while it waits;
  nothing about it is left in the chat afterwards.
- **Small chat**: the whole conversation, the list of chats and New chat.

## Tools by group (December 23)

A message carries only `search_notes`, `read_note`, `list_folder`,
`create_note`, `replace_in_note`, `append_to_note`, `undo_last_change`,
`show_chart` (and web search when on). The model asks for more with
`load_tools`; a group stays loaded for that chat.

| Group | What it does |
| --- | --- |
| `find` | links, tags, files by kind, notes changed per day |
| `tasks` | list, add, edit, complete, make a note of one, move done ones to a note |
| `history` | versions (list, read, restore); Trash, restore, delete for good |
| `tables` | read and change Markdown tables, `csv` blocks and CSV files |
| `bases` | query, create, change |
| `comments` | list, add, change, remove |
| `daily` | today's daily note; capture to the Inbox and sort it |
| `types` | templates, properties, object types, change a note's type |
| `organise` | move a note or folder; rename a tag or property everywhere |
| `canvas`, `diagrams`, `artifacts` | canvases, drawings, Mermaid, pages |
| `home` | Home cards and pins |
| `files` | save an attached picture or a text file; read a PDF's text |
| `writing` | no tools: how callouts, links, blocks, properties and tasks are written |

Every write is a card, under Ask first, Ask once and Don't ask alike.
**Deleting, purging and changing many files at once ask even under Don't
ask**: Trash, delete for good, removing a comment, a Home card, a table row
or column, a canvas or diagram element or a base view, replacing text with
nothing, renaming a tag or property, moving a folder, moving done tasks out
of several notes, and an undo that removes a created file.

Limits:

- `undo_last_change` takes back changes of the same chat, while the window
  that made them is open. After a reload, versions and the Trash remain.
- A folder moves only into a folder that exists.
- The chat accepts only pictures as attachments, so `import_attachment` saves
  those or a text the model wrote.
- Moving one note also updates the links to it and is not counted as a bulk
  change.

### What the AI is told (December 24)

- `docs/ai-help/*.md` holds the help: writing, bases, diagrams, drawings, pages
  and Hearth. The formula help is made from `pkm-formula`, whose tests fail
  when a function has no description. The app gives a text when its group is
  loaded; MCP gives the same text from the tool `help`. A Rust test compares the
  app's generated copies (`ai-help-texts.ts`, `ai-artifact-texts.ts`) with the
  files; `UPDATE_AI_HELP=1 cargo test -p pkm-mcp help` writes them again.
- An argument a tool does not have is refused by name, with the ones it takes,
  in the app and over MCP. Before, it was dropped without a word.
- A new file's answer says where it is. A new or changed Mermaid block is drawn
  before the change is offered.
- Reading a CSV table gives formulas and their values; an edit answers with the
  new values and errors, so there is no recalculate tool.

The app and MCP differ in these, for these reasons:

| Only in the app | Why not over MCP |
| --- | --- |
| Drawing a Mermaid block before saving it | the server has no renderer; its help says to ask the user to look |
| Trying a card or page, and reading what runs on Hearth | see [Hearth](hearth.md#what-the-assistant-and-an-mcp-client-can-do-here) |

| Only over MCP | Why not in the app |
| --- | --- |
| Several changes as one previewed batch | the app shows a card with Apply for every change |

## Not yet

- A page or card cannot add a task to a note the user names: that would be a
  new permission. It can add a line to today's daily note or the Inbox.

- Desktop keychain storage for the key (desktop uses the same encrypted
  browser storage for now).
- An agent is started by the desktop app or `pkm-mcp`; the zero-knowledge
  sync server cannot start one, because it cannot read the messages.
- The AI probes run in Chromium only, not in the `web-firefox` CI job.

### Second review (December 21)

- Consent is per provider address. A conversation keeps the address it was
  sent to and what vault content it holds; a different address asks for that
  content again before the next message, and a no drops it from the model's
  history.
- Write outcomes other than the fixed ones (off, declined, applied) are vault
  content: a failure is asked about like a read.
- Stop is a labelled button; chat note links look like note wikilinks.

## AI and its settings (December 26)

- **A skill on a selection.** A chat started from selected text is bound to that
  passage (`ai-selection.ts`). Every write tool goes through the bound: an edit
  that reaches outside it is refused before a card is made, and so is any other
  change. The message shows "Selected text" with the first words. An outside
  agent only receives the text; the app cannot hold its own edits to it.
- **One list of agents.** Agents of the app first, then the ones outside it with
  Manage, Write to it and Remove. Connections lists servers and the web only.
- **Through a sync server the connection syncs, the key does not**
  (`ai-connection.ts`, format in [format](../format/README.md); between devices
  that sync directly see "Your own devices" below). Another device shows "Use this here?" with the
  whole address and a field for the key. Nothing is sent there before the yes. A
  new address asks again and drops the old key; until the answer the device goes
  on with the address in use. An agent with an address of its own sends nothing
  until it is answered. A new model at an accepted address is taken as it is.
- **What syncs.** Skills, agents, memory, chats with outside agents and
  connections. The app's own chats are kept on the device (IndexedDB `pkm-ai-chats`)
  and go to the user's own devices only.
- **A finished turn folds** (`ai-fold.ts`): its interim messages, reads and
  applied changes become one line, "3 steps, 1 change". Errors, changes that
  are not in the vault (waiting, failed, refused, undone), open questions, charts and artifacts stay in the open, and
  nothing folds while a turn runs.
- **Settings.** Sync: the status, then Frostflake sync (Planned), Mesh sync,
  Self-hosted. AI: Frostflake AI (Planned), Your own key, Your own agent. Each opens only
  its own settings. Agents, Skills, Connections and "When it asks" are under
  Workspace, and the settings search opens the page a setting is on.

Checks: `ai-selection.test.ts`, `ai-connection.test.ts`, `ai-fold.test.ts`,
`scripts/web_ai_devices.mjs` (two browsers, a real sync server, a made-up model)
and the `web_ai_*` probes.

## Your own devices (December 27)

A device that joins over direct sync and is the user's own simply goes on: same
provider, key, model, search and chats.

- **Whose device.** Both screens ask "Whose device is it?" before Join and Add;
  nothing is chosen beforehand. With a member whose app is older the new device
  asks right after joining. Settings → Sync shows the answer and changes it.
  Only when both devices call each other their own does anything go across. A
  device learns of a third one from an own device. "Someone else's" said on a
  device stays until it is changed on that device, whatever another one's clock
  says. The answers are in `pkm-own-devices` (`own-devices.ts`).
- **The setup** (`own-ai.ts`) is one record each for Settings, for an agent with
  its own connection and for the search service, with its key inside, so a key
  never comes apart from its address. The later record counts. Where nothing is
  set up it is taken at once. Where another address is in use the card "Use this
  here?" names the device and both addresses; until the yes the old one goes on
  and the new key is not used. Another search service is asked about in the same
  way, in the chat and in Settings → Workspace: the one here searches on with its
  key until the yes. A no is remembered. A key taken away by the user
  is taken away everywhere; a device that merely has no key takes none away.
- **Not sent:** what the AI may do (sending notes, changing them, searching),
  the choice of MCP, an address while it is typed, and SearXNG before it has an
  address. After a yes to another search service, "Never ask" is "Ask first" again.
- **localhost** means another machine on every device. The settings, the card and
  a failed answer say where the address was set up and what to enter instead.
- **Where keys are.** Each device keeps them in its secret store like typed ones,
  and the records too (`own-sync@<vault>`, encrypted). They are never in a file of
  the vault, in the log, in readable storage or in a message between tabs.
- **Settings** (`own-settings.ts`, December 29) are two records: one for all
  notebooks and one for the folders and the writing column of this one. `TRAVELS`
  in `settings-store.ts` says for every setting whether it is shared, and a new
  one does not compile without it. A record has each setting's value and time;
  the newest counts, and of two at once every device picks the same. Until a
  device that joined has heard the others it says only that it waits, so its
  defaults reach nobody; what it had chosen before gives way, what is changed
  after joining counts. The device that let the others in starts. When it is
  away or has an older app, the others settle among themselves after a minute.
  Names and values this version does not know are kept and passed on, not used.
  A removed device keeps what it has; let in again, it is a new one. A device
  with its own settings still passes on those of the others.
- **Chats** (`ai-chat-merge.ts`) are merged by turn, so two devices that write in
  one chat lose nothing; a deletion goes along, is kept for good and wins over an
  older copy. A chat that cannot be taken holds up none of the others. A chat
  on its way is at most 1,000,000 characters: long tool results are shortened
  first, and say so. Pictures stay on the device they were added on; the others
  show their names.
- **Removing a device** says that it still knows the keys, names the places where
  to make new ones, and that new keys reach the remaining devices by themselves.
- Both apps must be open at the same time. A sync server carries none of this.

Checks: `own-sync.test.ts`, `own-settings.test.ts`, `ai-chat-merge.test.ts`, `crates/pkm-mesh/tests/own_devices.rs`,
`crates/pkm-mesh-native/tests/own_devices.rs`, and `scripts/own_devices.mjs` (the
real Linux app and a phone-size browser).

## Your own agents (December 30)

A person connects an agent once and writes to it from every device of the
vault. User's request; the parts were there, hidden and set up by hand.

- **Connecting.** Settings → AI → Your own agent: pick Claude Code, Codex,
  Hermes or Another, read only or not, and copy one instruction. The agent runs
  the one command in it (`… connect claude VAULT --for KEY`), which finds its
  program, adds the MCP server to its settings and puts it on the list. No
  administrator rights and no file by hand; the form says when it arrived.
- **The list** (`ai-connected.tsx`) has every agent and MCP client: name,
  computer, when it was last here, read only or may change. One switch cuts it
  off: a running answer is stopped with its program, and the next MCP call is
  refused. A second one says whether a message starts it. Remove takes it off
  everywhere; only connecting again brings it back.
- **Chat.** Connected agents are in the picker beside the app's own. The chat
  says who is asked and where, and why nothing happens: cut off, not started by
  messages, computer away, Frostflake closed there, device not allowed yet.
  Failures say what to do and offer Try again. Claude Code and Codex report
  while they write; from another program every printed line is shown.
- **What a program printed as an error is never shown**, because it can hold a
  key. The chat gives the exit code and says to run it in its folder.

### Who may start a program

The computer with the agent decides alone, from files outside the vault
(`pkm-agents`, `registry.rs`): the program, its arguments, its folder (never
inside the vault), and the list of devices it listens to.

- Each device has a key pair that cannot be read out of the browser or app and
  signs its messages. The instruction carries the public key of the device it
  was copied on, so that one is known at once.
- Another device's first message waits. A device that is known shows "Allow"
  with the asking device's code, which the asking one shows too. A yes is a
  signature, so the agent's computer can check it. "Take back" ends it.
- Another person in the same vault can therefore write a message, a card or a
  device file, and start nothing. They can switch an agent off, as they could
  delete its files: that only takes away.
- A message starts a program once. It is noted on that computer, on disk,
  before the program starts; after a crash the message ends with a reason and
  is not run again. A card names its `runner`, so a second computer with the
  same agent name does not answer too.

A key is made only once the vault has an agent. A browser session of a vault
that stays on the server keeps nothing, so it has no key: messages from there
are shown and answered by hand, but start nothing, and the chat says so.

Limits: a cut-off made on another device is a file in the vault, so whoever
else writes to that vault can lift it, up to what the agent's computer allows;
one made on the agent's computer only that computer lifts. A synced vault is
as fast as its sync. A computer that vanished
without a word counts as away after 20 minutes; the chat says after 90 seconds
that it may be off or busy. Cutting off binds what goes through Frostflake,
not the account the agent runs under. One "Allow" is needed for each device,
also for your own.

| Module | Role |
| --- | --- |
| `ai-connect.tsx`, `agent-instruction.ts` | The form and its instruction |
| `ai-connected.tsx`, `ai-connected-list.ts`, `use-connected.ts` | The list |
| `agent-device.ts`, `agent-device-ask.tsx` | This device's key; Allow |
| `crates/pkm-agents` `registry.rs`, `trust.rs`, `run.rs`, `stream.rs`, `connect_command.rs` | The list, whose messages count, the run, the answer on its way, `connect` |
| `crates/pkm-mcp/src/identity.rs` | Who calls, and the refusal |

Checks: `crates/pkm-agents/tests`, `crates/pkm-mcp/tests/agents.rs`,
`packages/ui/tests/agent-device.test.ts` and
`scripts/web_ai_outside_probe.mjs` (computer, phone and a NAS with a fake
agent over a real sync server).
