# Serving MCP over HTTP

`pkm-mcp` serves the same tools over stdio and Streamable HTTP. Use stdio
when the agent can start the binary itself, locally or over SSH. Use HTTP
when a long-running agent on another host, such as Hermes on the server host, needs
the vault. This guide describes the HTTP setup that Iris recommended for the
server host. Every example uses a synthetic vault and placeholder names.

## Shape

```
Hermes ──TLS──▶ Caddy (pkm.example.internal:443) ──HTTP──▶ pkm-mcp (127.0.0.1:8765/mcp)
```

- `pkm-mcp` binds a loopback address only. Never bind `0.0.0.0` or publish the
  port on the LAN. TLS terminates in the proxy, not in the process.
- Run one replica. Sessions live in memory; a second replica would need
  sticky sessions.
- If Hermes runs in a container, give it the proxy URL or a private container
  network, not host networking.

## Credentials

Each token belongs to one client. The token alone selects the client, never a
header that the client sends. Every client has its own folder scopes, its own
write permission, its own sessions, and its own audit client id.

1. Generate one token per agent and keep it in that agent's secret store:

   ```sh
   head -c 32 /dev/urandom | base64 | tr -d '/+=' > hermes.token
   chmod 600 hermes.token
   printf %s "$(cat hermes.token)" | sha256sum   # the digest for the clients file
   ```

2. Write the clients file. It holds digests, not tokens. It must have mode
   0600 and must not be readable by group or others.

   ```json
   {"clients": [
     {"id": "hermes", "token_sha256": "<64 hex digits>",
      "read_scope": ["Projects"], "write_scope": ["Projects/Alpha"], "allow_write": true},
     {"id": "reader", "token_sha256": "<64 hex digits>", "read_scope": ["Projects/Beta"]}
   ]}
   ```

   - `id` is 1 to 64 letters, digits, `.`, `_`, or `-`. It is recorded as the
     client in the audit log.
   - When `read_scope` or `write_scope` is omitted, the client inherits the
     command-line scopes. A client scope outside the command-line scope stops
     the server from starting.
   - `allow_write` requires `--allow-write`: a server others reach over the
     network writes only when that is said. (One that an agent starts for
     itself, without `--http`, writes unless it has `--read-only`.) A read-only client has no
     `edit_note` or `apply_batch`.

   For a single client, set `PKM_MCP_TOKEN_FILE` to a private file holding the
   token itself. That client uses the command-line scopes and `PKM_CLIENT_ID`.

## Running pkm-mcp

```sh
PKM_MCP_CLIENTS=/srv/pkm/state/clients.json \
PKM_AUDIT_LOG=/srv/pkm/state/audit.jsonl \
PKM_BATCH_STATE=/srv/pkm/state/batches \
PKM_INDEX_CACHE=/srv/pkm/cache/index \
pkm-mcp /srv/pkm/vault --allow-write --read-scope Projects \
  --http 127.0.0.1:8765 --allowed-host pkm.example.internal
```

- `--allowed-host` lists every `Host` value that reaches the server through
  the proxy. Caddy passes the client's `Host` through unchanged. Loopback
  names are always allowed. A name alone allows any port; `name:port` allows
  only that port. Other hosts get `421` before authentication. This is the
  DNS-rebinding defense, together with the loopback binding.
- Requests that carry an `Origin` header get `403` unless `--allowed-origin`
  lists it (for example `https://app.example.internal:443`). Agents send no
  `Origin`.
- Keep the vault, the state directory (`0700`), and the index cache on
  persistent storage. The audit log and the batch state must be outside the
  vault.

## Tools

