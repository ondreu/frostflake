#!/usr/bin/env python3
"""Exercise the MCP subprocess against a synthetic, temporary Markdown vault.

Example: python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'
For Docker, pass docker run with a bind mount using {vault} as its source.
The contract checks run with lexical search (PKM_SEARCH=bm25 unless set).
With --hybrid first, only the hybrid search check runs; it needs the model
from scripts/fetch_model.sh in PKM_MODEL_CACHE or ~/.cache/rust-pkm-models.
"""

import asyncio
import base64
import hashlib
import json
import os
import re
import sys
import tempfile
from datetime import date, timedelta
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

TRANSACTION_FIXTURE = (Path(__file__).resolve().parent.parent
                       / "crates/pkm-core/tests/fixtures/transaction/two-unit.json")


def find_tag(nodes, name):
    """The node named `name` in a list_tags tree, searching its children too."""
    for node in nodes:
        if node["name"] == name:
            return node
        found = find_tag(node["children"], name)
        if found is not None:
            return found
    return None


class Client:
    def __init__(self, process):
        self.process = process
        self.next_id = 1

    async def send(self, message):
        wire = json.dumps({"jsonrpc": "2.0", **message}) + "\n"
        self.process.stdin.write(wire.encode())
        await self.process.stdin.drain()

    async def call(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        await self.send({"id": request_id, "method": method, "params": params})
        line = await asyncio.wait_for(self.process.stdout.readline(), timeout=20)
        if not line:
            raise RuntimeError(f"MCP server closed stdout while handling {method}")
        response = json.loads(line)
        assert response["id"] == request_id, response
        return response

    async def result(self, method, params):
        response = await self.call(method, params)
        assert "result" in response, response
        return response["result"]

    async def tool(self, name, arguments):
        return await self.result("tools/call", {"name": name, "arguments": arguments})


# The list of connected agents (`pkm_mcp::data_dir`) of a test stays out of the
# user's own data folder, also in the scripts that import this one.
if "PKM_TEST_AGENT_DATA" not in os.environ:
    _agent_data = tempfile.TemporaryDirectory(prefix="pkm-agent-data-")
    os.environ["PKM_TEST_AGENT_DATA"] = os.environ["XDG_DATA_HOME"] = _agent_data.name


def names_in(root):
    """What the vault holds, without the card of a client that may write."""
    found = {str(path.relative_to(root)) for path in root.rglob("*")}
    cards = {name for name in found if name.startswith(".frostflake/agents/")}
    assert len(cards) <= 1, cards
    found -= cards | {".frostflake/agents"} if cards else set()
    if cards and not any(name.startswith(".frostflake/") for name in found):
        found.discard(".frostflake")
    return sorted(found)


@asynccontextmanager
async def connect(command, root, *, writable=False, search=None, extra=(), extra_env=None,
                  stderr=None, capabilities=None):
    args = [argument.replace("{vault}", str(root)) for argument in command]
    args.append("--allow-write" if writable else "--read-only")
    args.extend(extra)
    env = dict(os.environ)
    env.update(extra_env or {})
    # Temporary vaults would leave vector caches behind; keep them in memory.
    env.setdefault("PKM_INDEX_CACHE", "off")
    if search == "hybrid":
        env.pop("PKM_SEARCH", None)
    else:
        env.setdefault("PKM_SEARCH", search or "bm25")
    # One JSON-RPC response is a line; tools/list alone is past asyncio's 64 KiB default.
    process = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=stderr,
        env=env, limit=4 * 1024 * 1024,
    )
    try:
        client = Client(process)
        initialized = await client.result("initialize", {
            "protocolVersion": "2025-11-25",
            "capabilities": capabilities or {},
            "clientInfo": {"name": "rust-pkm-smoke", "version": "0.1.0"},
        })
        assert initialized["protocolVersion"] == "2025-11-25", initialized
        assert initialized["serverInfo"]["name"] == "pkm-mcp", initialized
        await client.send({"method": "notifications/initialized"})
        yield client
    finally:
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), timeout=5)
        except TimeoutError:
            process.kill()
            await process.wait()
        assert process.returncode == 0, process.returncode


async def import_smoke(command):
    """An import runs only after the person says yes in their own client."""
    if command[0] == "docker":
        return  # The source lies outside the container's mount.
    with TemporaryDirectory(prefix="pkm-mcp-import-") as place:
        place = Path(place)
        vault, source = place / "vault", place / "Source"
        for folder in (vault, source / "Books"):
            folder.mkdir(parents=True)
        for name in ("Dune", "Emma", "Walden"):
            (source / "Books" / f"{name}.md").write_text(f"---\nauthor: A\nmood: calm\n---\n{name}\n")
        before = {path: path.read_bytes() for path in source.rglob("*.md")}

        async def apply(client, plan_id, target, answer):
            """Calls apply_import and answers the server's question, if it asks."""
            client.next_id += 1
            request_id = client.next_id
            await client.send({"id": request_id, "method": "tools/call", "params": {
                "name": "apply_import", "arguments": {
                    "source": str(source), "destination": str(target), "choices": choices, "plan_id": plan_id}}})
            asked = None
            while True:
                message = json.loads(await asyncio.wait_for(client.process.stdout.readline(), timeout=30))
                if message.get("method") == "elicitation/create":
                    asked = message["params"]["message"]
                    await client.send({"id": message["id"], "result": answer})
                elif message.get("id") == request_id and "method" not in message:
                    client.next_id += 1
                    return asked, message["result"]["structuredContent"]

        yes = {"action": "accept", "content": {"approve": True}}
        for capabilities, answer, expected in (
            ({}, yes, "approval_unavailable"),
            ({"elicitation": {}}, {"action": "decline"}, "not_approved"),
            ({"elicitation": {}}, {"action": "accept", "content": {"approve": False}}, "not_approved"),
            ({"elicitation": {}}, yes, None),
        ):
            async with connect(command, vault, writable=True, capabilities=capabilities) as client:
                found = (await client.tool("suggest_import_types", {"source": str(source)}))["structuredContent"]
                book = found["suggestions"]["types"][0]
                assert (book["name"], len(book["sure"])) == ("Book", 3), found
                choices = {"types": [{"name": "Novel", "from": [{"suggestion": book["id"]}]}]}
                target = place / "Imported"
                plan = (await client.tool("preview_import", {
                    "source": str(source), "destination": str(target), "choices": choices}))["structuredContent"]
                assert not target.exists(), "a preview writes nothing"
                asked, stale = await apply(client, "0" * 64, target, yes)
                assert asked is None and stale["error"] == "stale_plan", stale
                asked, outcome = await apply(client, plan["plan_id"], target, answer)
                if expected:
                    assert outcome["error"] == expected, outcome
                    assert not target.exists(), "nothing is written without an approval"
                else:
                    assert "3 notes" in asked and str(target) in asked and "3 Novels" in asked, asked
                    assert "mood: calm" in (target / "Novels" / "Dune.md").read_text(), outcome
                    assert (target / outcome["report_path"]).exists(), outcome
        assert before == {path: path.read_bytes() for path in source.rglob("*.md")}, "the source changed"
        async with connect(command, vault, writable=True, capabilities={"elicitation": {}}) as client:
            bad = place / "missing" / ".." / source.name / "Imported"
            refused = (await client.tool("preview_import", {
                "source": str(source), "destination": str(bad)}))["structuredContent"]
            assert refused.get("error") == "preview_failed", refused
            asked, outcome = await apply(client, "0" * 64, bad, yes)
            assert asked is None and outcome.get("error") == "apply_failed", outcome
            assert not (source / "Imported").exists(), "a `..` destination must not write into the source"
        async with connect(command, vault) as client:
            tools = {tool["name"] for tool in (await client.result("tools/list", {}))["tools"]}
            assert "apply_import" not in tools, "a read-only client cannot import"
    print("MCP import smoke passed: suggestions, preview, refusals and an approved import")


def refusal(content):
    """A refusal without its sentence, which every refusal has."""
    content = dict(content)
    assert content.pop("message", ""), content
    return content


