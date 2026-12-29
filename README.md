<h1><img src="assets/brand/frostflake-cover-final.svg" alt="Frostflake. Preserve your thoughts. Crystallize your knowledge."></h1>

Notes, tasks, tables, drawings and a daily journal in one fast app, for your
computer, your phone and your browser. Your notes are plain files on your own
disk. No account, no subscription, no lock-in.

> **Alpha software.** Frostflake changes every day and has rough edges. Keep a
> backup of any vault you open with it. What to expect is in
> [Known limitations](docs/releases/known-limitations.md).

![A trip with its properties and tasks, and the notes that link to it](docs/images/note.webp)

Type `/upload` in a note to add files from your device. Images, videos,
audio and PDFs appear in the note. Other files get links. On a phone,
`/photo` opens the camera. A file with the same name gets a number.

## Why Frostflake

- **It is complete.** Tasks, databases, spreadsheets, canvas, drawings, PDF
  notes and sync are part of the app and made to work together. You do not
  assemble it from plugins and hope they survive the next update.
- **It feels like a modern editor and keeps plain files.** You see the finished
  page, never the markup. Underneath is a readable Markdown file that will
  still open in twenty years, with or without Frostflake.
- **Folders or objects, your choice.** Keep notes in folders, or give them types
  such as Book, Person or Trip and see them as a table, board or calendar.
  Either way they stay files, not rows in somebody's database.
- **It is careful with your words.** An edit changes only the part you
  touched. Deleted notes wait in the Trash and earlier versions are kept on
  the device. When two devices change the same note, the changes are merged,
  and if that is not possible, Frostflake asks instead of guessing.
- **Private sync, without a service.** Notes are encrypted before they leave
  your device. They travel straight between your devices or through a small
  server of your own.
- **AI that asks first.** Connect the model you like, or none. It shows you
  every change before it is made, unless you decide otherwise.

<table>
  <tr>
    <td><img src="docs/images/books.webp" alt="Books on a board, by reading status"></td>
    <td><img src="docs/images/hearth.webp" alt="Hearth, the home page, with cards for tasks, notes, a quick note and today"></td>
  </tr>
  <tr>
    <td><img src="docs/images/graph.webp" alt="The graph of linked notes"></td>
    <td align="center"><img src="docs/images/phone.webp" alt="The daily note on a phone" width="210"></td>
  </tr>
</table>

## Features

- **Editor.** Blocks you can drag, tables, callouts, math, diagrams, embeds,
  comments and properties. The source is one click away.
- **Links.** Backlinks, a graph, and similar notes found for you.
- **Objects.** Types with their own properties and template, shown as a table,
  list, cards, board, gallery, calendar or timeline. Many ready-made ones are
  added in one click. A new object opens at once, and a template can fill in the
  date, the title and more by itself. A note can have a cover and a picture.
- **Tasks.** Write them in any note, with dates, priorities and repeats, and see
  them all as a list, a board or a matrix.
- **Daily notes and Inbox.** A page for every day, and one place for quick
  captures that you sort later by your own rules.
- **Spreadsheets.** CSV tables with some 150 of Excel's functions, filters, and
  Excel files in and out. You are told what a file cannot keep before it is saved.
- **Canvas and drawings.** Lay notes out on an endless board, or sketch by hand.
- **Pictures and PDFs.** Draw, highlight, write and blur, in the same file. The
  original is kept in its version history, and a mark in a PDF can be linked
  from any note.
- **HTML files.** A saved page opens as a page, and its scripts run only if you
  allow it.
- **Search.** One search over names, text, tags and properties. Search by
  meaning runs on your own device.
- **Hearth.** A home page made of cards, which you or an AI can build. A card can
  follow a page in your notes and always shows its newest version.
- **Pages that work with your notes.** Ask the AI for a page, such as your
  projects as a solar system. Once you allow it, you can tick off and drag tasks
  in it, and undo each step.
- **Looks.** Light and dark, and more than thirty colour themes.
- **Export.** A note as a carefully typeset PDF, with a preview where you move
  the page breaks, and the whole vault as one ZIP.
- **Import.** Bring a folder of Markdown or an export from another app. You see
  a preview first, and an honest list of what could not be carried over.

## Platforms

| | Linux | Windows | Android | Web |
| --- | :-: | :-: | :-: | :-: |
| Notes, objects, tasks, tables, canvas, drawings | ✓ | ✓ | ✓ | ✓ |
| Open a folder you already have | ✓ | ✓ | – | Chrome, Edge |
| Sync through your own server | ✓ | ✓ | ✓ | ✓ |
| Sync from device to device | ✓ | ✓ | ✓ | while its tab is open |
| AI with your own model | ✓ | ✓ | ✓ | ✓ |
| Agents on your computer | ✓ | ✓ | – | – |
| Quick capture and today's tasks on the home screen | – | – | ✓ | – |

[Nightly builds](https://github.com/ondreu/frostflake/releases/tag/nightly) are
ready to download; see [how to install them](docs/nightly.md).

## Agents

The [MCP server](crates/pkm-mcp) gives an agent the same careful access to your
notes, limited to the folders you choose. It is part of the desktop app:
Settings → AI → MCP copies instructions your agent can follow by
itself. The
[file-format contract](docs/format/README.md) explains how the files work.

## Sync and security

- **Between your devices**, directly on the same network or through a relay.
  Scan a QR code or type a short code, confirm on both, done. A new device can
  join from the start screen, without a notebook of its own. Two devices sync
  while both are on. Your own devices also get your AI setup with its keys and
  your chats, and a note's history shows the versions kept on the others.
  A browser joins too: it goes through a relay and syncs only
  while its tab is open.
- **Through your own server**, with a small container: see
  [self-hosting](docs/self-hosting.md).

A sync server stores only encrypted data; it still sees sizes, times and the
number of files. Notes on your own disk are not encrypted by Frostflake
([details](docs/security/at-rest.md)). How it works: [sync](docs/sync.md),
[device to device](docs/p2p.md), [cryptography](docs/crypto.md).

The cryptography uses established libraries, but nobody outside the project has
audited it. If you can break it, please [tell us privately](SECURITY.md).

## Build it

You need Rust, Node.js, and for the desktop app the
[Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
scripts/check.sh           # format, lint, tests, WASM
scripts/web_checks.sh      # browser tests
scripts/desktop_checks.sh  # desktop window tests
```

| Folder | What is in it |
| --- | --- |
| `crates/` | the Rust core: files, parser, search, sync, crypto, MCP server |
| `packages/ui/` | the interface, shared by every app |
| `apps/desktop/` | Linux, Windows and Android (Tauri) |
| `apps/web/` | the web app |
| `docs/` | [guides and design documents](docs/README.md) |

Working on it with an agent? Its rules are in [AGENTS.md](AGENTS.md).

## Licence

Frostflake is free software under the GNU Affero General Public License,
version 3 or later (`AGPL-3.0-or-later`, see [LICENSE](LICENSE)). If you run a
modified version as a network service, you must offer its users the source.
Code under `third_party/` keeps its own licence. The apps bundle Defuddle (MIT,
Steph Ango) to clean web pages.