Tools are ordinary MCP tools; each tool's description and input schema are the
reference. `detect_conventions` is a read-only tool offered to every client: it
reports the daily-note folder, date format and template, templates folder, task
syntax and counts, likely object types, and `.base` paths that an existing
vault already uses, plus the files it read and skipped. It never writes, so a
host can offer Tasks and Daily as one confirmation in a vault it did not create.
The write tools share one batch path with preview and audit:
`edit_note`, `apply_batch` (with `preview_batch`), `create_note`, `capture`,
`add_task`, and `rename_tag`. `task_filter` reads the vault's global task
filter (`.frostflake/tasks.json`, `#task` by default, empty for every
checkbox); `list_tasks` uses it when `global_filter` is omitted. `add_task`
appends a task line to today's daily note, creating the note through the
daily-notes path when it is missing, and adds the filter tag. `capture` drops
a note into the inbox folder (`Inbox` by default) with `inbox: <source>`,
`created` in UTC, and optional tags. The file is named by the time of the
server's zone (`YYYYMMDDHHmm.md`), with ` 2` after a name that is taken, and
the title is the `title` property; `process_inbox` names it by the title.
`capture` needs `--allow-write` and batch state, like the other batch writers. A vault
can say for itself what its Inbox, tasks and daily notes are; `vault_rules`
reports that, and `capture`, `list_inbox`, `process_inbox`, `add_task` and
`daily_note` follow it.

Agents answer the user's messages with `list_chats`, `read_chat` and
`append_chat_reply` (needs `--allow-write`). A client limited to some folders
is not offered them, because a message can hold any note. A
message is answered once: a second answer gets `message_already_answered`, and
one to another agent's message `message_for_another_agent`.

## Who is connected, and cutting one off

Every client is on this computer's list of agents: with `--as NAME` under that
name, else under the token's `id` or what the client calls itself. A client
that may write also gets a card in the vault, so Settings → AI shows it on
every device. The list is asked before every call. A client that was switched
off there gets the error `agent_cut_off`, a removed one `agent_removed`, until
it is let in or connected again. One that was connected with `--read-only`
gets `agent_read_only` from every tool that writes, also through a server that
was started without it, and `agent_name_taken` means that an agent on another
computer answers to the name. When the list cannot be read nothing is done and
the error is `agent_list_failed`.

This is the switch for a program that keeps to the server. An agent that runs
under your own account can also open the files of the vault without it; only
the rights of that account keep it out.

The list is in `$XDG_DATA_HOME/frostflake/agents/` (default
`~/.local/share`), private to the account. In a container set `XDG_DATA_HOME`
to a folder that is kept and the server may write to; without one every call
gets `agent_list_failed`, because nobody could cut the agent off:

```sh
docker run --rm -i -v /srv/notes:/vault -v pkm-agents:/data \
  -e XDG_DATA_HOME=/data IMAGE /vault
```

## An agent on a NAS, started by a message

On the NAS, as the user that owns the vault's folder (no administrator
rights):

```sh
pkm-mcp connect claude /srv/pkm/vault --for DEVICE_KEY --keep-running
```

Settings → AI → Your own agent writes this command with the key of the device
you are looking at. It adds the MCP server to the agent's own settings, puts
the agent on the list, and with `--keep-running` starts
`pkm-mcp agents /srv/pkm/vault` at every start of the computer (a systemd
service of the account; it prints the command where there is none). Any other
program that reads a message on standard input and prints its answer:

```sh
pkm-mcp connect helper /srv/pkm/vault --for DEVICE_KEY -- my-agent --quiet
```

`--read-only`, `--folder FOLDER` (where it works, outside the vault),
`--place NAME` and `--no-start` do what they say. `agents VAULT` takes the
same `--sync` or `--mesh` settings file as the server, for a NAS that gets the
vault through Frostflake's own sync. There is no ready-made `pkm-mcp` to
download yet: build it (`cargo build --release -p pkm-mcp`) or use the
desktop app's program with `mcp`, such as the AppImage. The Flatpak brings one
for its own computer (docs/flatpak.md).

