<img src="assets/brand/frostflake.svg" alt="" width="88">

# Frostflake

A notes app for people who want to keep their notes. Your vault is a folder of
plain Markdown files, readable without Frostflake and compatible with Obsidian.
It works offline, on Linux, Windows, Android and in the browser, and syncs
end-to-end encrypted.

> **Alpha software.** Frostflake changes every day and has rough edges. Keep a
> backup of any vault you open with it. What to expect is in
> [Known limitations](docs/releases/known-limitations.md).

## Features

- **Write.** A block editor that shows the result, not Markdown: tables,
  callouts, math, diagrams, embeds, comments, properties. The source is one
  click away.
- **Organise.** Folders, nested tags, links and backlinks, a graph, a canvas,
  daily notes, an Inbox for quick captures.
- **Objects, if you like them.** Give notes a type (Book, Person, Project) with
  its own properties and template, and see them as a table, board, calendar,
  gallery or timeline.
- **Tasks.** Checkboxes with dates, priorities and repeats, anywhere in your
  notes, collected in a list, a board or a matrix.
- **Tables that count.** CSV sheets work like a spreadsheet, with formulas and
  Excel export.
- **Drawings, pictures and PDFs.** Excalidraw drawings, and pen, highlight,
  text and blur on pictures and PDFs. A picture's original is never changed.
- **Search.** One search over names, text, tags and properties; search by
  meaning runs on your own device.
- **Import** from Obsidian, Notion, Bear or any folder of Markdown.
- **Hearth.** A home page made of small cards, which you or an AI can build.

## Your notes stay yours

- Every edit changes only the bytes it has to. The rest of the file stays as
  it was, also when another program edits the same vault.
- Deleted notes go to a Trash folder, and earlier versions are kept on the
  device.
- Notes are encrypted before they leave your device. A sync server stores only
  ciphertext; it still sees sizes, times and the number of files. Notes on your
  own disk are not encrypted by Frostflake
  ([details](docs/security/at-rest.md)).
- No account and no telemetry.

## AI, on your terms

Frostflake works without any AI. If you want one, connect your own model or an
agent such as Claude Code. It asks before it changes a note, unless you decide
otherwise. An [MCP server](crates/pkm-mcp) gives other agents the same careful
access to the vault, limited to the folders you choose; the
[file-format contract](docs/format/README.md) tells them how the files work.

## Platforms

| | Linux | Windows | Android | Web |
| --- | :-: | :-: | :-: | :-: |
| Notes, objects, tasks, tables, canvas, drawings | ✓ | ✓ | ✓ | ✓ |
| Open a folder you already have | ✓ | ✓ | – | Chrome, Edge |
| Sync through your own server | ✓ | ✓ | ✓ | ✓ |
| Sync from device to device | ✓ | ✓ | ✓ | – |
| AI with your own model | ✓ | ✓ | ✓ | ✓ |
| Agents on your computer (Claude Code, MCP) | ✓ | ✓ | – | – |

[Nightly builds](https://github.com/ondreu/frostflake/releases/tag/nightly) are
ready to download; see [how to install them](docs/nightly.md).

## Sync

- **Between your devices**, directly on the same network, or through your own
  relay.
- **Through your own server**, with a small container: see
  [self-hosting](docs/self-hosting.md).

Edits made on two devices are merged; where that is not possible, Frostflake
asks and keeps both. How it works: [sync](docs/sync.md),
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