async def smoke(command, root, *, batches=False, recovery=False):
    note = root / "Today.md"
    source = "\ufeff# Today\r\n\r\nRésumé text.\r\n- [ ] [[Research]] [x-import:: preserve]\r\n"
    note.write_bytes(source.encode())
    async with connect(command, root) as client:
        tools = (await client.result("tools/list", {}))["tools"]
        assert {tool["name"] for tool in tools} == {
            "read_note", "list_notes", "list_tasks", "search", "resolve_citation", "preview_batch", "preview_folder",
            "list_artifact_types", "read_artifact", "create_artifact", "update_artifact", "embed_artifact",
            "list_home_cards", "list_chats", "read_chat",
            "vault_access", "list_note_types", "query_base", "read_sheet", "read_csv_block",
            "edit_csv_block", "convert_table_to_csv", "convert_csv_block_to_table",
            "list_tags", "rename_tag", "delete_note", "daily_note", "list_daily_notes", "task_filter",
            "list_object_types", "list_property_types", "read_drawing", "read_mermaid", "detect_conventions", "list_comments",
            "similar_pairs", "edit_table", "list_pinned", "query_tasks", "changes_since", "graph",
                    "suggest_links", "weekly_review", "complete_task", "restore_kit", "preview_import", "suggest_import_types",
            "list_inbox", "vault_rules", "process_inbox", "list_templates", "create_from_template", "insert_template", "read_attachment", "list_trash", "restore_from_trash",
            "list_versions", "read_version", "recently_deleted",
            "preview_schema_change", "preview_type_change", "preview_bulk_change",
            "move_note", "edit_base", "find_broken_links", "move_done_tasks", "move_task", "search_by_date", "help"}, tools
        # rename_tag and delete_note write when not a dry run, and daily_note
        # creates a missing note when writes are allowed (here it only opens one),
        # so they are the exceptions. pin_note/unpin_note are removed read-only.
        assert all(tool["annotations"]["readOnlyHint"] is True
                   for tool in tools
                   if tool["name"] not in ("edit_csv_block", "convert_table_to_csv", "convert_csv_block_to_table", "edit_table", "rename_tag", "delete_note", "daily_note", "complete_task", "apply_home_change", "process_inbox", "create_from_template", "insert_template", "restore_from_trash",
                                          "move_note", "edit_base", "move_done_tasks", "move_task")), tools
        read = await client.tool("read_note", {"path": note.name})
        assert read["structuredContent"]["source"] == source, read
        denied = await client.call("tools/call", {"name": "edit_note", "arguments": {
            "path": note.name, "expected_revision": read["structuredContent"]["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "Blocked.",
        }})
        assert "error" in denied or denied["result"]["isError"] is True, denied
        search = (await client.tool("search", {"query": "resume"}))["structuredContent"]
        assert search["hits"][0]["excerpt"] == "Résumé text.", search
        similar = (await client.tool("similar_pairs", {}))["structuredContent"]
        assert similar == {"pairs": []}, similar
        # Today.md links to the unresolved [[Research]], so the graph has the note
        # plus that ghost target and the one edge between them.
        graph = (await client.tool("graph", {}))["structuredContent"]
        assert graph["total"] == 2, graph
        assert {node["id"] for node in graph["nodes"]} == {note.name, "Research"}, graph
        assert any(node["id"] == "Research" and node["ghost"] is True for node in graph["nodes"]), graph
        assert len(graph["edges"]) == 1, graph
        listing = (await client.tool("list_notes", {}))["structuredContent"]
        entry = next(item for item in listing["entries"] if item["path"] == note.name)
        assert entry["kind"] == "note" and entry["title"] == "Today", listing
        assert entry["revision"] == read["structuredContent"]["revision"], listing
        assert entry["size"] == len(source.encode()), listing
        start = source.encode().index("Résumé".encode())
        part = (await client.tool("read_note", {
            "path": note.name, "start_byte": start, "end_byte": start + 2, "context_lines": 1,
            "include_metadata": True, "include_backlinks": True,
        }))["structuredContent"]
        assert "source" not in part and part["revision"] == read["structuredContent"]["revision"], part
        assert part["range"]["text"] == "\r\nRésumé text.\r\n- [ ] [[Research]] [x-import:: preserve]\r\n", part
        assert source.encode()[part["range"]["start_byte"]:part["range"]["end_byte"]].decode() == part["range"]["text"]
        links = part["metadata"]["links"]
        assert [(link["kind"], link["target"], link["resolved_path"]) for link in links] == [
            ("wikilink", "Research", None)], part
        assert part["metadata"]["frontmatter"] is None and part["metadata"]["tags"] == [], part
        assert part["backlinks"] == [], part
        # A linked neighbour brings its block context (item #11).
        source_note = root / "Links.md"
        source_note.write_text("See [[Today]] in context here.\n")
        linked = (await client.tool("read_note", {
            "path": "Today.md", "include_backlinks": True}))["structuredContent"]
        hits = [b for b in linked["backlinks"] if b["path"] == "Links.md"]
        assert len(hits) == 1, linked["backlinks"]
        hit = hits[0]
        assert hit["link_context"]["context"] == "See [[Today]] in context here.", hit
        hl = hit["link_context"]["highlight"]
        assert hit["link_context"]["context"][hl["utf16_start"]:hl["utf16_end"]] == "[[Today]]", hit
        assert hit["link_context"]["context"].encode()[hl["byte_start"]:hl["byte_end"]] == b"[[Today]]", hit
        assert hit["link_context"]["block_start_byte"] == 0, hit
        assert hit["link_context"]["block_end_byte"] == len("See [[Today]] in context here."), hit
        source_note.unlink()
        # global_filter null: the smoke note's checkbox carries no #task tag.
        task_page = (await client.tool("list_tasks", {"global_filter": None}))["structuredContent"]
        [task] = task_page["tasks"]
        assert task["path"] == note.name and task["status"] == "open", task_page
        assert task["text"] == "[[Research]] [x-import:: preserve]", task_page
        assert source.encode()[task["start_byte"]:task["end_byte"]] == "- [ ] [[Research]] [x-import:: preserve]".encode()
        # query_tasks runs under the vault's global filter (#task), unlike
        # list_tasks above with an explicit null.
        query_note = root / "Query.md"
        query_note.write_text("- [ ] Research the vault #task\n- [x] Done research #task\n")
        try:
            queried = (await client.tool("query_tasks", {
                "source": "not done\ndescription includes Research",
                "today": "2026-12-11",
            }))["structuredContent"]
            assert [hit["text"] for hit in queried["tasks"]] == ["Research the vault"], queried
            assert queried["tasks"][0]["path"] == "Query.md", queried
        finally:
            query_note.unlink()
        bad_query = await client.call("tools/call", {"name": "query_tasks", "arguments": {
            "source": "frobnicate everything", "today": "2026-12-11"}})
        assert "frobnicate everything" in str(bad_query), bad_query
        auto = (await client.tool("query_base", {}))["structuredContent"]
        assert auto["views"][0]["name"] == "All notes", auto
        assert note.name in [row["path"] for group in auto["groups"] for row in group["rows"]], auto
        base_file = root / "Smoke.base"
        base_file.write_text(
            "filters: 'file.hasLink(\"Research\")'\nsummaries: {}\nfutureField: 1\n"
            "views:\n  - type: table\n    name: Linked\n    order: [file.basename, file.links]\n")
        try:
            saved = (await client.tool("query_base", {"base": base_file.name, "limit": 1}))["structuredContent"]
        finally:
            base_file.unlink()
        assert saved["total"] == 1 and saved["truncated"] is False, saved
        assert saved["returned"] == 1 and saved["next_offset"] is None, saved
        assert saved["view_limited"] is False, saved
        page = (await client.tool("query_base", {"limit": 1}))["structuredContent"]
        rows = [row["path"] for group in auto["groups"] for row in group["rows"]]
        if len(rows) > 1:
            assert page["truncated"] is True and page["next_offset"] == 1, page
            rest = (await client.tool("query_base", {"offset": 1, "limit": 500}))["structuredContent"]
            assert [row["path"] for group in page["groups"] + rest["groups"] for row in group["rows"]] == rows, rest
        assert saved["groups"][0]["rows"][0]["cells"] == ["Today", ["Research"]], saved
        assert saved["unsupported"] == ["the futureField field"], saved
        bad = await client.tool("query_base", {"base": note.name})
        assert bad["isError"] is True and "invalid_base" in json.dumps(bad), bad
        untagged = (await client.tool("search", {"query": "resume", "tags": ["lab"]}))["structuredContent"]
        assert untagged["hits"] == [], untagged
        tagged_list = (await client.tool("list_notes", {"tags": ["lab"]}))["structuredContent"]
        assert all(entry["kind"] == "folder" for entry in tagged_list["entries"]), tagged_list
        exact_list = (await client.tool("list_notes", {"tags": ["lab"], "tag_match": "exact"}))["structuredContent"]
        assert exact_list == tagged_list, exact_list
        escape = await client.tool("list_notes", {"folder": "../"})
        assert escape["isError"] is True, escape
        # CSV blocks in notes: read the grid and display values, and plan a
        # formula edit with dry_run while no writes are allowed.
        block_note = root / "Block.md"
        block_source = "# Parts\n\n```csv\nname,qty\nPump,2\n```\n\nEnd.\n"
        block_note.write_bytes(block_source.encode())
        block_read = (await client.tool("read_csv_block", {"path": block_note.name, "index": 0}))["structuredContent"]
        assert block_read["grid"]["rows"] == [["name", "qty"], ["Pump", "2"]], block_read
        block_dry = (await client.tool("edit_csv_block", {
            "path": block_note.name, "expected_revision": hashlib.sha256(block_source.encode()).hexdigest(),
            "index": 0, "edit": {"op": "set_cell", "row": 1, "column": 1, "value": "=2*3"}, "dry_run": True,
        }))["structuredContent"]
        assert block_dry["dry_run"] is True and block_dry["changed"] is True, block_dry
        assert block_note.read_bytes() == block_source.encode(), "dry run wrote the note"
        block_note.unlink()
        # Nested tags: the tree counts inline and frontmatter tags; a rename dry run
        # lists its updates and writes nothing; a write on a read-only server is refused.
        tags_note = root / "Tags.md"
        tags_source = "---\ntags: [area/home]\n---\n#project/alpha and #project\n"
        tags_note.write_bytes(tags_source.encode())
        try:
            tree = (await client.tool("list_tags", {}))["structuredContent"]
            assert tree["tagged_notes"] == 1, tree
            project = find_tag(tree["tags"], "project")
            assert (project["segment"], project["direct_notes"], project["total_notes"]) == (
                "project", 1, 1), tree
            alpha = find_tag(project["children"], "project/alpha")
            assert alpha["segment"] == "alpha" and alpha["direct_notes"] == 1, project
            area = find_tag(tree["tags"], "area")
            assert (area["direct_notes"], area["total_notes"]) == (0, 1), tree
            assert find_tag(area["children"], "area/home")["total_notes"] == 1, area
            prefixed = (await client.tool("list_tags", {"prefix": "#Project"}))["structuredContent"]
            assert [node["name"] for node in prefixed["tags"]] == ["project"], prefixed
            assert prefixed["tags"][0]["total_notes"] == 1, prefixed
            missing = (await client.tool("list_tags", {"prefix": "pro"}))["structuredContent"]
            assert missing["tags"] == [], missing
            dry = (await client.tool("rename_tag", {
                "from": "project", "to": "work", "dry_run": True}))["structuredContent"]
            assert dry["dry_run"] is True and dry["status"] == "would_apply", dry
            assert [update["path"] for update in dry["tag_updates"]] == ["Tags.md", "Tags.md"], dry
            # Empty lists are left out of the preview.
            assert "skipped_notes" not in dry and dry["plan"], dry
            assert tags_note.read_bytes() == tags_source.encode(), "rename dry run wrote the note"
            refused = await client.tool("rename_tag", {
                "from": "project", "to": "work", "batch_id": "read-only", "plan": dry["plan"]})
            assert refused["structuredContent"]["error"] == "read_only", refused
            assert tags_note.read_bytes() == tags_source.encode()
            # delete_note: a dry run lists the broken link without writing,
            # and a write on a read-only server is refused.
            target_note = root / "Delete target.md"
            linking_note = root / "Delete linking.md"
            target_note.write_text("# Delete target\n")
            linking_note.write_text("See [[Delete target]].\n")
            try:
                read = (await client.tool("read_note", {"path": target_note.name}))["structuredContent"]
                dry = (await client.tool("delete_note", {
                    "path": target_note.name, "expected_revision": read["revision"],
                    "dry_run": True}))["structuredContent"]
                assert dry["dry_run"] is True and dry["status"] == "would_apply", dry
                assert len(dry["broken_links"]) == 1 and dry["broken_links"][0]["path"] == linking_note.name, dry
                assert target_note.exists(), "delete dry run removed the note"
                refused = await client.tool("delete_note", {
                    "path": target_note.name, "expected_revision": read["revision"],
                    "batch_id": "delete-readonly"})
                assert refused["structuredContent"]["error"] == "read_only", refused
                assert target_note.exists()
            finally:
                target_note.unlink(missing_ok=True)
                linking_note.unlink(missing_ok=True)
        finally:
            tags_note.unlink()
        # Attachments through MCP: a read-only client describes an image and
        # reads its bytes and a text file's text, but the write tool is not
        # offered and nothing is written.
        image = b"\x89PNG\r\n\x1a\n" + b"synthetic chart bytes"
        (root / "Attachments").mkdir(parents=True, exist_ok=True)
        (root / "Attachments" / "chart.png").write_bytes(image)
        (root / "Attachments" / "notes.txt").write_text("plain text\n", encoding="utf-8")
        info = (await client.tool("read_attachment", {"path": "Attachments/chart.png"}))["structuredContent"]
        assert info["path"] == "Attachments/chart.png", info
        assert info["size"] == len(image), info
        assert info["file_kind"] == {"kind": "image", "mime": "image/png"}, info
        assert len(info["revision"]) == 64, info
        assert "bytes_base64" not in info and "text" not in info, info
        with_bytes = (await client.tool(
            "read_attachment", {"path": "Attachments/chart.png", "include_bytes": True}
        ))["structuredContent"]
        assert base64.b64decode(with_bytes["bytes_base64"]) == image, with_bytes
        text = (await client.tool(
            "read_attachment", {"path": "Attachments/notes.txt", "include_text": True}
        ))["structuredContent"]
        assert text["text"] == "plain text\n", text
        refused = await client.tool(
            "read_attachment", {"path": "Attachments/chart.png", "include_text": True}
        )
        assert refused.get("isError"), refused
        # Pinned notes: a missing pin file lists none read-only; the write
        # tools are not offered on a read-only server and nothing is written.
        pinned = (await client.tool("list_pinned", {}))["structuredContent"]
        assert pinned["pinned"] == [], pinned
        offered = {tool["name"] for tool in (await client.result("tools/list", {}))["tools"]}
        assert "pin_note" not in offered and "unpin_note" not in offered, offered
        assert "import_attachment" not in offered and "read_attachment" in offered, offered
        assert "append_chat_reply" not in offered and "list_chats" in offered, offered
        assert not (root / ".frostflake" / "pinned.json").exists()
    assert note.read_bytes() == source.encode()

    async with connect(command, root, writable=True) as client:
        tools = (await client.result("tools/list", {}))["tools"]
        expected = {"read_note", "list_notes", "list_tasks", "edit_note", "search", "resolve_citation",
                    "list_artifact_types", "read_artifact", "create_artifact", "update_artifact", "embed_artifact",
                    "list_home_cards", "add_home_card", "update_home_card", "move_home_card",
                    "remove_home_card", "apply_home_change", "list_chats", "read_chat", "append_chat_reply",
                    "preview_batch", "preview_folder", "vault_access", "list_note_types", "query_base", "read_sheet", "read_csv_block", "read_csv_block",
                    "set_cell", "edit_canvas_card", "change_canvas", "edit_table", "edit_csv_block", "convert_table_to_csv", "convert_csv_block_to_table",
                    "list_tags", "rename_tag", "delete_note", "daily_note", "list_daily_notes", "task_filter",
                    "list_object_types", "list_property_types", "read_drawing", "read_mermaid", "detect_conventions", "list_comments",
                    "edit_mermaid", "add_comment", "edit_comment", "remove_comment", "similar_pairs", "graph",
                    "list_pinned", "pin_note", "unpin_note", "query_tasks", "changes_since",
                    "list_trash", "restore_from_trash",
                    "suggest_links", "weekly_review", "complete_task", "restore_kit", "preview_import", "suggest_import_types",
                    "list_inbox", "vault_rules", "process_inbox", "list_templates", "create_from_template", "insert_template",
                    "create_object_type", "create_type_template", "update_object_type", "remove_object_type", "adopt_object_candidate",
                    "set_property_type",
                    "list_versions", "read_version", "recently_deleted", "restore_version",
                    "preview_schema_change", "preview_type_change", "preview_bulk_change",
                    "create_canvas", "add_agent_rule", "create_base", "edit_base", "move_note", "find_broken_links",
                    "move_done_tasks", "move_task", "search_by_date", "help"}
        if batches:
            expected.update({"apply_batch", "create_note", "capture", "create_object", "create_object_type", "create_type_template", "update_object_type", "rename_object_type", "remove_object_type", "adopt_object_candidate", "set_property_type",
                             "create_drawing", "edit_drawing", "add_task", "edit_task", "convert_task", "explain_change",
                             "undo_batch", "extract_section", "delete_forever", "apply_folder", "undo_folder",
                             "apply_schema_change", "undo_schema_change", "apply_type_change", "undo_type_change", "apply_bulk_change", "undo_bulk_change"})
        # read_attachment is offered whenever read_note is; import only to a
        # writable client, then only under a free name, byte-exact.
        expected.add("read_attachment")
        expected.add("import_attachment")
        expected.add("apply_import")
        if recovery:
            expected.update({"list_recoveries", "read_recovery", "acknowledge_recovery",
                             "prune_recovery"})
        listed = {tool["name"] for tool in tools}
        assert listed == expected, tools
        # The batch create tools, capture and the object create included, are
        # offered only with a writable client that has the batch journal.
        assert ("create_object" in listed) == batches, listed
        assert ("create_drawing" in listed) == batches, listed
        assert ("edit_drawing" in listed) == batches, listed
        assert "read_drawing" in listed, listed
        # import_attachment: a chart lands under Attachments/, a second copy
        # under the next free name, and the read-back bytes are exact.
        payload = base64.b64encode(b"\x89PNG\r\n\x1a\nagent chart").decode()
        imported = (await client.tool("import_attachment", {
            "bytes_base64": payload, "name": "chart.png"}))["structuredContent"]
        assert imported["path"] == "Attachments/chart 1.png", imported
        assert imported["embed"] == "![[Attachments/chart 1.png]]", imported
        assert (root / "Attachments" / "chart 1.png").read_bytes() == \
            b"\x89PNG\r\n\x1a\nagent chart"
        again = (await client.tool("import_attachment", {
            "bytes_base64": payload, "name": "chart.png"}))["structuredContent"]
        assert again["path"] == "Attachments/chart 2.png", again
        back = (await client.tool("read_attachment", {
            "path": "Attachments/chart 1.png", "include_bytes": True}
        ))["structuredContent"]
        assert base64.b64decode(back["bytes_base64"]) == b"\x89PNG\r\n\x1a\nagent chart", back
        bad = await client.tool("import_attachment", {
            "bytes_base64": payload, "name": "../evil.png"})
        assert bad.get("isError") or bad.get("structuredContent", {}).get("error"), bad
        # Pinned notes through the writable client: pin, list, duplicate
        # refused, unpin, and the file bytes; a stale revision conflicts.
        pinned_file = root / ".frostflake" / "pinned.json"
        pinned = (await client.tool("pin_note", {"path": note.name}))["structuredContent"]
        assert pinned["pinned"] == [{"path": note.name, "missing": False}], pinned
        assert pinned_file.read_text() == '{\n  "pinned": [\n    "Today.md"\n  ]\n}\n'
        listed_pinned = (await client.tool("list_pinned", {}))["structuredContent"]
        assert listed_pinned["pinned"] == pinned["pinned"], listed_pinned
        assert listed_pinned["revision"] == pinned["revision"], listed_pinned
        duplicate = (await client.tool("pin_note", {"path": note.name}))["structuredContent"]
        assert duplicate["error"] == "already_pinned", duplicate
        print("Pinned notes step passed: pin, list, duplicate refused, unpin round-trip.")
        unpinned = (await client.tool("unpin_note", {
            "path": note.name, "expected_revision": listed_pinned["revision"]}))["structuredContent"]
        assert unpinned["pinned"] == [], unpinned
        assert pinned_file.read_text() == '{"pinned": []}\n'
        stale = (await client.tool("unpin_note", {
            "path": note.name, "expected_revision": listed_pinned["revision"]}))["structuredContent"]
        assert stale["error"] == "conflict", stale
        original = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        old_text = "Résumé text"
        start = source.encode().index(old_text.encode())
        patch = {
            "path": note.name,
            "expected_revision": original["revision"],
            "start_byte": start,
            "end_byte": start + len(old_text.encode()),
            "replacement": "New text",
        }
        updated_text = source.replace(old_text, patch["replacement"])
        updated = (await client.tool("edit_note", patch))["structuredContent"]
        index_status = updated.pop("search_index")
        assert index_status["dense"] == "unavailable", index_status
        assert index_status["ranking"].startswith("bm25-"), index_status
        if recovery:
            record_id = updated.pop("recovery_id")
            report = (await client.tool("read_recovery", {"id": record_id}))["structuredContent"]
            assert report["status"] == "applied", report
            assert report["displaced"]["source"] == source, report
        assert updated["source"] == updated_text, updated
        assert updated["revision"] != original["revision"], updated
        assert note.read_bytes() == updated_text.encode()
        read = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        assert read == updated, read

        external = updated_text + "\r\nChange outside MCP.\r\n"
        note.write_bytes(external.encode())
        patch["expected_revision"] = updated["revision"]
        conflict = await client.tool("edit_note", patch)
        assert conflict["isError"] is True, conflict
        current = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        assert refusal(conflict["structuredContent"]) == {
            "error": "conflict", "current_revision": current["revision"]
        }, conflict
        assert note.read_bytes() == external.encode()
        # The pin step above left the (now empty) pin file behind, and the
        # attachment step in the read-only pass left its Attachments/ folder.
        assert {path.name for path in root.iterdir()} == {note.name, ".frostflake", "Attachments"}

        # Sheets: read as rows, change cell by cell; edit_note refuses them.
        sheet = root / "Prices.csv"
        sheet_source = 'item,price\r\npump,"1,200"\r\nvalve,80'
        sheet.write_bytes(sheet_source.encode())
        page = (await client.tool("read_sheet", {"path": sheet.name, "row_limit": 2}))["structuredContent"]
        assert page["rows"] == [["item", "price"], ["pump", "1,200"]], page
        assert (page["total_rows"], page["total_columns"], page["next_row"]) == (3, 2, 2), page
        refused = await client.tool("edit_note", {
            "path": sheet.name, "expected_revision": page["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "a,b,c\n"})
        assert refused["isError"] is True and refused["structuredContent"]["error"] == "not_a_note", refused
        cell = (await client.tool("set_cell", {
            "path": sheet.name, "expected_revision": page["revision"],
            "row": 2, "column": 1, "value": 'say "hi", twice'}))["structuredContent"]
        cell.pop("recovery_id", None)
        cell.pop("search_index", None)
        assert cell["old_value"] == "80" and cell["changed"] is True, cell
        assert sheet.read_bytes() == b'item,price\r\npump,"1,200"\r\nvalve,"say ""hi"", twice"'
        stale = await client.tool("set_cell", {
            "path": sheet.name, "expected_revision": page["revision"], "row": 0, "column": 0, "value": "x"})
        assert refusal(stale["structuredContent"]) == {"error": "conflict", "current_revision": cell["revision"]}, stale
        sheet.write_bytes(b'a,"unclosed\n')
        broken = await client.tool("read_sheet", {"path": sheet.name})
        assert broken["structuredContent"]["error"] == "invalid_sheet", broken
        sheet.unlink()
        canvas = root / "Plant.canvas"
        board = b'{"nodes":[ {"id":"a","type":"text","text":"Pump","x":0,"y":0,"width":200,"height":60} ],"edges":[]}'
        canvas.write_bytes(board)
        listed = (await client.tool("list_notes", {"folder": ""}))["structuredContent"]
        assert {"kind": "canvas", "path": "Plant.canvas", "name": "Plant.canvas"} in listed["entries"], listed
        canvas_note = (await client.tool("read_note", {"path": canvas.name}))["structuredContent"]
        refused = await client.tool("edit_note", {
            "path": canvas.name, "expected_revision": canvas_note["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "x"})
        assert refused["structuredContent"]["error"] == "not_a_note", refused
        assert canvas.read_bytes() == board
        moved = await client.tool("edit_canvas_card", {
            "path": canvas.name, "expected_revision": canvas_note["revision"], "id": "a",
            "x": 40, "text": 'Pump "B"'})
        moved = moved["structuredContent"]
        moved.pop("recovery_id", None)
        assert moved["changed"] is True, moved
        assert canvas.read_bytes() == board.replace(b'"Pump","x":0', b'"Pump \\"B\\"","x":40'), canvas.read_bytes()
        gone = await client.tool("edit_canvas_card", {
            "path": canvas.name, "expected_revision": moved["revision"], "id": "zz", "x": 1})
        assert gone["structuredContent"]["error"] == "node_not_found", gone
        # Several changes as one write, laid out like the file's entries.
        changes = {"path": canvas.name, "expected_revision": moved["revision"], "ops": [
            {"op": "add", "node": {"id": "b", "type": "link", "url": "https://example.com/",
                                   "x": 300, "y": 0, "width": 100, "height": 100}},
            {"op": "connect", "edge": {"id": "e", "fromNode": "a", "toNode": "b"}},
            {"op": "move", "ids": ["a"], "dx": -40, "dy": 10},
        ]}
        changed = (await client.tool("change_canvas", changes))["structuredContent"]
        changed.pop("recovery_id", None)
        assert changed["changed"] is True, changed
        assert canvas.read_bytes() == (
            b'{"nodes":[ {"id":"a","type":"text","text":"Pump \\"B\\"","x":0,"y":10,"width":200,"height":60}, '
            b'{"id":"b","type":"link","url":"https://example.com/","x":300,"y":0,"width":100,"height":100} ],'
            b'"edges":[ {"id":"e","fromNode":"a","toNode":"b"} ]}'), canvas.read_bytes()
        stale = await client.tool("change_canvas", changes)
        assert refusal(stale["structuredContent"]) == {"error": "conflict", "current_revision": changed["revision"]}, stale
        changes["expected_revision"] = changed["revision"]
        changes["ops"] = [{"op": "remove", "id": "b"}, {"op": "connect", "edge": {"id": "e2", "fromNode": "a", "toNode": "b"}}]
        refused = await client.tool("change_canvas", changes)
        assert refused["isError"] is True and refused["structuredContent"]["error"] == "node_not_found", refused
        canvas.unlink()

        # Table structure: a dry run plans the patch and writes nothing;
        # the write applies it. Markdown tables hold no formulas: a
        # `%% =… %%` cell is plain text and moves verbatim with its row,
        # without reference rewriting or recalculation.
        tabled = root / "Tabled.md"
        tabled_source = ("# Tabled\n\n| Item | Qty | Total |\n|---|--:|--:|\n"
                         "| Pump | 1 | 0 %% =B3*10 %% |\n| Valve | 2 | 0 %% =B2*10 %% |\n")
        tabled.write_bytes(tabled_source.encode())
        try:
            read = (await client.tool("read_note", {"path": tabled.name}))["structuredContent"]
            planned = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": read["revision"], "table_index": 0,
                "op": "sort", "column": 1, "direction": "descending", "dry_run": True}))["structuredContent"]
            assert planned["changed"] is True and planned["dry_run"] is True and planned["patch"], planned
            assert tabled.read_bytes() == tabled_source.encode(), "dry run wrote the note"
            sorted_table = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": read["revision"], "table_index": 0,
                "op": "sort", "column": 1, "direction": "descending", "reason": "smoke"}))["structuredContent"]
            assert sorted_table["changed"] is True and sorted_table["patch"] == planned["patch"], sorted_table
            after_sort = ("# Tabled\n\n| Item | Qty | Total |\n|---|--:|--:|\n"
                          "| Valve | 2 | 0 %% =B2*10 %% |\n| Pump | 1 | 0 %% =B3*10 %% |\n")
            assert tabled.read_bytes() == after_sort.encode(), tabled.read_bytes()
            # Move the first row (Valve) down: its cell text travels with it.
            moved = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": sorted_table["revision"], "table_index": 0,
                "op": "move_row", "from": 1, "to": 2}))["structuredContent"]
            assert moved["changed"] is True, moved
            after_move = ("# Tabled\n\n| Item | Qty | Total |\n|---|--:|--:|\n"
                          "| Pump | 1 | 0 %% =B3*10 %% |\n| Valve | 2 | 0 %% =B2*10 %% |\n")
            assert tabled.read_bytes() == after_move.encode(), tabled.read_bytes()
            # Fill down copies the source cell's text verbatim; no recalculation.
            filled = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": moved["revision"], "table_index": 0,
                "op": "fill_down", "column": 2, "from_row": 1, "to_row": 2}))["structuredContent"]
            assert filled["changed"] is True, filled
            after_fill = ("# Tabled\n\n| Item | Qty | Total |\n|---|--:|--:|\n"
                          "| Pump | 1 | 0 %% =B3*10 %% |\n| Valve | 2 | 0 %% =B3*10 %% |\n")
            assert tabled.read_bytes() == after_fill.encode(), tabled.read_bytes()
            duplicated = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": filled["revision"], "table_index": 0,
                "op": "duplicate_row", "row": 1}))["structuredContent"]
            assert duplicated["changed"] is True, duplicated
            after_dup = ("# Tabled\n\n| Item | Qty | Total |\n|---|--:|--:|\n"
                         "| Pump | 1 | 0 %% =B3*10 %% |\n| Pump | 1 | 0 %% =B3*10 %% |\n"
                         "| Valve | 2 | 0 %% =B3*10 %% |\n")
            assert tabled.read_bytes() == after_dup.encode(), tabled.read_bytes()
            dup_col = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": duplicated["revision"], "table_index": 0,
                "op": "duplicate_column", "column": 1}))["structuredContent"]
            assert dup_col["changed"] is True, dup_col
            aligned = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": dup_col["revision"], "table_index": 0,
                "op": "set_alignment", "column": 1, "alignment": "center"}))["structuredContent"]
            assert aligned["changed"] is True, aligned
            after_align = ("# Tabled\n\n| Item | Qty | Qty 2 | Total |\n|---|:--:|--:|--:|\n"
                           "| Pump | 1 | 1 | 0 %% =B3*10 %% |\n"
                           "| Pump | 1 | 1 | 0 %% =B3*10 %% |\n"
                           "| Valve | 2 | 2 | 0 %% =B3*10 %% |\n")
            assert tabled.read_bytes() == after_align.encode(), tabled.read_bytes()
            # Out-of-range requests are refused by code, not by a crash.
            refused = (await client.tool("edit_table", {
                "path": tabled.name, "expected_revision": aligned["revision"], "table_index": 0,
                "op": "fill_down", "column": 0, "from_row": 2, "to_row": 1, "dry_run": True}))["structuredContent"]
            assert refused.get("error") == "out_of_range", refused
        finally:
            tabled.unlink()