The digest and maintenance tools (`changes_since`, `suggest_links`,
`explain_change`, `undo_batch`, `extract_section`, `weekly_review`,
`complete_task`) live in the shared core (`pkm-vault-fs`), so desktop and web
hosts can call the same planners later; MCP is their first host.
`changes_since` lists notes created, edited, moved, or deleted since a date
or a revision (moves and deletes come from the audit log; `partial` says when
that log or history was unavailable). `suggest_links` reports unlinked
mentions of other notes' titles and aliases, and notes mentioning this one
without linking it. `explain_change` narrates a past batch from its journal
and the audit log; `undo_batch` reverses an applied batch byte-exactly
through a new journaled batch and refuses with `undo_conflict` when a note
changed since (nothing partial). The batch journal therefore keeps the full
request and the bytes each item replaced. `extract_section` moves a heading
section into a new note as one reviewed batch (`dry_run` first), retargeting
inbound `[[Note#Heading]]` links and rewriting links inside the section.
`weekly_review` buckets done, overdue, and upcoming tasks with notes touched
and the inbox count; `complete_task` checks off, reopens, or reschedules one
task line byte-exactly in the line's own form (Dataview fields or
Tasks-plugin emoji dates), with a `dry_run` preview first. Every write goes
through the batch preview and audit path; the default write mode stays
confirm-before-apply, and dot-folders stay refused (SECRET-01).

`read_note` returns at most 64 KiB of a note at a time (`max_bytes`, up to
256 KiB). A longer note comes back as `range`, with `total_bytes`,
`truncated`, `next_start_byte` and a `read_on` sentence saying how to get the
next part; `revision` is always that of the whole note.

Tools that only prepare a change say so in the first sentence of their
description.

`move_note` renames or moves one note and rewrites the links to it
(`dry_run` first; a write is one batch, so `undo_batch` reverses it, and an
existing target is refused). `create_canvas` writes a new board of cards and
connections and never overwrites one. `create_base` writes a new `.base` file
from a view or from source, and `edit_base` changes one with the same editor
the apps use, keeping every other byte (`dry_run` works on a read-only
client). `find_broken_links` lists wikilinks, embeds, relative Markdown links
and canvas file cards that lead to no file, a page at a time.
`move_done_tasks` takes the finished tasks of a note, with what is indented
under them, to the end of an archive note: the archive is written first and
the tasks are removed second, each at the revision read, so a failure in
between can leave a task in both notes but never loses one.
`move_task` moves one task, with what is indented under it, to the end of
another note that exists or under a heading of the same or another note. It
writes in the same order; when the removal fails it takes the copy back, or
says that the task may now be in both notes.
`search_by_date` finds notes by the day they are about: the `date` property
(or one you name), else the daily note's day, else a `YYYY-MM-DD` in the file
name.

## Caddy

```caddyfile
pkm.example.internal {
	tls internal
	reverse_proxy 127.0.0.1:8765 {
		# Event streams must not be buffered.
		flush_interval -1
		transport http {
			# Above Hermes's 300 s tool timeout.
			read_timeout 360s
			response_header_timeout 360s
		}
	}
}
```

- Keep the default pass-through of `Host` and `Authorization`.
- Do not rewrite or redirect `/mcp` to `/mcp/`, because a redirect can drop
  the session header.
- With nginx instead, set `proxy_buffering off` and `proxy_read_timeout 360s`.
  `pkm-mcp` already sends `X-Accel-Buffering: no`.

## Responses an agent sees

| Situation | Status |
| --- | --- |
| Missing or wrong bearer token | `401` with `WWW-Authenticate: Bearer` |
| Unknown `Host` | `421` |
| Foreign `Origin` | `403` |
| Unknown or expired session id, including after a restart | `404` (the client initializes again) |
| Body over 1 MiB | `413` |

Tool errors are the same as over stdio: `conflict` with `current_revision`,
`out_of_scope`, `links_changed`, and the others. Every one has a stable
`error` code and a `message` that says in words what is wrong and names the
path, index or field; it never holds a place outside the vault.

## Checks

```sh
cargo build --locked --release -p pkm-mcp
python3 scripts/smoke_mcp_http.py target/release/pkm-mcp
```

The smoke test creates its own synthetic vault, token file, and clients file.
It checks authentication, Host and Origin handling, sessions, a
revision-checked edit, an external-edit conflict, and two clients with
different scopes and one audit log.
