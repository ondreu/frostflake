# MCP Servers Survey for Note/PKM Products

*Research for Frostflake's MCP tool-gap audit. Compiled 2026-12-12.*
*Scope: what tools/operations each product exposes to MCP clients or APIs. Every tool/endpoint name below is taken from an official docs page or the project's own repository README. No tool names were invented.*

## How to read this document

- Each product gets one table: **Tool/endpoint** | **Purpose** | **R/W** (R = read, W = write, R/W = both) | **Source**.
- Where a product has no first-party MCP server or a read API, that is stated explicitly with the source that says so.
- Community (third-party) servers are labelled as such and are **not** attributed to the product vendor.

---

## 1. Obsidian — community MCP servers

Obsidian itself ships no MCP server. The popular community servers fall into two families: (a) servers that talk to the vault over the [Local REST API plugin](https://github.com/coddingtonbear/obsidian-local-rest-api) (§2), and (b) servers that read/write vault Markdown files directly on disk. The Local REST API plugin now ships its own built-in MCP server, which its README says makes third-party servers "no longer necessary" — see §2.

Two servers are well-established enough to list in full; a third, newer one is listed briefly.

### 1a. MarkusPfundstein/mcp-obsidian (≈4.6k stars)

Python MCP server over HTTP to the Local REST API plugin. Source: [README](https://github.com/MarkusPfundstein/mcp-obsidian).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `list_files_in_vault` | List all files/directories in vault root | R | https://github.com/MarkusPfundstein/mcp-obsidian |
| `list_files_in_dir` | List files/directories in a specific directory | R | https://github.com/MarkusPfundstein/mcp-obsidian |
| `get_file_contents` | Return content of a single file | R | https://github.com/MarkusPfundstein/mcp-obsidian |
| `search` | Search documents matching a text query across all files | R | https://github.com/MarkusPfundstein/mcp-obsidian |
| `patch_content` | Insert content relative to a heading, block reference, or frontmatter field | W | https://github.com/MarkusPfundstein/mcp-obsidian |
| `append_content` | Append content to a new or existing file | W | https://github.com/MarkusPfundstein/mcp-obsidian |
| `delete_file` | Delete a file or directory | W | https://github.com/MarkusPfundstein/mcp-obsidian |

### 1b. cyanheads/obsidian-mcp-server (≈730 stars)

TypeScript server over the Local REST API plugin with folder-scoped permissions; 14 tools + 3 resources. Source: [README](https://github.com/cyanheads/obsidian-mcp-server).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `obsidian_get_note` | Read a note (raw, structured, document map, or one section) | R | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_list_notes` | List notes/folders recursively under a path, with filters | R | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_list_tags` | List vault tags with usage counts | R | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_search_notes` | Search by text, JSONLogic, or Omnisearch BM25 | R | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_write_note` | Create a note, replace one section, or overwrite whole file | W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_append_to_note` | Append to a note or one heading/block/frontmatter field | W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_patch_note` | Append/prepend/replace against one heading, block, or frontmatter field | W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_replace_in_note` | Literal/regex search-replace inside one note | W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_manage_frontmatter` | Get/set/delete one frontmatter key | R/W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_manage_tags` | Add/remove/list a note's tags (frontmatter, inline, or both) | R/W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_delete_note` | Permanently delete a note (optional user confirmation) | W | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_open_in_ui` | Open a file in the Obsidian app | W* | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_list_commands` | List command-palette commands (opt-in) | R | https://github.com/cyanheads/obsidian-mcp-server |
| `obsidian_execute_command` | Run a command-palette command by ID (opt-in) | W | https://github.com/cyanheads/obsidian-mcp-server |

\* `obsidian_open_in_ui` can create a missing file when `failIfMissing: false`.

Resources: `obsidian://vault/{+path}`, `obsidian://tags`, `obsidian://status` — same README.

### 1c. bitbonsai/mcpvault (≈1.7k stars) — direct-filesystem server

No Obsidian plugin required; works on vault files directly (18 tools). Source: [README](https://github.com/bitbonsai/mcpvault).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `read_note` | Read a note with parsed frontmatter | R | https://github.com/bitbonsai/mcpvault |
| `write_note` | Write a note (overwrite/append/prepend modes) | W | https://github.com/bitbonsai/mcpvault |
| `patch_note` | Replace an exact string inside a note | W | https://github.com/bitbonsai/mcpvault |
| `delete_note` | Delete a note (confirmation path required) | W | https://github.com/bitbonsai/mcpvault |
| `move_note` | Move/rename a note | W | https://github.com/bitbonsai/mcpvault |
| `move_file` | Move any file, binary-safe (confirmation required) | W | https://github.com/bitbonsai/mcpvault |
| `get_note_outline` | Partial read: note outline | R | https://github.com/bitbonsai/mcpvault |
| `read_note_lines` | Partial read: selected lines | R | https://github.com/bitbonsai/mcpvault |
| `list_directory` | List files/directories in the vault | R | https://github.com/bitbonsai/mcpvault |
| `read_multiple_notes` | Batch-read up to 10 notes | R | https://github.com/bitbonsai/mcpvault |
| `search_notes` | Search content/frontmatter, multi-word + BM25 reranking | R | https://github.com/bitbonsai/mcpvault |
| `get_frontmatter` | Extract only the frontmatter | R | https://github.com/bitbonsai/mcpvault |
| `update_frontmatter` | Update frontmatter without touching content | W | https://github.com/bitbonsai/mcpvault |
| `get_notes_info` | Metadata for notes without reading content | R | https://github.com/bitbonsai/mcpvault |
| `get_vault_stats` | Vault statistics (counts, size, recent) | R | https://github.com/bitbonsai/mcpvault |
| `manage_tags` | Add/remove/list tags on a note | R/W | https://github.com/bitbonsai/mcpvault |
| `list_all_tags` | List every tag with counts | R | https://github.com/bitbonsai/mcpvault |
| `wiki_link` | Resolve a name to a path; alternatives when ambiguous | R | https://github.com/bitbonsai/mcpvault |

Also found, not detailed: `StevenStavrakis/obsidian-mcp` (≈756 stars, direct-filesystem, 12 tools: `obsidian_list_vaults`, `obsidian_read_note`, `obsidian_create_note`, `obsidian_edit_note`, `obsidian_delete_note`, `obsidian_move_note`, `obsidian_create_directory`, `obsidian_search_vault`, `obsidian_add_tags`, `obsidian_remove_tags`, `obsidian_rename_tag`, `obsidian_manage_tags`). Source: [README](https://github.com/StevenStavrakis/obsidian-mcp).

---

## 2. Obsidian Local REST API plugin (coddingtonbear)

Community plugin (≈3.3k stars) serving a REST API **and** a built-in MCP server (§2b) on `https://127.0.0.1:27124` (HTTPS) / `27123` (HTTP), Bearer API-key auth. The README states both interfaces "expose the same core capabilities." Source: [README](https://github.com/coddingtonbear/obsidian-local-rest-api) and [interactive API docs](https://coddingtonbear.github.io/obsidian-local-rest-api/).

### 2a. REST endpoints

| Endpoint | Purpose | R/W | Source |
|---|---|---|---|
| `GET /` | Server status and authentication check | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET\|PUT\|PATCH\|POST\|DELETE /vault/{path}` | Read, write, patch, append, or delete any file (incl. binary) | R/W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET\|PUT\|PATCH\|POST\|DELETE /vault/{path}/heading\|block\|frontmatter/{target}` | Read/write one heading, block, or frontmatter field without fetching the whole file | R/W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET\|PUT\|PATCH\|POST\|DELETE /active/` | Same file CRUD on the currently open file | R/W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `POST /search/simple/` | Full-text search (Obsidian's built-in fuzzy search) | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `POST /search/` | Structured JsonLogic search over frontmatter/tags/path/content | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET /commands/` | List available Obsidian commands | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `POST /commands/{commandId}/` | Execute a command | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET /tags/` | List all tags with usage counts | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `POST /open/{path}` | Open a file in the Obsidian UI | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `POST /events/{emitter}/{event}/` + SSE stream | Subscribe to vault/metadataCache/workspace events with optional JsonLogic filter | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `GET\|POST /mcp/` | Built-in MCP server (Streamable HTTP) | R/W | https://github.com/coddingtonbear/obsidian-local-rest-api |

`PATCH` accepts a JSON instruction (operation `replace|prepend|append|delete` × scope `content|marker|markerAndContent|parent` × target heading/block/frontmatter). Writes support conditional-write preconditions (`If-Match`/`If-None-Match`, `ETag`/`412`).

### 2b. Built-in MCP tools (at `/mcp/`)

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `vault_list` | List files/subdirectories in a vault directory | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_read` | Read a text file (content, frontmatter, tags, stat, version) | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_read_binary` | Read an attachment (image block / download link / bytes) | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_get_download_url` | Mint a signed expiring download link | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_get_upload_url` | Mint a signed single-use upload link | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `events_get_listener_url` | Subscribe to an event; mint signed SSE stream URL | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_write` | Create/overwrite a text file | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_append` | Append content to a file | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_patch` | Patch one heading/block/frontmatter field | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_delete` | Delete a file (trash by default) | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_move` | Move/rename a file | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_copy` | Copy a file | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `vault_get_document_map` | List headings, block refs, frontmatter fields in a file | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `active_file_get_path` | Path of the currently open file | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `search_query` | JsonLogic search over note metadata | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `search_simple` | Full-text search (Obsidian built-in) | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `tag_list` | All tags with usage counts | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `command_list` | List registered Obsidian commands | R | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `command_execute` | Execute a command by ID | W | https://github.com/coddingtonbear/obsidian-local-rest-api |
| `open_file` | Open a file in the Obsidian UI | W | https://github.com/coddingtonbear/obsidian-local-rest-api |

MCP resources: `obsidian://local-rest-api/openapi.yaml`, `obsidian://local-rest-api/status`.

---

## 3. Capacities

First-party REST API (`https://api.capacities.io`, Bearer token per space, `X-Capacities-Api-Version: 1.0.0`) **and** a first-party hosted MCP server (`https://api.capacities.io/mcp`, OAuth 2.1, scopes `mcp:read`/`mcp:write`). The MCP guide states the MCP server and the API "share the same functions" but MCP has its own tool names. Sources: [MCP guide](https://docs.capacities.io/developer/model-context-protocol), [API overview](https://developers.capacities.io/api/overview), [live OpenAPI](https://api.capacities.io/openapi.json).

### 3a. MCP tools

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `capacities-search` | Find objects by title and by meaning (AI search) | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-fetch` | Read one object (properties, tags, collections, content); daily note by date | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-list-objects` | List objects by type, collection, tag, or time range | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-list-links` | Backlinks of an object, or objects it links to | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-list-tags` | List tags in the space | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-list-object-types` | List object types with their collections | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-get-object-type` | Properties/templates of one object type | R | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-create-objects` | Create up to 20 objects of one type (properties + Markdown) | W | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-update-object` | `update_properties`/`update_content`/`insert_content`/`update_blocks`/`delete_blocks`/`apply_template` on one object | W | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-save-to-daily-note` | Append Markdown to a daily note | W | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-upload-file` | Save a file from a public URL as an object; optionally embed in a note | W | https://docs.capacities.io/developer/model-context-protocol |
| `capacities-delete-object` | Move an object to trash (30-day restore) | W | https://docs.capacities.io/developer/model-context-protocol |

### 3b. REST endpoints (for completeness — core objects/blocks subset)

| Endpoint | Purpose | R/W | Source |
|---|---|---|---|
| `GET /space` | Get the space | R | https://api.capacities.io/openapi.json |
| `GET /space/structures` | Get space structures (object types) | R | https://api.capacities.io/openapi.json |
| `GET\|POST\|PATCH\|DELETE /object` | Get/create/update/delete one object | R/W | https://api.capacities.io/openapi.json |
| `GET\|POST\|PATCH /object/markdown` | Get/create/update object (properties) as Markdown | R/W | https://api.capacities.io/openapi.json |
| `POST /object/url` | Create object from a URL | W | https://api.capacities.io/openapi.json |
| `POST /object/media/upload` (+ `/part`, `/complete`, `/abort`) | Chunked media upload | W | https://api.capacities.io/openapi.json |
| `POST /objects/search` | Search objects | R | https://api.capacities.io/openapi.json |
| `GET /objects/structure\|collection\|tag\|time` | List objects by structure/collection/tag/time | R | https://api.capacities.io/openapi.json |
| `GET /objects/backlinks` | List objects linking to an object | R | https://api.capacities.io/openapi.json |
| `POST /blocks/append`, `PATCH /blocks/block`, `DELETE /block` | Append/update/delete blocks | W | https://api.capacities.io/openapi.json |
| `POST /blocks/daily-note/append` | Append blocks to the daily note | W | https://api.capacities.io/openapi.json |

Note: the full OpenAPI (135 KB) lists 24 operations; the table above groups them by resource. MCP additionally offers 8 workflow "skills" as MCP resources (`skill://<name>/SKILL.md`). Write tools support `revision`/`ifRevision` optimistic concurrency and idempotency keys.

---

## 4. Notion

Notion ships **two** official MCP servers plus the underlying REST API:

1. **Remote Notion MCP** (hosted, OAuth, current/recommended) — docs at [developers.notion.com/docs/mcp](https://developers.notion.com/docs/mcp). Semantic search, Markdown page read/edit.
2. **Local `makenotion/notion-mcp-server`** (self-hosted, OpenAPI-derived, 22 tools as of v2.0) — its README states it is *"no longer actively maintained or supported"* and directs users to Remote MCP. Listed below for the audit because it is still the public repo; treat Remote as the supported surface.
3. **Notion REST API** (v2025-09-03; Markdown page endpoints on v2026-03-11) underlies the local server: every local tool maps to an API operation (`POST /v1/search`, `GET/PATCH /v1/pages/{id}/markdown`, data-source CRUD, etc.). Source: [local server README](https://github.com/makenotion/notion-mcp-server).

### 4a. Remote Notion MCP tools (official, hosted)

Sources: [supported-tools index](https://developers.notion.com/guides/mcp/mcp-supported-tools) and the per-category pages linked from it.

**Search & read** ([tools-search](https://developers.notion.com/guides/mcp/tools-search)):

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `notion-search` | Find pages/databases by topic or title (semantic) | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-connector-search` | Search connected apps (Slack, Drive, …) | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-fetch` | Read a page, database, or connected-source result | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-list-pages` | Browse private/shared/favorite/recent pages | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-list-page-backlinks` | Pages linking to/mentioning a page | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-query-meeting-notes` | Find meeting notes by meeting details | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-get-self` | Connected workspace and user | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-get-teams` / `notion-get-groups` / `notion-get-users` | Teamspaces, permission groups, members/guests | R | https://developers.notion.com/guides/mcp/tools-search |
| `notion-get-tool-access` | Tools/options the connection may use | R | https://developers.notion.com/guides/mcp/tools-search |

**Pages** ([tools-pages](https://developers.notion.com/guides/mcp/tools-pages)):

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `notion-create-pages` | Create pages / apply database templates | W | https://developers.notion.com/guides/mcp/tools-pages |
| `notion-update-page` | Update page content and properties | W | https://developers.notion.com/guides/mcp/tools-pages |
| `notion-move-pages` | Move pages to a different parent | W | https://developers.notion.com/guides/mcp/tools-pages |
| `notion-duplicate-page` | Duplicate a page | W | https://developers.notion.com/guides/mcp/tools-pages |
| `notion-delete-pages` | Move pages to Trash | W | https://developers.notion.com/guides/mcp/tools-pages |
| `notion-get-async-task` | Poll async create/update completion | R | https://developers.notion.com/guides/mcp/tools-pages |

**Databases & views** ([tools-databases](https://developers.notion.com/guides/mcp/tools-databases)):

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `notion-create-database` | Create a database with properties + initial view | W | https://developers.notion.com/guides/mcp/tools-databases |
| `notion-update-data-source` | Change data-source fields/page layout | W | https://developers.notion.com/guides/mcp/tools-databases |
| `notion-create-view` / `notion-update-view` | Create/adjust table/board/calendar/chart views | W | https://developers.notion.com/guides/mcp/tools-databases |
| `notion-query-data-sources` | Read saved views; query/combine data sources | R | https://developers.notion.com/guides/mcp/tools-databases |
| `notion-delete-databases` | Trash a database and its entries (confirmed) | W | https://developers.notion.com/guides/mcp/tools-databases |

**Files** ([tools-files](https://developers.notion.com/guides/mcp/tools-files)):

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `notion-create-file-upload` | Upload a local file | W | https://developers.notion.com/guides/mcp/tools-files |
| `notion-create-attachment` | Attachment from text, public URL, or completed upload | W | https://developers.notion.com/guides/mcp/tools-files |
| `notion-download-attachment` | Read text of a connection-created attachment | R | https://developers.notion.com/guides/mcp/tools-files |
| `notion-get-file-download-urls` | Temporary download links for files on a page | R | https://developers.notion.com/guides/mcp/tools-files |
| `notion-create-folder` / `notion-update-folder` | Create/organize page file folders | W | https://developers.notion.com/guides/mcp/tools-files |

**Collaboration** ([tools-comments](https://developers.notion.com/guides/mcp/tools-comments)): `notion-get-version-changes`, `notion-view-version`, `notion-restore-version`, `notion-restore-pages`, `notion-create-comment`, `notion-get-comments`, `notion-update-comment`, `notion-delete-comment`, `notion-set-discussion-resolved`, `notion-set-comment-reaction`, `notion-create-suggested-edit`, `notion-get-suggested-edit`, `notion-resolve-suggested-edit` — R/W, same source page.

**Skills, agents, memories** ([tools-skills-agents](https://developers.notion.com/guides/mcp/tools-skills-agents)): `notion-convert-page-to-skill`, `notion-download-skill`, `notion-upload-skill`, `notion-get-enabled-skills`, `notion-update-enabled-skills`, `notion-memory-search`, `notion-search-agents`, `notion-query-sessions`, `notion-search-sessions`, `notion-spawn-session`, `notion-send-message-to-session`, `notion-get-session-status`, `notion-wait-session`, `notion-stop-session`, `notion-list-session-events`, `notion-read-session-event` — R/W, same source page.

**Calendars** ([tools-calendars](https://developers.notion.com/guides/mcp/tools-calendars)): `notion-calendar-list-calendars`, `notion-calendar-list-events`, `notion-calendar-list-coworkers-events`, `notion-calendar-list-calendar-resources`, `notion-calendar-list-contacts`, `notion-calendar-create-events`, `notion-calendar-update-events`, `notion-calendar-cancel-events` — R/W, same source page.

### 4b. Local MCP server tools (v2.0, 22 tools, unmaintained)

Named in the [README](https://github.com/makenotion/notion-mcp-server): `query-data-source`, `retrieve-a-data-source`, `update-a-data-source`, `create-a-data-source`, `list-data-source-templates`, `move-page`, `retrieve-a-database`, `retrieve-page-markdown`, `update-page-markdown`, plus the v1 API-derived set (search, page/block CRUD, comments, users, database query via data sources). v2.0 removed `post-database-query`, `update-a-database`, `create-a-database`. The README's comparison table credits Remote MCP with semantic/AI-connector search and Markdown-native editing that the local server only partially has ("Limited to two page-content tools").

---

## 5. Logseq

**No official/first-party MCP server and no official hosted API.** What exists:

1. **Desktop HTTP API (local, plugin-grade)** — enabled in-app via *Settings → Features → "Enable HTTP APIs server"* (port 12315, token auth). No remote/cloud API. Community MCP servers wrap it; the most-starred is `ergut/mcp-logseq` (≈354★).
2. **Plugin API** (`@logseq/libs`, in-app extension API) — documented at [plugins-doc.logseq.com](https://plugins-doc.logseq.com/) and the generated API docs at [logseq.github.io/plugins](https://logseq.github.io/plugins/). This is an SDK for in-app plugins, not an MCP surface.
3. **Logseq CLI** (new DB-version tooling) — `logseq` CLI talks to a local `db-worker-node` over localhost; documented in the repo at `docs/cli/logseq-cli.md` ([raw](https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md)). It is a CLI, not MCP, but it is the only first-party programmatic surface besides the plugin API / HTTP API.

### 5a. Community MCP server `ergut/mcp-logseq` (17 tools + 3 optional)

Source: [README](https://github.com/ergut/mcp-logseq).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `list_pages` | Browse graph; `sort`/`updated_since` filters | R | https://github.com/ergut/mcp-logseq |
| `get_page_content` | Read page content | R | https://github.com/ergut/mcp-logseq |
| `create_page` | Create a page with structured blocks (Markdown parsed) | W | https://github.com/ergut/mcp-logseq |
| `update_page` | Modify a page (append/replace) | W | https://github.com/ergut/mcp-logseq |
| `delete_page` | Remove a page | W | https://github.com/ergut/mcp-logseq |
| `delete_block` | Remove a block by UUID | W | https://github.com/ergut/mcp-logseq |
| `update_block` | Edit block content by UUID | W | https://github.com/ergut/mcp-logseq |
| `get_block` | Read a block with properties and children | R | https://github.com/ergut/mcp-logseq |
| `search` | Find content across the graph | R | https://github.com/ergut/mcp-logseq |
| `query` | Execute Logseq DSL queries (not raw datalog) | R | https://github.com/ergut/mcp-logseq |
| `find_pages_by_property` | Search pages by property | R | https://github.com/ergut/mcp-logseq |
| `get_pages_from_namespace` | List pages in a namespace | R | https://github.com/ergut/mcp-logseq |
| `get_pages_tree_from_namespace` | Hierarchical namespace view | R | https://github.com/ergut/mcp-logseq |
| `rename_page` | Rename with reference updates | W | https://github.com/ergut/mcp-logseq |
| `get_page_backlinks` | Pages linking to a page | R | https://github.com/ergut/mcp-logseq |
| `insert_nested_block` | Insert child/sibling blocks | W | https://github.com/ergut/mcp-logseq |
| `set_block_properties` | Set DB-mode class properties *(DB graphs only)* | W | https://github.com/ergut/mcp-logseq |
| `vector_search` ⚗️ | Semantic search (optional vector setup) | R | https://github.com/ergut/mcp-logseq |
| `sync_vector_db` ⚗️ | Sync the vector DB with graph files | W | https://github.com/ergut/mcp-logseq |
| `vector_db_status` ⚗️ | Vector DB health/staleness | R | https://github.com/ergut/mcp-logseq |

### 5b. First-party Logseq CLI operations (selected, DB version)

Source: [logseq-cli.md](https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md).

| Command | Purpose | R/W | Source |
|---|---|---|---|
| `list page\|tag\|property\|task\|node\|asset` | List entities (filterable, paged) | R | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `show --page\|--id\|--uuid` | Show page/block tree | R | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `search block\|page\|property\|tag --content` | Substring search | R | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `query --query <edn>` / `query --name` / `query list` | Datascript / named queries | R | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `upsert block\|page\|task\|asset\|tag\|property` | Create/update entities (+ Markdown tree insert) | W | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `move`, `remove` | Move a block; remove block/page | W | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `graph list\|create\|switch\|remove\|info\|export\|import\|backup …` | Graph lifecycle, EDN/SQLite export-import, backups | R/W | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `sync status\|start\|stop\|upload\|download\|asset download\|remote-graphs\|grant-access\|config …` | RTC/cloud sync ops | R/W | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `debug pull --id\|--uuid\|--ident` | Pull a raw entity | R | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| `bot listen` | Journal bot listener (Codex/Devin agents) | W | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |

---

## 6. Tana (Tana Outliner)

**Naming caveat (important):** the note/PKM product formerly called "Tana" is now **Tana Outliner** (`outliner.tana.inc`). The company also ships a separate, newer meeting product called **Tana** at `tana.inc`; the latter's own llms.txt states it is *"not the Tana outliner / note-taking app (Supertags, nodes); that earlier product was renamed Tana Outliner."* This section covers the outliner, which is the PKM product. Sources: [Outliner llms.txt](https://outliner.tana.inc/llms.txt), [local-api-mcp page](https://outliner.tana.inc/learn/features/local-api-mcp).

Tana Outliner offers **two first-party MCP servers**:

- **Local MCP** — inside the desktop app, `http://localhost:8262/mcp` (HTTP), OAuth approval modal or personal API token; free. OpenAPI at `http://localhost:8262/openapi.json`, health at `/health`.
- **Hosted/Remote MCP** (beta, paid) — `https://app.tana.inc/mcp`, OAuth, same tools.

Plus a **write-only Input API** (HTTP JSON, per-workspace token): *"A JSON-based HTTP API for creating nodes, fields, supertags, and file attachments… The API is write-only… Read access is not yet available."* ([input-api feature page](https://outliner.tana.inc/learn/features/input-api)). The official `tanainc/tana-input-api-samples` README likewise states: *"APIs for reading from Tana Graphs are currently not available but on our roadmap"* (https://github.com/tanainc/tana-input-api-samples).

### MCP tools

Source: [API and MCP](https://outliner.tana.inc/learn/features/local-api-mcp).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `list_workspaces` | List available workspaces | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `search_nodes` | Search nodes using structured queries | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `read_node` | Read a node and its children as Markdown | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `get_children` | Paginated children of a node | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `list_tags` | List supertags in a workspace | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `get_tag_schema` | Schema definition of a supertag | R | https://outliner.tana.inc/learn/features/local-api-mcp |
| `import_tana_paste` | Import content in Tana Paste format | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `tag` | Add/remove supertags on a node | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `set_field_option` | Set a field to a predefined option value | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `set_field_content` | Set a field's content to a string | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `create_tag` | Create a new supertag | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `add_field_to_tag` | Add a field to an existing supertag | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `set_tag_checkbox` | Configure the "done" checkbox for a supertag | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `check_node` / `uncheck_node` | Check/uncheck a node's checkbox | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `trash_node` | Move a node to trash | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `get_or_create_calendar_node` | Get or create a calendar (daily) node | W | https://outliner.tana.inc/learn/features/local-api-mcp |
| `edit_node` | Edit a node's name/description via search-and-replace | W | https://outliner.tana.inc/learn/features/local-api-mcp |

Input API (write-only, separate from MCP): create nodes with children, create/use supertags and fields (`SYS_T01`/`SYS_T02`), target `SCHEMA`/`INBOX` nodes; limits 1 req/s/token, ≤100 nodes/call, ≤5000 chars/request. Source: [tana-input-api-samples README](https://github.com/tanainc/tana-input-api-samples).

---

## 7. Reflect Notes

**No first-party MCP server found.** Reflect offers a small OAuth2 REST API (**v0.1.0**, evidently developer-preview) at `https://api.reflect.app`. Evidence: the Reflect developer OAuth page (`https://reflect.app/developer/oauth`, HTTP 200 at survey time); `https://reflect.app/api` and `/api-docs` returned 404 — there is no public API-reference site. The endpoint list below comes from the community MCP server `adstastic/reflect-mcp`, whose README states it "implements the Reflect API v0.1.0" and lists those endpoints; treat it as the best available evidence, not a vendor reference. Source: [adstastic/reflect-mcp README](https://github.com/adstastic/reflect-mcp).

| Endpoint (per community server README) | Purpose | R/W | Source |
|---|---|---|---|
| `GET /graphs` | List all graphs | R | https://github.com/adstastic/reflect-mcp |
| `GET /graphs/{id}/books` | List books in a graph | R | https://github.com/adstastic/reflect-mcp |
| `GET /graphs/{id}/links` | List links in a graph | R | https://github.com/adstastic/reflect-mcp |
| `POST /graphs/{id}/links` | Create a link | W | https://github.com/adstastic/reflect-mcp |
| `POST /graphs/{id}/notes` | Create a note | W | https://github.com/adstastic/reflect-mcp |
| `PUT /graphs/{id}/daily-notes` | Append to a daily note | W | https://github.com/adstastic/reflect-mcp |
| `GET /users/me` | Current user info | R | https://github.com/adstastic/reflect-mcp |
| Auth: `https://reflect.app/oauth`, token `https://reflect.app/api/oauth/token`, scopes `read:graph`/`write:graph` | OAuth2 | — | https://github.com/adstastic/reflect-mcp |

Community MCP wrapper tools (`adstastic/reflect-mcp`, 3★ — niche): `authenticate`, `set_access_token`, `set_token_directly`, `list_graphs`, `get_default_graph`, `create_note`, `append_daily_note`, `list_books`, `list_links`, `create_link`, `get_current_user`; resources `reflect://auth/status`, `reflect://config`; prompts `create_reading_list`, `daily_journal_workflow`. Same source.

Notably absent even from the community wrapper: note **search**, note **read-by-id**, note **update/delete**, tags, and attachments. Reflect's public tool surface is create/append-only for notes.

---

## 8. Mem (mem.ai)

First-party **hosted MCP server** (OAuth) documented at [docs.mem.ai/mcp/overview](https://docs.mem.ai/mcp/overview) ("Mem MCP is a hosted server… works with Claude, ChatGPT, Claude Code CLI, Codex CLI, and Gemini CLI"), plus a first-party REST API v2 (`https://api.mem.ai/v2`, API-key auth) whose endpoint set mirrors the MCP tools. Source for tools: [supported-tools](https://docs.mem.ai/mcp/supported-tools) (24 tools).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `message_mem_agent` | Delegate a free-form request to Mem Agent (memory, reminders, routines, Q&A, actions) | R/W | https://docs.mem.ai/mcp/supported-tools |
| `create_note` | Create a note (optional ID + collection links) | W | https://docs.mem.ai/mcp/supported-tools |
| `get_note` | Fetch full current state of one note by ID | R | https://docs.mem.ai/mcp/supported-tools |
| `update_note` | Replace note body (full Markdown + version) | W | https://docs.mem.ai/mcp/supported-tools |
| `list_notes` | List notes, cursor pagination, chronological | R | https://docs.mem.ai/mcp/supported-tools |
| `search_notes` | Relevance-ranked search with structured filters | R | https://docs.mem.ai/mcp/supported-tools |
| `extended_search_notes` | Search notes + linked attachments (PDF pages, OCR, audio, mail) | R | https://docs.mem.ai/mcp/supported-tools |
| `find_related_notes` | Semantically related notes to a given note | R | https://docs.mem.ai/mcp/supported-tools |
| `trash_note` | Move a note to trash | W | https://docs.mem.ai/mcp/supported-tools |
| `restore_note` | Restore a trashed note | W | https://docs.mem.ai/mcp/supported-tools |
| `set_note_created_at` | Backdate a note's visible creation timestamp | W | https://docs.mem.ai/mcp/supported-tools |
| `answer_question_about_attachment` | Grounded Q&A over one attachment | R (AI) | https://docs.mem.ai/mcp/supported-tools |
| `read_attachment` | Extracted content of an attachment | R | https://docs.mem.ai/mcp/supported-tools |
| `get_note_attachment_download_url` | Download URL for a note attachment | R | https://docs.mem.ai/mcp/supported-tools |
| `get_audio_recording` | Audio recording details/transcript | R | https://docs.mem.ai/mcp/supported-tools |
| `create_collection` | Create a collection | W | https://docs.mem.ai/mcp/supported-tools |
| `get_collection` | Collection metadata | R | https://docs.mem.ai/mcp/supported-tools |
| `list_collections` | List collections (paged) | R | https://docs.mem.ai/mcp/supported-tools |
| `search_collections` | Search collections | R | https://docs.mem.ai/mcp/supported-tools |
| `update_collection` | Update collection metadata | W | https://docs.mem.ai/mcp/supported-tools |
| `delete_collection` | Permanently delete a collection | W | https://docs.mem.ai/mcp/supported-tools |
| `add_note_to_collection` | Add membership link | W | https://docs.mem.ai/mcp/supported-tools |
| `remove_note_from_collection` | Remove membership link | W | https://docs.mem.ai/mcp/supported-tools |
| `move_note` | Move a note between collections | W | https://docs.mem.ai/mcp/supported-tools |

REST mirror (v2): `POST /v2/mem-it`, notes CRUD + `POST /v2/notes/search` + related-notes, collections CRUD + membership, trash/restore. Source: [API index (llms.txt)](https://docs.mem.ai/llms.txt). A community wrapper (`maplehilllabs/mcp-mem.ai`, 4★) exposes a 6-tool subset (`mem_it`, `create_note`, `read_note`, `delete_note`, `create_collection`, `delete_collection`) — superseded by the hosted server.

---

## 9. Readwise (+ Reader, Readwise Books)

First-party **hosted MCP server** at `https://mcp2.readwise.io/mcp` (remote HTTP, OAuth) covering three sub-products. The legacy self-hosted repo `readwiseio/readwise-mcp` is marked *"Deprecated"* in its README and points to [readwise.io/mcp](https://readwise.io/mcp). Source for all tool names: [readwise.io/mcp](https://readwise.io/mcp) ("Supported Tools" table). Underneath, the [Readwise REST API](https://readwise.io/api_deets) exposes highlights/books CRUD + export.

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `readwise_search_highlights` | Hybrid (vector + full-text) search of highlights | R | https://readwise.io/mcp |
| `readwise_list_highlights` | List highlights newest-first, filters (book/tag/date) | R | https://readwise.io/mcp |
| `readwise_create_highlights` | Create highlight(s), optionally attached to a book/article | W | https://readwise.io/mcp |
| `readwise_update_highlight` | Update text/note/location/tags | W | https://readwise.io/mcp |
| `readwise_delete_highlight` | Delete a highlight | W | https://readwise.io/mcp |
| `readwise_get_daily_review` | Today's spaced-repetition daily review | R | https://readwise.io/mcp |
| `reader_search_documents` | Hybrid search across full document text | R | https://readwise.io/mcp |
| `reader_list_documents` | List documents newest-first (location/category/tag) | R | https://readwise.io/mcp |
| `reader_create_document` | Save a URL or HTML/text document to Reader | W | https://readwise.io/mcp |
| `reader_get_document_details` | Metadata + full Markdown content | R | https://readwise.io/mcp |
| `reader_move_documents` | Move between inbox/later/shortlist/archive/feed | W | https://readwise.io/mcp |
| `reader_bulk_edit_document_metadata` | Edit metadata for up to 50 documents | W | https://readwise.io/mcp |
| `reader_export_documents` | Export all documents as ZIP of Markdown | R/W | https://readwise.io/mcp |
| `reader_get_export_documents_status` | Poll export; download URL when done | R | https://readwise.io/mcp |
| `reader_list_tags` | List all Reader tags | R | https://readwise.io/mcp |
| `reader_add_tags_to_document` / `reader_remove_tags_from_document` | Tag/untag a document | W | https://readwise.io/mcp |
| `reader_get_document_highlights` | All highlights on a document | R | https://readwise.io/mcp |
| `reader_create_highlight` | Highlight exact text in a document | W | https://readwise.io/mcp |
| `reader_add_tags_to_highlight` / `reader_remove_tags_from_highlight` | Tag/untag a Reader highlight | W | https://readwise.io/mcp |
| `reader_set_highlight_notes` | Set note on a Reader highlight | W | https://readwise.io/mcp |
| `books_list_books` | List books (shelf/list/ISBN/ASIN/change-time filters) | R | https://readwise.io/mcp |
| `books_create_books` | Add up to 10 books (ISBN/ASIN/catalog/title+author) | W | https://readwise.io/mcp |
| `books_update_books` | Shelf, dates, rating, review, page count | W | https://readwise.io/mcp |
| `books_delete_books` | Remove books | W | https://readwise.io/mcp |
| `books_list_lists` / `books_create_list` / `books_update_list` / `books_delete_list` | Book-list CRUD | R/W | https://readwise.io/mcp |
| `books_add_books_to_list` / `books_remove_books_from_list` | List membership | W | https://readwise.io/mcp |
| `books_list_sessions` / `books_create_sessions` / `books_update_sessions` / `books_delete_sessions` | Reading-session CRUD | R/W | https://readwise.io/mcp |
| `books_get_sessions_by_day` | Daily reading totals for a range | R | https://readwise.io/mcp |
| `books_get_stats_summary` | Reading totals + goal (year/all-time) | R | https://readwise.io/mcp |
| `books_list_public_tokens` / `books_create_public_token` / `books_revoke_public_token` | Public book-feed tokens | R/W | https://readwise.io/mcp |

REST API highlights endpoints (for the audit's non-MCP view): `POST /api/v2/highlights/` (create/update), `GET /api/v2/export/` (bulk export + sync), `GET /api/v2/review/` + `POST /api/v2/review/complete/`, `GET|PATCH|DELETE /api/v2/highlights/{id}/` (+ `/tags` sub-resources), `GET|PATCH /api/v2/books/{id}/` (+ `/tags`). Source: [readwise.io/api_deets](https://readwise.io/api_deets).

---

## 10. Zotero

**No first-party MCP server from Zotero** (Digital Scholar). Zotero ships a first-party **Web API v3** (`https://api.zotero.org`) and a **Local API** (`http://localhost:23119/api/`, desktop client). The dominant community MCP server is `54yyyu/zotero-mcp` (≈6.4k★, `zotero-mcp-server` on PyPI), which also ships a `zotero-cli` + agent skill and an in-Zotero chat plugin. Sources: [Web API v3 basics](https://www.zotero.org/support/dev/web_api/v3/basics), [zotero-mcp tools.md](https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md), [for-agents.md](https://github.com/54yyyu/zotero-mcp/blob/main/docs/for-agents.md).

### 10a. Zotero Web API v3 / Local API (first-party, REST)

| Endpoint group | Purpose | R/W | Source |
|---|---|---|---|
| `<prefix>/collections`, `.../collections/top`, `.../<key>`, `.../<key>/collections` | Collections CRUD surface (reads documented; writes per write-requests page) | R/W | https://www.zotero.org/support/dev/web_api/v3/basics |
| `<prefix>/items`, `.../items/top`, `.../<itemKey>`, `.../<itemKey>/children`, `.../trash`, `.../publications/items` | Items CRUD + children (attachments/notes) | R/W | https://www.zotero.org/support/dev/web_api/v3/basics |
| `<prefix>/items` with `q`, `qmode`, `tag`, `itemType`, `since`, sort/pagination params | Quick/full-text + tag/type search, incremental sync fetch | R | https://www.zotero.org/support/dev/web_api/v3/basics |
| `<prefix>/searches`, `.../<searchKey>` | Saved searches (metadata only) | R | https://www.zotero.org/support/dev/web_api/v3/basics |
| `<prefix>/tags`, `.../<itemKey>/tags`, collection/item tag variants | Tag listing/search | R | https://www.zotero.org/support/dev/web_api/v3/basics |
| `/keys/<key>` (GET/DELETE), `/users/<id>/groups` | API-key info; group libraries | R/W | https://www.zotero.org/support/dev/web_api/v3/basics |
| File endpoints (`/file`, …) + upload flow | Attachment download/upload | R/W | https://www.zotero.org/support/dev/web_api/v3/basics |
| Full-text content endpoints | Indexed full text retrieval | R | https://www.zotero.org/support/dev/web_api/v3/fulltext_content |

Writes use `Zotero-Write-Token` with version preconditions (412/428); the Local API mirrors the same endpoints on localhost (reads unauthenticated when enabled; writes need a runtime-granted local key on Zotero 10+). Export formats include BibTeX, CSL JSON, RIS, MODS, etc., plus formatted-bibliography/citation rendering (`format=bib`, `include=bib|citation`).

### 10b. Community MCP server `54yyyu/zotero-mcp` (core tools; opt-in groups noted)

Default profile ≈38 tools (51 with all groups), per its README/docs. Source: [tools.md](https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md).

| Tool | Purpose | R/W | Source |
|---|---|---|---|
| `zotero_search_items` | Keyword search (title/creator/year) + tag conditions | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_advanced_search` | Structured field conditions (AND/OR) | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_search_by_citation_key` | Lookup by BetterBibTeX citekey | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_recent` | Most recently added items | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_tags` / `zotero_get_collections` / `zotero_get_collection_items` / `zotero_search_collections` | Tags and collection tree/items | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_semantic_search` *(opt-in `semantic`)* | Search by meaning (embeddings) | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_item_metadata` | One item as Markdown/JSON/BibTeX | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_item_fulltext` | Full text of PDF/EPUB | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_item_children` | Attachments + notes of an item | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_read_pdf_pages` | Page range as Markdown; `format=image` + `rect` zoom | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_pdf_outline` / `zotero_get_page_layout` *(pdf-geometry)* | TOC; figure/table region detection | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_export_bibliography` | CSL-formatted references/citations, BibTeX export | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_annotations` / `zotero_synthesize_annotations` | Annotations; per-paper digest | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_create_annotation` / `zotero_update_annotation` / `zotero_delete_annotation` | Highlight/area/sticky-note annotation CRUD | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_notes` / `zotero_manage_note` | List/search notes; create/update/trash note | R/W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_add_item` | Add by DOI/URL/ISBN/PMID/BibTeX/CSL/file | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_attach_file` | Attach local file or PDF URL to an item | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_update_item` / `zotero_batch_update` | Metadata/tags/collections; batch tag/Extra edits | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_set_item_parent` / `zotero_delete_item` | Reparent/clear parent; move to trash | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_manage_collection` / `zotero_set_item_collections` | Collection CRUD; item↔collection membership | W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_find_duplicates` / `zotero_merge_duplicates` *(duplicates)* | Duplicate detection + merge | R/W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_find_related_papers` / `zotero_library_coverage` *(discovery)* | OpenAlex related papers / corpus coverage | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_list_feeds` / `zotero_get_feed_items` *(feeds)* | RSS feed subscriptions | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_get_item_related` / `zotero_add_item_relation` / `zotero_remove_item_relation` *(relations)* | Explicit related-item links | R/W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `scite_enrich_item` / `scite_enrich_search` / `scite_check_retractions` *(scite)* | Citation tallies; retraction scan | R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_list_libraries` / `zotero_switch_library` / `zotero_copy_items_between_libraries` | Multi-library ops | R/W | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| `zotero_authorize_local_writes` / `zotero_write_capabilities` | Local-write authorization / capability report | W/R | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |

---

## Cross-product summary

Capability categories that recur across the surveyed surfaces, and who lacks them. "Has" = first-party MCP/API unless noted (community-only marked ○).

| Capability | Obsidian (Local REST + community) | Capacities | Notion (Remote) | Logseq | Tana Outliner | Reflect | Mem | Readwise | Zotero |
|---|---|---|---|---|---|---|---|---|---|
| **Capture** (create note/item from chat/URL) | ✅ create/append/patch | ✅ create-objects, upload-file, save-to-daily-note | ✅ create-pages | ○ via community MCP / CLI upsert | ✅ import_tana_paste, Input API | ⚠ create-note/append-daily only (API v0.1) | ✅ create-note, Mem-It | ✅ create highlights/documents/books | ✅ add-item (DOI/URL/file) + community MCP |
| **Search** (text/keyword) | ✅ simple + JsonLogic | ✅ search (title + AI semantic) | ✅ semantic search + connector search | ○ community MCP search/query; CLI search | ✅ search_nodes | ❌ none found | ✅ search + extended (attachments) | ✅ hybrid vector+FTS | ✅ API q/tag/type + fulltext; community semantic |
| **Graph/links** (backlinks, outgoing) | ⚠ via metadata/JsonLogic only; no dedicated backlink tool in surveyed servers | ✅ list-links (both directions) | ✅ list-page-backlinks | ○ community get_page_backlinks; CLI query | ⚠ node tree read; no explicit backlink tool listed | ❌ none found | ⚠ find-related (semantic, not link graph) | ❌ none | ○ related-items (community, opt-in); API has no link graph |
| **Properties/tags** | ✅ frontmatter + tags CRUD (community + plugin patch) | ✅ typed properties, tags list | ✅ database/data-source properties | ○ community set_block_properties (DB mode); CLI upsert property/tag | ✅ supertags/fields CRUD | ❌ none found | ⚠ collections only; no tags/properties | ✅ Reader/highlight/book tags | ✅ tags + collections (API) |
| **Sync** (change feed / incremental) | ✅ SSE event streams (plugin) | ❌ revision-based only (ifRevision) | ❌ version history tools instead | ○ CLI sync (RTC) commands | ❌ none listed | ❌ none | ❌ none | ⚠ export updatedAfter cursor (REST) | ✅ since/version + conditional GET (API) |
| **Attachments** (files/PDFs/media) | ✅ binary read/write, signed URLs (plugin) | ✅ upload-file, media upload API, file analysis text | ✅ file upload/attachment/folders | ○ CLI upsert asset; community MCP none | ⚠ Input API file attachments; MCP none listed | ❌ none | ✅ attachment read/Q&A/download, audio | ⚠ cover images only (REST book update) | ✅ file upload/download endpoints; community PDF tools |
| **AI actions** (server-side AI) | ❌ (execute any Obsidian command instead) | ⚠ AI search; 8 MCP skills | ✅ Custom Agents, Skills, memories, suggested edits | ❌ (CLI journal bots run external agents) | ⚠ hosting-side agents in new Tana | ❌ none | ✅ message_mem_agent (full agent delegation) | ❌ (skills are client-side prompts) | ❌ (community discovery via OpenAlex/Scite) |

### Key patterns for the Frostflake audit

1. **Every mature surface converges on the same core:** search → read → create → surgical edit (section/block/property-level), plus trash/delete. Obsidian's plugin and Capacities' MCP are the most "surgical" (heading/block/frontmatter patching; block-ID edits); Mem and Notion lean whole-note replacement with version checks.
2. **Concurrency control is now table stakes in the newer servers:** ETag/`If-Match` (Obsidian plugin, Zotero API), `revision`/`ifRevision` + idempotency keys (Capacities), note `version` (Mem), transaction journals (StevenStavrakis filesystem server). Older community servers (MarkusPfundstein) have none.
3. **Semantic/AI search is the differentiator vendors advertise** (Capacities AI search, Notion semantic + connector search, Mem semantic + attachment Q&A, Readwise/Zotero community hybrid search), but it is absent from Logseq's first-party surface and only available via community add-ons.
4. **Graph/backlink access is uneven:** Capacities and Notion expose it directly; Obsidian surfaces bury it in metadata fields; Reflect, Readwise, and Mem (semantic-related instead of true links) lack a true link-graph tool.
5. **Reflect is the outlier:** no first-party MCP, no public API reference, and even the community wrapper can only create/append notes — no search, read, update, or delete.
6. **Sync/change-feeds are rare via MCP:** only the Obsidian plugin (SSE events) and the Zotero/Readwise REST APIs (version/cursor-based) offer incremental sync; everyone else is pull-only.
7. **Vendor MCP strategy splits three ways:** hosted+OAuth (Notion Remote, Capacities, Mem, Readwise, Tana hosted-beta), local-in-app (Obsidian plugin, Tana local, Logseq HTTP-API-wrapped-by-community), and community-only (Logseq, Reflect, Zotero, Obsidian third-party servers).

---

## Source index

| # | Product / surface | Source URL |
|---|---|---|
| 1 | Obsidian — MarkusPfundstein/mcp-obsidian | https://github.com/MarkusPfundstein/mcp-obsidian |
| 2 | Obsidian — cyanheads/obsidian-mcp-server | https://github.com/cyanheads/obsidian-mcp-server |
| 3 | Obsidian — bitbonsai/mcpvault | https://github.com/bitbonsai/mcpvault |
| 4 | Obsidian — StevenStavrakis/obsidian-mcp | https://github.com/StevenStavrakis/obsidian-mcp |
| 5 | Obsidian Local REST API plugin (REST + built-in MCP) | https://github.com/coddingtonbear/obsidian-local-rest-api |
| 6 | Obsidian Local REST API interactive docs | https://coddingtonbear.github.io/obsidian-local-rest-api/ |
| 7 | Capacities MCP guide (tool list) | https://docs.capacities.io/developer/model-context-protocol |
| 8 | Capacities API overview | https://developers.capacities.io/api/overview |
| 9 | Capacities live OpenAPI spec | https://api.capacities.io/openapi.json |
| 10 | Notion Remote MCP overview | https://developers.notion.com/docs/mcp |
| 11 | Notion Remote MCP supported tools | https://developers.notion.com/guides/mcp/mcp-supported-tools |
| 12 | Notion Remote MCP — search tools | https://developers.notion.com/guides/mcp/tools-search |
| 13 | Notion Remote MCP — page tools | https://developers.notion.com/guides/mcp/tools-pages |
| 14 | Notion Remote MCP — database tools | https://developers.notion.com/guides/mcp/tools-databases |
| 15 | Notion Remote MCP — file tools | https://developers.notion.com/guides/mcp/tools-files |
| 16 | Notion Remote MCP — comment tools | https://developers.notion.com/guides/mcp/tools-comments |
| 17 | Notion Remote MCP — skills/agents tools | https://developers.notion.com/guides/mcp/tools-skills-agents |
| 18 | Notion Remote MCP — calendar tools | https://developers.notion.com/guides/mcp/tools-calendars |
| 19 | Notion local MCP server (unmaintained) | https://github.com/makenotion/notion-mcp-server |
| 20 | Logseq plugin API docs | https://plugins-doc.logseq.com/ |
| 21 | Logseq CLI docs (repo) | https://raw.githubusercontent.com/logseq/logseq/master/docs/cli/logseq-cli.md |
| 22 | Logseq community MCP (ergut/mcp-logseq) | https://github.com/ergut/mcp-logseq |
| 23 | Tana Outliner — API and MCP (local + hosted) | https://outliner.tana.inc/learn/features/local-api-mcp |
| 24 | Tana Outliner — docs index (llms.txt) | https://outliner.tana.inc/llms.txt |
| 25 | Tana Input API samples (official repo) | https://github.com/tanainc/tana-input-api-samples |
| 26 | Reflect developer OAuth page | https://reflect.app/developer/oauth |
| 27 | Reflect community MCP (adstastic/reflect-mcp) | https://github.com/adstastic/reflect-mcp |
| 28 | Mem MCP overview | https://docs.mem.ai/mcp/overview |
| 29 | Mem MCP supported tools | https://docs.mem.ai/mcp/supported-tools |
| 30 | Mem API index | https://docs.mem.ai/llms.txt |
| 31 | Readwise MCP (official tool list) | https://readwise.io/mcp |
| 32 | Readwise REST API docs | https://readwise.io/api_deets |
| 33 | Readwise legacy MCP repo (deprecated) | https://github.com/readwiseio/readwise-mcp |
| 34 | Zotero Web API v3 — start page | https://www.zotero.org/support/dev/web_api/v3/start |
| 35 | Zotero Web API v3 — basics (endpoints) | https://www.zotero.org/support/dev/web_api/v3/basics |
| 36 | Zotero community MCP — tools reference | https://github.com/54yyyu/zotero-mcp/blob/main/docs/tools.md |
| 37 | Zotero community MCP — agent guide | https://github.com/54yyyu/zotero-mcp/blob/main/docs/for-agents.md |