async def transaction_smoke(command, root):
    """Two patches of the shared transaction fixture write the same bytes as desktop and web."""
    fixture = json.loads(TRANSACTION_FIXTURE.read_text(encoding="utf-8"))
    path = fixture["path"]
    note = root / path
    note.parent.mkdir(parents=True)
    original = fixture["source"].encode("utf-8")
    note.write_bytes(original)
    patches = [{"start_byte": patch["startByte"], "end_byte": patch["endByte"],
                "replacement": patch["replacement"]} for patch in fixture["patches"]]
    async with connect(command, root, writable=True) as client:
        read = (await client.tool("read_note", {"path": path}))["structuredContent"]
        revision = read["revision"]

        # Overlapping patches are refused as a whole; the note keeps its bytes.
        overlap = [patches[0], {"start_byte": patches[0]["end_byte"] - 1,
                                "end_byte": patches[1]["end_byte"], "replacement": "x"}]
        refused = await client.tool("edit_note", {
            "path": path, "expected_revision": revision, "patches": overlap})
        assert refused["isError"] is True, refused
        assert refused["structuredContent"]["error"] == "overlapping_patches", refused
        assert note.read_bytes() == original

        edited = await client.tool("edit_note", {
            "path": path, "expected_revision": revision, "patches": patches})
        assert "error" not in edited["structuredContent"], edited
        assert hashlib.sha256(note.read_bytes()).hexdigest() == fixture["expectedSha256"]
        assert note.read_bytes() == fixture["expected"].encode("utf-8")
        assert edited["structuredContent"]["source"] == fixture["expected"], edited

        # The same patches on the revision before the write are a conflict.
        stale = await client.tool("edit_note", {
            "path": path, "expected_revision": revision, "patches": patches})
        assert stale["isError"] is True, stale
        assert refusal(stale["structuredContent"]) == {
            "error": "conflict", "current_revision": edited["structuredContent"]["revision"]
        }, stale
        assert hashlib.sha256(note.read_bytes()).hexdigest() == fixture["expectedSha256"]


async def batch_smoke(command, root, *, recovery=False):
    daily = root / "Today.md"
    source = "\ufeff# Today\r\nOriginal résumé review of a résumé.\r\n"
    daily.write_bytes(source.encode())
    async with connect(command, root, writable=True) as client:
        before = (await client.tool("search", {"query": "resume review", "limit": 1}))["structuredContent"]
        citation = before["hits"][0]["citation"]
        assert citation["path"] == daily.name, before
        expected = citation["revision"]
        batch = {
            "batch_id": "synthetic-research",
            "items": [
                {"item_id": "source", "path": "Résumé Review.md", "operation": {
                    "kind": "create", "source": "Research résumé review.\nSource [[Today]].\n"
                }},
                {"item_id": "task", "path": daily.name, "operation": {
                    "kind": "append_task", "expected_revision": expected,
                    "line": "- [ ] Verify [[Résumé Review]] 📅 2026-12-06"
                }},
                {"item_id": "old", "path": daily.name, "operation": {
                    "kind": "edit", "expected_revision": expected,
                    "start_byte": 0, "end_byte": 0, "replacement": "Stale draft"
                }},
                {"item_id": "duplicate", "path": "résumé review.md", "operation": {
                    "kind": "create", "source": "Duplicate content"
                }},
                {"item_id": "candidate", "path": "Résumé Review.md", "operation": {
                    "kind": "create", "source": "The same name in the same folder"
                }},
            ],
        }
        async with connect(command, root, writable=True) as competing_client:
            first, second = await asyncio.gather(
                client.tool("apply_batch", batch), competing_client.tool("apply_batch", batch)
            )
        original = first["structuredContent"]
        assert original == second["structuredContent"], (first, second)
        assert [item["status"] for item in original["items"]] == [
            "applied", "applied", "rejected", "rejected", "rejected"
        ], original
        conflict, duplicate, candidate = original["items"][2:]
        assert conflict["reason"] == "conflict" and conflict["expected_revision"] == expected, conflict
        assert conflict["current_revision"] == original["items"][1]["revision"], conflict
        assert duplicate["reason"] == "case_collision", duplicate
        assert candidate["reason"] == "exists", candidate
        assert duplicate["related_path"] == candidate["related_path"] == batch["items"][0]["path"]
        assert (await client.tool("resolve_citation", citation))["structuredContent"]["status"] == "stale"
        task = batch["items"][1]
        duplicate_task = await client.tool("apply_batch", {
            "batch_id": "already-present",
            "items": [{**task, "operation": {
                **task["operation"], "expected_revision": original["items"][1]["revision"],
            }}],
        })
        assert duplicate_task["structuredContent"]["items"][0]["reason"] == "task_exists", duplicate_task

    # A new MCP process loads the same journal, even after an outside edit.
    after = source + "- [ ] Verify [[Résumé Review]] 📅 2026-12-06\r\n"
    assert daily.read_bytes() == after.encode()
    edited = after.replace("Original résumé", "Updated résumé")
    daily.write_bytes(edited.encode())
    async with connect(command, root, writable=True) as client:
        assert (await client.tool("apply_batch", batch))["structuredContent"] == original
        changed = {**batch, "items": batch["items"][:1]}
        reused = await client.tool("apply_batch", changed)
        assert refusal(reused["structuredContent"]) == {"error": "idempotency_key_reuse"}, reused
        page = (await client.tool("search", {"query": "UPDATED résumé review", "limit": 1}))["structuredContent"]
        hit = page["hits"][0]
        assert "Updated" in hit["excerpt"], page
        assert (await client.tool("resolve_citation", hit["citation"]))["structuredContent"] == {
            "status": "current", "excerpt": hit["excerpt"]
        }
        cursor = page["next_cursor"]
        second = (await client.tool("search", {"query": "UPDATED résumé review", "limit": 1, "cursor": cursor}))["structuredContent"]
        assert second["hits"][0]["citation"] != hit["citation"], second
        assert daily.read_bytes() == edited.encode()
        daily.write_bytes(edited.replace("Updated", "Another").encode())
        expired = await client.tool("search", {"query": "UPDATED résumé review", "limit": 1, "cursor": cursor})
        assert refusal(expired["structuredContent"]) == {"error": "cursor_expired"}, expired
        assert names_in(root) == ["Résumé Review.md", "Today.md"]
        body = daily.read_bytes()
        current = (await client.tool("read_note", {"path": daily.name}))["structuredContent"]
        meta = {"batch_id": "frontmatter", "items": [{"item_id": "tags", "path": daily.name, "operation": {
            "kind": "set_frontmatter", "expected_revision": current["revision"],
            "set": {"tags": ["daily", "review"], "reviewed": True}}}]}
        preview = (await client.tool("preview_batch", meta))["structuredContent"]
        assert preview["items"][0]["status"] == "would_apply", preview
        assert daily.read_bytes() == body, "preview wrote to the vault"
        tagged = (await client.tool("apply_batch", meta))["structuredContent"]
        assert tagged["items"][0]["revision"] == preview["items"][0]["planned_revision"], (preview, tagged)
        assert tagged["items"][0]["status"] == "applied", tagged
        header = "\ufeff---\r\nreviewed: true\r\ntags: [daily, review]\r\n---\r\n".encode()
        assert daily.read_bytes() == header + body[3:], daily.read_bytes()
        found = (await client.tool("search", {"query": "review", "tags": ["review"]}))["structuredContent"]
        assert {hit["citation"]["path"] for hit in found["hits"]} == {daily.name}, found
        # T4 criteria over MCP: type/property/date/mode restrict before ranking.
        prop_hit = (await client.tool("search", {"query": "review", "properties": [{"key": "reviewed", "value": "true"}]}))["structuredContent"]
        assert {hit["citation"]["path"] for hit in prop_hit["hits"]} == {daily.name}, prop_hit
        prop_miss = (await client.tool("search", {"query": "review", "properties": [{"key": "reviewed", "value": "false"}]}))["structuredContent"]
        assert prop_miss["hits"] == [], prop_miss
        type_miss = (await client.tool("search", {"query": "review", "note_type": "Project"}))["structuredContent"]
        assert type_miss["hits"] == [], type_miss
        bad_range = await client.tool("search", {"query": "review", "updated_from": "2026-02-01", "updated_to": "2026-01-01"})
        assert bad_range["isError"] is True and "invalid_search_criteria" in json.dumps(bad_range), bad_range
        bm25_only = (await client.tool("search", {"query": "review", "mode": "bm25"}))["structuredContent"]
        assert bm25_only["ranking"].startswith("bm25-"), bm25_only
        assert (await client.tool("apply_batch", meta))["structuredContent"] == tagged

    # Tag rename: the dry run lists three updates (frontmatter and two inline tags),
    # the write changes exactly those bytes, a resend changes nothing, and a plan
    # from before an outside edit is refused with tags_changed.
    work = root / "Work.md"
    work_source = ("﻿---\r\ntags: [project, area/home]\r\n---\r\n"
                   "# Work\r\n\r\nSee #project/alpha and #project today.\r\n")
    work_renamed = ("﻿---\r\ntags: [work, area/home]\r\n---\r\n"
                    "# Work\r\n\r\nSee #work/alpha and #work today.\r\n")
    work.write_bytes(work_source.encode())
    try:
        async with connect(command, root, writable=True) as client:
            dry = (await client.tool("rename_tag", {
                "from": "project", "to": "work", "dry_run": True}))["structuredContent"]
            if recovery:
                # Recovery test mode has no rename: even the dry run is refused.
                assert dry["status"] == "rejected" and dry["reason"] == "rename_tag_unavailable", dry
                return
            if recovery:
                # Recovery test mode has no delete either: the dry run is refused.
                delete_target = root / "Delete target.md"
                delete_target.write_text("# Delete target\n")
                try:
                    read = (await client.tool("read_note", {"path": delete_target.name}))["structuredContent"]
                    refused = (await client.tool("delete_note", {
                        "path": delete_target.name, "expected_revision": read["revision"],
                        "dry_run": True}))["structuredContent"]
                    assert refused["status"] == "rejected" and refused["reason"] == "delete_unavailable", refused
                finally:
                    delete_target.unlink(missing_ok=True)
            assert dry["status"] == "would_apply" and len(dry["tag_updates"]) == 3, dry
            assert work.read_bytes() == work_source.encode(), "rename dry run wrote the note"
            write = {"from": "project", "to": "work", "batch_id": "rename-work", "plan": dry["plan"]}
            applied = (await client.tool("rename_tag", write))["structuredContent"]
            assert applied["status"] == "applied" and applied["dry_run"] is False, applied
            assert work.read_bytes() == work_renamed.encode(), work.read_bytes()
            tree = (await client.tool("list_tags", {}))["structuredContent"]
            assert find_tag(tree["tags"], "project") is None, tree
            renamed = find_tag(tree["tags"], "work")
            assert renamed["direct_notes"] == 1 and find_tag(renamed["children"], "work/alpha"), tree
            resent = (await client.tool("rename_tag", write))["structuredContent"]
            assert resent == applied, (resent, applied)
            assert work.read_bytes() == work_renamed.encode(), "a resend wrote again"
            # delete_note through the same batch core: the dry run lists the
            # broken link, the write removes only at the expected revision,
            # and a resend reports the first outcome.
            delete_target = root / "Delete target.md"
            delete_linking = root / "Delete linking.md"
            delete_target.write_text("# Delete target\n")
            delete_linking.write_text("See [[Delete target]].\n")
            try:
                read = (await client.tool("read_note", {"path": delete_target.name}))["structuredContent"]
                dry = (await client.tool("delete_note", {
                    "path": delete_target.name, "expected_revision": read["revision"],
                    "dry_run": True}))["structuredContent"]
                assert dry["dry_run"] is True and dry["status"] == "would_apply", dry
                assert len(dry["broken_links"]) == 1 and dry["broken_links"][0]["path"] == delete_linking.name, dry
                assert dry["trash_path"] == f".trash/{delete_target.name}", dry
                assert delete_target.exists(), "delete dry run removed the note"
                # A stale revision refuses and removes nothing.
                stale = (await client.tool("delete_note", {
                    "path": delete_target.name,
                    "expected_revision": "0" * 64,
                    "batch_id": "delete-stale"}))["structuredContent"]
                assert stale["status"] == "rejected" and stale["reason"] == "conflict", stale
                assert delete_target.exists()
                write = {"path": delete_target.name, "expected_revision": read["revision"],
                         "batch_id": "delete-one"}
                applied = (await client.tool("delete_note", write))["structuredContent"]
                assert applied["status"] == "applied" and applied["dry_run"] is False, applied
                assert len(applied["broken_links"]) == 1, applied
                assert applied["trash_path"] == f".trash/{delete_target.name}", applied
                assert not delete_target.exists()
                trashed = root / ".trash" / delete_target.name
                assert trashed.read_text() == "# Delete target\n", "the delete moved the bytes to the trash"
                assert delete_linking.read_text() == "See [[Delete target]].\n", "the linking note is untouched"
                # list_trash names the entry; restore brings it back byte-identical.
                listed = (await client.tool("list_trash", {}))["structuredContent"]
                entries = [e for e in listed["entries"] if e["trash_path"] == f".trash/{delete_target.name}"]
                assert len(entries) == 1 and entries[0]["original_path"] == delete_target.name, listed
                restored = (await client.tool("restore_from_trash", {
                    "trash_path": f".trash/{delete_target.name}",
                    "expected_revision": entries[0]["revision"]}))["structuredContent"]
                assert restored["path"] == delete_target.name and restored["taken"] is False, restored
                assert delete_target.read_text() == "# Delete target\n", "restore is byte-identical"
                # A fresh delete, then delete_forever removes it for good.
                again = (await client.tool("delete_note", {
                    "path": delete_target.name, "expected_revision": read["revision"],
                    "batch_id": "delete-two"}))["structuredContent"]
                assert again["status"] == "applied", again
                forever_dry = (await client.tool("delete_forever", {
                    "trash_path": f".trash/{delete_target.name}", "dry_run": True}))["structuredContent"]
                assert forever_dry["dry_run"] is True, forever_dry
                assert trashed.exists()
                forever = (await client.tool("delete_forever", {
                    "trash_path": f".trash/{delete_target.name}",
                    "expected_revision": forever_dry["revision"]}))["structuredContent"]
                assert forever["deleted_forever"] is True, forever
                assert not trashed.exists(), "deleted forever removes the entry"
                resent = (await client.tool("delete_note", write))["structuredContent"]
                assert resent == applied, (resent, applied)
            finally:
                delete_target.unlink(missing_ok=True)
                delete_linking.unlink(missing_ok=True)
            stale_dry = (await client.tool("rename_tag", {
                "from": "work", "to": "reviewed", "dry_run": True}))["structuredContent"]
            edited = work_renamed + "Edited outside.\r\n"
            work.write_bytes(edited.encode())
            stale = (await client.tool("rename_tag", {
                "from": "work", "to": "reviewed", "batch_id": "rename-stale",
                "plan": stale_dry["plan"]}))["structuredContent"]
            assert stale["status"] == "rejected" and stale["reason"] == "tags_changed", stale
            assert work.read_bytes() == edited.encode(), "a stale plan wrote the note"
    finally:
        work.unlink()


async def folder_smoke(command, root):
    (root / "Old" / "Nested").mkdir(parents=True)
    (root / "Old" / "Nested" / "Child.md").write_bytes(b"# Child\r\n")
    (root / "Old" / "Nested" / "data.bin").write_bytes(b"\x00\xff")
    inbound = b"\xef\xbb\xbf[[Old/Nested/Child|label]]\r\n"
    (root / "Home.md").write_bytes(inbound)
    async with connect(command, root, writable=True) as client:
        for action in ({"kind": "move", "path": "Old", "new_path": "New"},
                       {"kind": "delete", "path": "Old"}):
            plan = (await client.tool("preview_folder", {"action": action}))["structuredContent"]
            assert len(plan["entries"]) == 4 and not plan["collisions"] and not plan["problems"], plan
            assert (root / "Home.md").read_bytes() == inbound
            receipt = (await client.tool("apply_folder", {
                "action": action, "expected_revision": plan["revision"]}))["structuredContent"]
            assert not (root / "Old").exists()
            assert (root / receipt["to"] / "Nested" / "data.bin").read_bytes() == b"\x00\xff"
            if action["kind"] == "move":
                assert (root / "Home.md").read_bytes() == inbound.replace(b"Old/", b"New/")
            undone = (await client.tool("undo_folder", {"id": receipt["id"]}))["structuredContent"]
            assert undone["to"] == "Old", undone
            assert (root / "Old" / "Nested" / "Child.md").read_bytes() == b"# Child\r\n"
            assert (root / "Home.md").read_bytes() == inbound


async def recovery_smoke(command, root):
    note = root / "Daily.md"
    note.write_text("# Daily\n")
    async with connect(command, root, writable=True) as client:
        base = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        batch = {"batch_id": "recovery-batch", "items": [{
            "item_id": "task", "path": note.name, "operation": {
                "kind": "append_task", "expected_revision": base["revision"],
                "line": "- [ ] Review the fixture",
            },
        }]}
        with note.open("r+") as writer:
            applied = (await client.tool("apply_batch", batch))["structuredContent"]
            result = applied["items"][0]
            assert result["status"] == "applied", result
            record_id = result["recovery_id"]
            review = (await client.tool("read_recovery", {"id": record_id}))["structuredContent"]
            assert review["displaced"]["source"] == "# Daily\n", review
            writer.seek(0)
            writer.write("An external edit from the previous inode\n")
            writer.truncate()
            writer.flush()
        args = {"id": record_id, "review_revision": review["review_revision"]}
        stale = await client.tool("acknowledge_recovery", args)
        assert refusal(stale["structuredContent"]) == {"error": "recovery_changed"}, stale

    async with connect(command, root, writable=True) as client:
        replay = (await client.tool("apply_batch", batch))["structuredContent"]
        assert replay == applied, replay
        detail = (await client.tool("read_recovery", {"id": record_id}))["structuredContent"]
        assert detail["status"] == "needs_review", detail
        assert detail["displaced"]["source"] == "An external edit from the previous inode\n"
        assert detail["live"]["source"] == "# Daily\n- [ ] Review the fixture\n"
        args = {"id": record_id, "review_revision": detail["review_revision"]}
        confirmed = (await client.tool("acknowledge_recovery", args))["structuredContent"]
        assert confirmed["acknowledged"] and confirmed["displaced"] == detail["displaced"]
        assert confirmed["status"] == "needs_review", confirmed
        live = confirmed["live"]
        assert note.read_text() == live["source"]

        end = len(live["source"].encode())
        follow_up = await client.tool("edit_note", {
            "path": note.name, "expected_revision": live["revision"],
            "start_byte": end, "end_byte": end, "replacement": "Reviewed versions.\n",
        })
        assert not follow_up.get("isError"), follow_up
        assert follow_up["structuredContent"]["recovery_id"] != record_id
        assert note.read_text() == live["source"] + "Reviewed versions.\n"
        retained = (await client.tool("read_recovery", {"id": record_id}))["structuredContent"]
        assert retained["displaced"] == detail["displaced"], retained
        # Later revision-checked edits keep the review valid.
        assert retained["acknowledged"], retained
        second = await client.tool("edit_note", {
            "path": note.name, "expected_revision": follow_up["structuredContent"]["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "> Checked.\n",
        })
        assert not second.get("isError") and "error" not in second["structuredContent"], second
        assert note.read_text() == "> Checked.\n" + live["source"] + "Reviewed versions.\n"

        # Pruning lists before it removes, keeps the newest record, and never
        # touches the note. Three records exist: the reviewed one and two
        # applied edits.
        kept_bytes = note.read_bytes()
        listed = (await client.tool("prune_recovery", {}))["structuredContent"]
        assert listed["dry_run"] and listed["candidates"] == [] and listed["pruned"] == [], listed
        everything = {"quiet_days": 0, "keep_per_path": 1}
        listed = (await client.tool("prune_recovery", everything))["structuredContent"]
        ids = {candidate["id"] for candidate in listed["candidates"]}
        daily = {c["id"] for c in listed["candidates"] if c["path"] == note.name}
        assert record_id in daily and len(daily) == 2 and listed["pruned"] == [], listed
        removed = (await client.tool("prune_recovery", {
            **everything, "dry_run": False, "ids": sorted(ids),
            "reason": "smoke cleanup"}))["structuredContent"]
        assert set(removed["pruned"]) == ids and removed["changed"] == [] and removed["held"] == [], removed
        remaining = [r for r in (await client.tool("list_recoveries", {}))["structuredContent"]["records"]
                     if r["path"] == note.name]
        assert [r["id"] for r in remaining] == [second["structuredContent"]["recovery_id"]], remaining
        gone = await client.tool("read_recovery", {"id": record_id})
        assert gone["structuredContent"]["error"] == "recovery_not_found", gone
        assert note.read_bytes() == kept_bytes


async def hybrid_smoke(command, root):
    notes = {
        "Field/Pump.md": "---\nupdated: 2026-11-20\n---\n# Basement pump\n\n## Maintenance\n"
                         "Ticket OPS-41 covers the rattling noise.\n",
        "Archive/Pump 2025.md": "---\nupdated: 2025-03-02\nstatus: archived\n---\n# Basement pump 2025\n\n"
                                "Ticket OPS-12 covered the rattling noise.\n",
        "Kitchen/Bread.md": "# Bread\n\nBake the loaf at 220 degrees for forty minutes.\n",
    }
    for path, text in notes.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_bytes(text.encode())
    before = {path: (root / path).read_bytes() for path in notes}
    query = "which work order is about the loud machine downstairs"
    async with connect(command, root, search="bm25") as client:
        lexical = (await client.tool("search", {"query": query}))["structuredContent"]
        assert lexical["ranking"].startswith("bm25-") and lexical["hits"] == [], lexical
    async with connect(command, root, search="hybrid") as client:
        page = (await client.tool("search", {"query": query, "limit": 3}))["structuredContent"]
        assert page["ranking"].startswith("hybrid-bekko-embedding-v1-a8m@c721113d59a1-z0.7-"), page
        top = {hit["citation"]["path"] for hit in page["hits"][:2]}
        assert top == {"Field/Pump.md", "Archive/Pump 2025.md"}, page
        current = next(hit for hit in page["hits"] if hit["citation"]["path"] == "Field/Pump.md")
        assert current["title"] == "Basement pump" and current["heading_path"] == ["Maintenance"], current
        assert current["note_updated"] == "2026-11-20" and current["note_archived"] is False, current
        archived = next(hit for hit in page["hits"] if hit["citation"]["path"] == "Archive/Pump 2025.md")
        assert archived["note_archived"] is True and archived["note_updated"] == "2025-03-02", archived
        for hit in page["hits"]:
            resolved = (await client.tool("resolve_citation", hit["citation"]))["structuredContent"]
            assert resolved == {"status": "current", "excerpt": hit["excerpt"]}, resolved
        scoped = (await client.tool("search", {"query": query, "folder": "Field"}))["structuredContent"]
        assert [hit["citation"]["path"] for hit in scoped["hits"]] == ["Field/Pump.md"], scoped
        (root / "Field/Pump.md").write_bytes(notes["Field/Pump.md"].replace("OPS-41", "OPS-77").encode())
        before["Field/Pump.md"] = (root / "Field/Pump.md").read_bytes()
        fresh = (await client.tool("search", {"query": query, "folder": "Field"}))["structuredContent"]
        assert "OPS-77" in fresh["hits"][0]["excerpt"], fresh
        stale = (await client.tool("resolve_citation", current["citation"]))["structuredContent"]
        assert stale["status"] == "stale", stale
        info = await client.result("tools/list", {})
        description = next(tool for tool in info["tools"] if tool["name"] == "search")["description"]
        assert "conflict" in description and "note_updated" in description, description
    async with connect(command, root, writable=True, search="hybrid") as client:
        read = (await client.tool("read_note", {"path": "Kitchen/Bread.md"}))["structuredContent"]
        old = "forty minutes".encode()
        start = read["source"].encode().index(old)
        edited = (await client.tool("edit_note", {
            "path": "Kitchen/Bread.md", "expected_revision": read["revision"],
            "start_byte": start, "end_byte": start + len(old), "replacement": "half an hour",
        }))["structuredContent"]
        status = edited["search_index"]
        assert status["ranking"].startswith("hybrid-") and status["dense"] == "pending", status
        assert status["pending_passages"] == 1, status
        before["Kitchen/Bread.md"] = (root / "Kitchen/Bread.md").read_bytes()
        found = (await client.tool("search", {"query": "how long does the bread bake"}))["structuredContent"]
        assert "half an hour" in found["hits"][0]["excerpt"], found
    async with connect(command, root, writable=True, search="bm25") as client:
        read = (await client.tool("read_note", {"path": "Kitchen/Bread.md"}))["structuredContent"]
        edited = (await client.tool("edit_note", {
            "path": "Kitchen/Bread.md", "expected_revision": read["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "",
        }))["structuredContent"]
        assert edited["search_index"]["dense"] == "unavailable", edited
    assert {path: (root / path).read_bytes() for path in notes} == before
    assert names_in(root) == sorted(
        ["Archive", "Field", "Kitchen", *notes]), list(root.rglob("*"))


PROFILE = {
    "preset": "kepano", "nesting": 0, "structure": 0,
    "custom_types": [{
        "name": "Meeting", "folder": "Meetings/{{year}}", "file_name": "{{date}} {{title}}",
        "metadata": [["date", "{{date}}"], ["attendees", []]], "required": ["attendees"],
        "template": "## Notes\n",
    }],
}


async def drawing_smoke(command, root):
    """create_drawing, read_drawing, and edit_drawing: a dry run, a create with a resend, a move
    that carries a bound arrow, and a stale revision."""
    path = "Excalidraw/Pump.excalidraw.md"
    elements = [
        {"id": "pump", "type": "rectangle", "x": 0, "y": 0, "width": 160, "height": 80, "text": "Pump"},
        {"id": "tank", "type": "ellipse", "x": 300, "y": 0, "width": 160, "height": 80},
        {"id": "flow", "type": "arrow", "start": "pump", "end": "tank"},
    ]
    create = {"path": path, "elements": elements, "batch_id": "drawing-create",
              "now": "2026-03-07T09:05:00Z"}
    async with connect(command, root, writable=True) as client:
        planned = (await client.tool("create_drawing", {**create, "batch_id": "drawing-plan",
                                                        "dry_run": True}))["structuredContent"]
        assert planned["status"] == "would_apply" and planned["element_count"] == 4, planned
        assert not (root / path).exists(), "a dry run writes nothing"
        created = (await client.tool("create_drawing", create))["structuredContent"]
        assert created["path"] == path and created["element_count"] == 4, created
        text = (root / path).read_text()
        assert text.startswith("---\n\nexcalidraw-plugin: parsed\n"), text
        assert "## Text Elements" in text and "```compressed-json" in text, text
        again = (await client.tool("create_drawing", create))["structuredContent"]
        assert again["revision"] == created["revision"] and (root / path).read_text() == text, again
        read = (await client.tool("read_drawing", {"path": path}))["structuredContent"]
        assert read["revision"] == created["revision"] and read["kind"] == "markdown", (read, created)
        arrow = next(element for element in read["elements"] if element["id"] == "flow")
        assert arrow["start"] == "pump" and arrow["end"] == "tank", arrow
        move = {"path": path, "expected_revision": read["revision"], "batch_id": "drawing-move",
                "now": "2026-03-07T09:06:00Z", "ops": [{"op": "update", "id": "pump", "x": 100}]}
        moved = (await client.tool("edit_drawing", move))["structuredContent"]
        assert moved["changed"] is True and moved["revision"] != read["revision"], moved
        stale = (await client.tool("edit_drawing", {**move, "batch_id": "drawing-stale"}))
        assert stale["isError"] is True and stale["structuredContent"]["error"] == "conflict", stale
        assert stale["structuredContent"]["current_revision"] == moved["revision"], stale
        after = (await client.tool("read_drawing", {"path": path}))["structuredContent"]
        followed = next(element for element in after["elements"] if element["id"] == "flow")
        assert followed["start"] == "pump" and followed["end"] == "tank", followed
        assert followed != arrow, "the bound arrow follows its moved shape"



async def mermaid_smoke(command, root):
    """read_mermaid/edit_mermaid on state and class diagrams: a typed read,
    one edit per kind changing only its fence, a stale revision refused."""
    source = ("# Doc\n\n```mermaid\nstateDiagram-v2\n    [*] --> Idle\n"
              "    Idle --> Running : start\n    Running --> [*]\n```\n\n"
              "```mermaid\nclassDiagram\n    class Animal {\n        +int age\n    }\n"
              "    Animal <|-- Duck\n```\n")
    note = root / "Diagram.md"
    note.write_text(source)
    async with connect(command, root, writable=True) as client:
        state = (await client.tool("read_mermaid", {"path": note.name, "index": 0}))["structuredContent"]
        assert state["kind"] == "state", state
        assert [s["id"] for s in state["model"]["states"]] == ["Idle", "Running"], state
        assert state["model"]["transitions"][1]["label"] == "start", state
        edited = (await client.tool("edit_mermaid", {
            "path": note.name, "expected_revision": state["revision"], "index": 0,
            "operations": [{"op": "relabel_state", "id": "Idle", "description": "Waiting"}]}))["structuredContent"]
        assert edited["changed"] is True, edited
        after = note.read_text()
        assert "Idle: Waiting" in after, after
        assert "classDiagram" in after and "+int age" in after, after

        klass = (await client.tool("read_mermaid", {"path": note.name, "index": 1}))["structuredContent"]
        assert klass["kind"] == "class", klass
        animal = next(c for c in klass["model"]["classes"] if c["name"] == "Animal")
        assert animal["members"][0]["name"] == "age", animal
        assert klass["model"]["relationships"][0]["arrow"] == "<|--", klass
        edited = (await client.tool("edit_mermaid", {
            "path": note.name, "expected_revision": klass["revision"], "index": 1,
            "operations": [{"op": "add_member", "class": "Animal", "member": "+String name"}]}))["structuredContent"]
        assert edited["changed"] is True, edited
        after = note.read_text()
        assert "+String name" in after, after
        assert "Idle: Waiting" in after, after
        stale = await client.tool("edit_mermaid", {
            "path": note.name, "expected_revision": klass["revision"], "index": 1,
            "operations": [{"op": "add_member", "class": "Animal", "member": "+bool wild"}]})
        assert stale["isError"] is True and stale["structuredContent"]["error"] == "conflict", stale


async def typed_smoke(command, root, state):
    """create_note and list_note_types with a profile file outside the vault."""
    kept = "\ufeff# Kept\r\n\r\nBytes stay.\r\n"
    (root / "Kept.md").write_bytes(kept.encode())
    profile = Path(state) / "profile.json"
    profile.write_text(json.dumps(PROFILE))
    now = "2026-03-07T09:05:00+01:00[Europe/Prague]"
    path = "Meetings/2026/2026-03-07 Standup.md"
    async with connect(command, root, writable=True, extra=["--profile", str(profile)]) as client:
        types = (await client.tool("list_note_types", {}))["structuredContent"]
        meeting = next(kind for kind in types["types"] if kind["name"] == "Meeting")
        assert meeting["available"] and meeting["required"] == ["attendees"], types
        assert len(types["profile_hash"]) == 64 and "year" in types["variables"], types
        request = {"note_type": "Meeting", "title": "Standup", "batch_id": "meet-1",
                   "now": now, "metadata": {"attendees": ["Ada", "Lin"]}}
        missing = (await client.tool("create_note", {**request, "metadata": {}, "dry_run": True}))
        missing = missing["structuredContent"]
        assert missing["status"] == "missing_required", missing
        assert missing["missing_required"] == ["attendees"] and missing["path"] == path, missing
        dry = (await client.tool("create_note", {**request, "dry_run": True}))["structuredContent"]
        assert dry["status"] == "would_apply" and dry["path"] == path, dry
        assert not (root / "Meetings").exists(), "a dry run writes nothing"
        created = (await client.tool("create_note", request))["structuredContent"]
        assert created["status"] == "applied" and created["path"] == path, created
        assert created["time_zone"] == "Europe/Prague" and created["now"] == now, created
        assert created["metadata_used"]["attendees"] == ["Ada", "Lin"], created
        text = (root / path).read_text()
        assert "date: 2026-03-07\n" in text and "## Notes\n" in text, text
        read = (await client.tool("read_note", {"path": path}))["structuredContent"]
        assert read["revision"] == created["revision"], (read, created)
        # A resend is idempotent; the same title again is never a second note.
        again = (await client.tool("create_note", request))["structuredContent"]
        assert again == created, (again, created)
        duplicate = (await client.tool("create_note", {**request, "batch_id": "meet-2"}))
        assert duplicate["isError"] is True, duplicate
        duplicate = duplicate["structuredContent"]
        assert duplicate["error"] == "exists", duplicate
        assert duplicate["related_path"] == path, duplicate
        refused = await client.tool("create_note", {**request, "batch_id": "meet-3",
                                                    "metadata": {"attendees": ["Ada"], "room": "4"}})
        assert refused["isError"] and refused["structuredContent"]["error"] == "invalid_metadata", refused
    async with connect(command, root, extra=["--profile", str(profile)]) as client:
        types = (await client.tool("list_note_types", {}))["structuredContent"]
        assert not any(kind["available"] for kind in types["types"]), types
        named_hash = types["profile_hash"]
    # Without --profile, the profile comes from app config, named by the vault ID.
    profiles = Path(state) / "profiles"
    profiles.mkdir()
    vault_id = hashlib.sha256(str(root.resolve()).encode()).hexdigest()[:16]
    (profiles / f"{vault_id}.json").write_text(json.dumps(PROFILE))
    async with connect(command, root, extra_env={"PKM_PROFILE_DIR": str(profiles)}) as client:
        types = (await client.tool("list_note_types", {}))["structuredContent"]
        assert types["profile_hash"] == named_hash, types
    async with connect(command, root, extra_env={"PKM_PROFILE_DIR": str(state)}) as client:
        types = (await client.tool("list_note_types", {}))["structuredContent"]
        assert [kind["name"] for kind in types["types"]] == ["Note"], types
    assert (root / "Kept.md").read_bytes() == kept.encode()
    assert names_in(root) == [
        "Kept.md", "Meetings", "Meetings/2026", path]


async def move_smoke(command, root):
    """A previewed move with link updates, a stale preview, moves of a sheet
    (with a link and a canvas card) and a base, and byte checks."""
    files = {
        "Research/Spills.md": "\ufeff# Spills\r\n\r\nSee [kit](../Procedures/Kit.md).\r\n",
        "Daily/Today.md": "- [ ] Read [[Spills#Steps|the steps]] and ![[Spills]]\n",
        "Procedures/Kit.md": "Use [spills](../Research/Spills.md) here.\n",
        "Research/Other.md": "# Other\n",
        "Data/Parts.csv": "\ufeffItem;Qty\r\nValve;2\r\n",
        "Data/Index.md": "[parts](Parts.csv) and [[Parts.csv]] but not `[[Parts.csv]]`\r\n",
        "Maps/Plant.canvas": '{"nodes":[{"id":"s","type":"file","file":"Data/Parts.csv",'
                             '"x":0,"y":0,"width":200,"height":80}],"edges":[]}',
        "Views/Parts.base": "views:\n  - type: table\n    name: Parts\n",
    }
    (root / "Archive").mkdir()
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_bytes(text.encode())
    async with connect(command, root, writable=True) as client:
        spills = (await client.tool("read_note", {"path": "Research/Spills.md"}))["structuredContent"]
        def move(batch_id, updates):
            return {"batch_id": batch_id, "items": [{"item_id": "move", "path": "Research/Spills.md",
                    "operation": {"kind": "move", "expected_revision": spills["revision"],
                                  "new_path": "Archive/Spill kit.md", "link_updates": updates}}]}
        preview = (await client.tool("preview_batch", move("move-1", [])))["structuredContent"]
        [item] = preview["items"]
        assert item["status"] == "would_apply" and item["new_path"] == "Archive/Spill kit.md", preview
        updates = item["link_updates"]
        assert [(u["path"], u["replacement"]) for u in updates] == [
            ("Daily/Today.md", "Spill kit"), ("Daily/Today.md", "Spill kit"),
            ("Procedures/Kit.md", "../Archive/Spill%20kit.md")], preview
        # An external edit after the preview makes the planned updates stale.
        files["Procedures/Kit.md"] += "Edited outside.\n"
        (root / "Procedures/Kit.md").write_bytes(files["Procedures/Kit.md"].encode())
        stale = (await client.tool("apply_batch", move("move-2", updates)))["structuredContent"]
        assert stale["items"][0]["reason"] == "links_changed", stale
        assert {p: (root / p).read_bytes() for p in files} == {p: t.encode() for p, t in files.items()}
        updates = (await client.tool("preview_batch", move("move-3", [])))["structuredContent"]["items"][0]["link_updates"]
        applied = (await client.tool("apply_batch", move("move-3", updates)))["structuredContent"]
        assert applied["items"][0]["status"] == "applied", applied

        # A sheet moves with the link and the canvas card that point at it;
        # a base moves at the revision read_note gives for it.
        def move_file(batch_id, path, revision, new_path, updates):
            return {"batch_id": batch_id, "items": [{"item_id": "move", "path": path,
                    "operation": {"kind": "move", "expected_revision": revision,
                                  "new_path": new_path, "link_updates": updates}}]}
        for path, new_path, expected in [
            ("Data/Parts.csv", "Archive/Spare parts.csv", [
                ("Data/Index.md", "../Archive/Spare%20parts.csv"),
                ("Data/Index.md", "Spare parts.csv"),
                ("Maps/Plant.canvas", '"Archive/Spare parts.csv"')]),
            ("Views/Parts.base", "Archive/Parts.base", []),
        ]:
            revision = (await client.tool("read_note", {"path": path}))["structuredContent"]["revision"]
            preview = (await client.tool(
                "preview_batch", move_file(f"preview {path}", path, revision, new_path, [])))["structuredContent"]
            [item] = preview["items"]
            assert item["status"] == "would_apply" and item["new_path"] == new_path, preview
            updates = item.get("link_updates", [])
            assert [(u["path"], u["replacement"]) for u in updates] == expected, preview
            applied = (await client.tool(
                "apply_batch", move_file(f"apply {path}", path, revision, new_path, updates)))["structuredContent"]
            assert applied["items"][0]["status"] == "applied", applied
    files["Archive/Spare parts.csv"] = files.pop("Data/Parts.csv")
    files["Archive/Parts.base"] = files.pop("Views/Parts.base")
    files["Data/Index.md"] = ("[parts](../Archive/Spare%20parts.csv) and [[Spare parts.csv]] "
                              "but not `[[Parts.csv]]`\r\n")
    files["Maps/Plant.canvas"] = files["Maps/Plant.canvas"].replace("Data/Parts.csv", "Archive/Spare parts.csv")
    moved = files.pop("Research/Spills.md")
    files["Archive/Spill kit.md"] = moved
    files["Daily/Today.md"] = files["Daily/Today.md"].replace("Spills", "Spill kit")
    files["Procedures/Kit.md"] = files["Procedures/Kit.md"].replace(
        "../Research/Spills.md", "../Archive/Spill%20kit.md")
    actual = {name: (root / name).read_bytes() for name in names_in(root) if (root / name).is_file()}
    assert actual == {p: t.encode() for p, t in files.items()}, actual


async def digest_smoke(command, root):
    """changes_since, suggest_links, explain/undo, extract, tasks: one flow."""
    pump = root / "Pump.md"
    pump.write_bytes("# Pump\n\nThe pump guide and the valve guide.\n".encode())
    home = root / "Home.md"
    home.write_bytes("# Home\n\nCheck the Pump handle.\n- [ ] Fix pump [due:: 2026-12-01] #task\n".encode())
    main = root / "Main.md"
    main_source = "# Main\r\n\r\nIntro.\r\n\r\n## Details\r\n\r\nBody.\r\n\r\n## After\r\n\r\nTail.\r\n"
    main.write_bytes(main_source.encode())
    ref = root / "Ref.md"
    ref.write_bytes("# Ref\n\nSee [[Main#Details|details]].\n".encode())
    async with connect(command, root, writable=True) as client:
        # suggest_links: Home mentions Pump without linking it.
        suggestions = (await client.tool("suggest_links", {"path": "Home.md"}))["structuredContent"]["suggestions"]
        assert any(s["candidate"] == "Pump.md" and s["path"] == "Home.md" for s in suggestions), suggestions
        # changes_since by date: everything here is fresh, all created.
        digest = (await client.tool("changes_since", {"since_date": "2020-01-01"}))["structuredContent"]
        kinds = {entry["path"]: entry["kind"] for entry in digest["changes"]}
        assert kinds.get("Pump.md") == "created", digest
        assert kinds.get("Home.md") == "created", digest
        # apply a batch, explain it, undo it byte-exactly.
        home_read = (await client.tool("read_note", {"path": "Home.md"}))["structuredContent"]
        applied = (await client.tool("apply_batch", {
            "batch_id": "digest-undo", "reason": "digest smoke",
            "items": [{"item_id": "e1", "path": "Home.md", "operation": {
                "kind": "edit", "expected_revision": home_read["revision"],
                "start_byte": 0, "end_byte": 0, "replacement": "Edited. "}}]}))["structuredContent"]
        assert applied["items"][0]["status"] == "applied", applied
        explained = (await client.tool("explain_change", {"batch_id": "digest-undo"}))["structuredContent"]
        assert explained["items"][0]["kind"] == "edit" and explained["items"][0]["status"] == "applied", explained
        plan = (await client.tool("undo_batch", {"batch_id": "digest-undo", "dry_run": True}))["structuredContent"]
        assert plan["dry_run"] is True and len(plan["items"]) == 1, plan
        undone = (await client.tool("undo_batch", {"batch_id": "digest-undo", "dry_run": False, "reason": "undo smoke"}))["structuredContent"]
        assert undone["dry_run"] is False, undone
        assert home.read_bytes() == home_read["source"].encode(), home.read_bytes()
        # extract_section: dry run writes nothing, apply moves the section.
        plan2 = (await client.tool("extract_section", {
            "path": "Main.md", "heading": "Details", "new_path": "Details.md", "dry_run": True}))["structuredContent"]
        assert plan2["dry_run"] is True and "[[Details]]" in plan2["source_after"], plan2
        assert main.read_bytes() == main_source.encode()
        extracted = (await client.tool("extract_section", {
            "path": "Main.md", "heading": "Details", "new_path": "Details.md",
            "batch_id": "digest-extract", "reason": "extract smoke"}))["structuredContent"]
        assert extracted["dry_run"] is False, extracted
        assert "[[Details]]" in main.read_text(), main.read_text()
        assert "Body." in (root / "Details.md").read_text()
        assert "[[Details#Details|details]]" in ref.read_text(), ref.read_text()
        # complete_task: dry run, then write; the other line untouched.
        # Take the line from list_tasks so the fixture cannot drift out of
        # sync with the note (line 3 is prose, the checkbox is line 4).
        listed = (await client.tool("list_tasks", {}))["structuredContent"]["tasks"]
        pump_line = next(t["line"] for t in listed if "Fix pump" in t["text"])
        assert pump_line == 4, listed
        home_read2 = (await client.tool("read_note", {"path": "Home.md"}))["structuredContent"]
        dry = (await client.tool("complete_task", {
            "path": "Home.md", "line": pump_line, "action": "done", "dry_run": True}))["structuredContent"]
        assert dry["dry_run"] is True and "[x]" in dry["replacement"], dry
        done = (await client.tool("complete_task", {
            "path": "Home.md", "line": pump_line, "action": "done", "reason": "smoke done"}))["structuredContent"]
        assert done["status"] == "done", done
        assert "- [x] Fix pump" in home.read_text(), home.read_text()
        # weekly_review: the completed task is now in `done` by its recorded
        # completion date (which takes precedence over the older due date),
        # and no open task is overdue. Derive the week from the real
        # completion field so the fixture works on any run date.
        completion = re.search(r"\[completion:: (\d{4}-\d{2}-\d{2})\]", home.read_text())
        assert completion, home.read_text()
        day = date.fromisoformat(completion.group(1))
        review = (await client.tool("weekly_review", {
            "range_start": (day - timedelta(days=6)).isoformat(),
            "range_end": day.isoformat(), "today": day.isoformat()}))["structuredContent"]
        assert review["overdue"] == [], review
        assert any(t["path"] == "Home.md" for t in review["done"]), review


async def scope_smoke(command, root, state):
    """Folder scopes and the audit log, with byte checks on every file."""
    files = {
        "Projects/Alpha/Plan.md": "\ufeff# Plan\r\n\r\nShip the valve review.\r\n",
        "Projects/Beta/Beta.md": "# Beta\n\nBeta valve notes. #project/beta\n",
        "Private/Salary.md": "# Salary\n\nConfidential valve budget [[Plan]] #project/budget.\n- [ ] Private task\n",
    }
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_bytes(text.encode())
    audit = Path(state) / "audit.jsonl"
    scoped = {"extra": ["--read-scope", "Projects", "--write-scope", "Projects/Alpha"],
              "extra_env": {"PKM_AUDIT_LOG": str(audit), "PKM_CLIENT_ID": "smoke-agent"}}
    async with connect(command, root, writable=True, **scoped) as client:
        access = (await client.tool("vault_access", {}))["structuredContent"]
        at_rest = access.pop("at_rest")
        assert at_rest["state"] in {"encrypted", "not_encrypted", "unknown"}, at_rest
        assert at_rest["method"] and at_rest["reason"], at_rest
        assert access == {"read_scope": ["Projects"], "write_scope": ["Projects/Alpha"],
                          "can_write": True, "can_batch": True, "audited": True}, access
        for path in ["Private/Salary.md", "Private/Missing.md"]:
            denied = await client.tool("read_note", {"path": path})
            assert denied["isError"] and denied["structuredContent"]["error"] == "out_of_scope", denied
        listing = (await client.tool("list_notes", {}))["structuredContent"]
        assert [entry["path"] for entry in listing["entries"]] == ["Projects"], listing
        found = (await client.tool("search", {"query": "valve budget"}))["structuredContent"]
        assert found["hits"] and all(hit["citation"]["path"].startswith("Projects/") for hit in found["hits"]), found
        tasks = (await client.tool("list_tasks", {}))["structuredContent"]
        assert tasks["tasks"] == [], tasks
        # Tags in unreadable notes are neither counted nor named; a readable note outside
        # the write scope is listed as skipped by a rename and left alone.
        tree = (await client.tool("list_tags", {}))["structuredContent"]
        assert tree["tagged_notes"] == 1 and find_tag(tree["tags"], "project")["total_notes"] == 1, tree
        assert find_tag(tree["tags"], "project/budget") is None, tree
        dry = (await client.tool("rename_tag", {
            "from": "project", "to": "work", "dry_run": True}))["structuredContent"]
        assert "tag_updates" not in dry, dry
        assert [(skip["path"], skip["reason"]) for skip in dry["skipped_notes"]] == [
            ("Projects/Beta/Beta.md", "out_of_write_scope")], dry
        assert "Private" not in json.dumps(dry), dry
        beta = (await client.tool("read_note", {"path": "Projects/Beta/Beta.md"}))["structuredContent"]
        refused = await client.tool("edit_note", {
            "path": "Projects/Beta/Beta.md", "expected_revision": beta["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "x"})
        assert refused["structuredContent"]["error"] == "out_of_scope", refused
        assert all(json.loads(line)["kind"] == "ai_file" for line in audit.read_text().splitlines()) \
            if audit.exists() else True
        plan = (await client.tool("read_note", {"path": "Projects/Alpha/Plan.md"}))["structuredContent"]
        start = files["Projects/Alpha/Plan.md"].encode().index(b"Ship")
        edited = (await client.tool("edit_note", {
            "path": "Projects/Alpha/Plan.md", "expected_revision": plan["revision"],
            "start_byte": start, "end_byte": start + 4, "replacement": "Finish",
            "reason": "weekly review"}))["structuredContent"]
        files["Projects/Alpha/Plan.md"] = files["Projects/Alpha/Plan.md"].replace("Ship", "Finish")
        result = (await client.tool("apply_batch", {
            "batch_id": "scoped", "reason": "follow-up",
            "items": [
                {"item_id": "beta", "path": "Projects/Beta/Beta.md", "operation": {
                    "kind": "append_task", "expected_revision": beta["revision"], "line": "- [ ] Nope"}},
                {"item_id": "task", "path": "Projects/Alpha/Plan.md", "operation": {
                    "kind": "append_task", "expected_revision": edited["revision"],
                    "line": "- [ ] Book the test"}},
            ]}))["structuredContent"]
        assert [item.get("reason", item["status"]) for item in result["items"]] == [
            "out_of_scope", "applied"], result
        files["Projects/Alpha/Plan.md"] += "- [ ] Book the test\r\n"
        # An external save makes the next edit stale; nothing is recorded for it.
        files["Projects/Alpha/Plan.md"] += "Edited outside.\r\n"
        (root / "Projects/Alpha/Plan.md").write_bytes(files["Projects/Alpha/Plan.md"].encode())
        stale = await client.tool("edit_note", {
            "path": "Projects/Alpha/Plan.md", "expected_revision": edited["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "x"})
        assert stale["structuredContent"]["error"] == "conflict", stale
    assert {path: (root / path).read_bytes() for path in files} == {
        path: text.encode() for path, text in files.items()}
    records = [json.loads(line) for line in audit.read_text().splitlines()]
    # A client that may write puts its card on the list of agents, on record too.
    cards = [r for r in records if r["kind"] == "ai_file"]
    assert cards and all(r["path"].startswith(".frostflake/agents/") for r in cards), cards
    records = [r for r in records if r["kind"] != "ai_file"]
    assert [(r["phase"], r["kind"], r.get("outcome")) for r in records] == [
        ("intent", "edit", None), ("result", "edit", "applied"),
        ("intent", "append_task", None), ("result", "append_task", "applied")], records
    assert {r["client"] for r in records} == {"smoke-agent"}, records
    assert records[1]["reason"] == "weekly review" and records[3]["reason"] == "follow-up", records
    assert records[3]["batch_id"] == "scoped" and records[3]["item_id"] == "task", records
    for text in ["Finish", "Book the test", "valve"]:
        assert text not in audit.read_text(), text
    assert audit.stat().st_mode & 0o777 == 0o600, oct(audit.stat().st_mode)


if __name__ == "__main__":
    command = sys.argv[1:]
    if command[:1] == ["--hybrid"]:
        command = command[1:]
        with TemporaryDirectory(prefix="pkm-mcp-hybrid-") as directory:
            asyncio.run(hybrid_smoke(command, Path(directory)))
        print("MCP hybrid smoke passed: paraphrase beyond BM25, metadata, folder scope, re-index after edit, citations, write index status")
        raise SystemExit(0)
    if not any("{vault}" in argument for argument in command):
        raise SystemExit(__doc__)
    batches = any("{state}" in argument for argument in command)
    recovery = any(argument.startswith("PKM_TEST_RECOVERY_STATE=") for argument in command)
    with TemporaryDirectory(prefix="pkm-mcp-state-") as state:
        command = [argument.replace("{state}", state) for argument in command]
        with TemporaryDirectory(prefix="pkm-mcp-") as directory:
            asyncio.run(smoke(command, Path(directory), batches=batches, recovery=recovery))
        with TemporaryDirectory(prefix="pkm-mcp-transaction-") as directory:
            asyncio.run(transaction_smoke(command, Path(directory)))
        asyncio.run(import_smoke(command))
        print("MCP transaction smoke passed: fixture patches as one write, overlap and stale revision refused")
        if batches:
            with TemporaryDirectory(prefix="pkm-mcp-batch-") as directory:
                asyncio.run(batch_smoke(command, Path(directory), recovery=recovery))
            print("MCP batch smoke passed: partial outcomes, restart and replay, deduplication, cursor and citations"
                  + (", refused tag rename" if recovery else ", tag rename with resend and stale plan"))
            with TemporaryDirectory(prefix="pkm-mcp-drawing-") as directory:
                asyncio.run(drawing_smoke(command, Path(directory)))
            print("MCP drawing smoke passed: dry run, create and resend, read back, bound arrow after a move, stale revision refused")
            with TemporaryDirectory(prefix="pkm-mcp-mermaid-") as directory:
                asyncio.run(mermaid_smoke(command, Path(directory)))
            print("MCP mermaid smoke passed: state and class read/edit, one fence at a time, stale revision refused")
            if not recovery:
                with TemporaryDirectory(prefix="pkm-mcp-folder-") as directory:
                    asyncio.run(folder_smoke(command, Path(directory)))
                print("MCP folder smoke passed: preview, move, Trash, exact bytes and Undo")
                with TemporaryDirectory(prefix="pkm-mcp-move-") as directory:
                    asyncio.run(move_smoke(command, Path(directory)))
                print("MCP move smoke passed: preview, link updates, stale preview refused, sheet with link and canvas card, base, bytes")
                with TemporaryDirectory(prefix="pkm-mcp-digest-") as directory:
                    asyncio.run(digest_smoke(command, Path(directory)))
                print("MCP digest smoke passed: changes_since, suggest_links, explain and undo, extract_section, complete_task, weekly_review")
                with TemporaryDirectory(prefix="pkm-mcp-scope-") as directory:
                    asyncio.run(scope_smoke(command, Path(directory), state))
                print("MCP scope smoke passed: read and write scopes, hidden notes, tag tree and rename scope, audit records, external edit")
                with TemporaryDirectory(prefix="pkm-mcp-typed-") as directory:
                    asyncio.run(typed_smoke(command, Path(directory), state))
                print("MCP typed note smoke passed: note types, dry run, dated folder, idempotent resend, duplicate name, undeclared property")
        if recovery:
            with TemporaryDirectory(prefix="pkm-mcp-recovery-") as directory:
                asyncio.run(recovery_smoke(command, Path(directory)))
            print("MCP recovery smoke passed: receipts, restart, late write, acknowledgment across edits, pruning")
    print("MCP smoke test passed: read-only, save, read-back, external edit conflict")
