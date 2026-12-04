#!/usr/bin/env python3
"""Exercise shared search and batches through the local MCP executable."""

import asyncio
import sys
import unicodedata
from pathlib import Path
from tempfile import TemporaryDirectory

from smoke_mcp import connect


async def call(client, name, arguments):
    result = await client.tool(name, arguments)
    assert not result.get("isError"), result
    return result["structuredContent"]


async def smoke(binary, fixture):
    root, state = fixture / "vault", fixture / "state"
    root.mkdir()
    state.mkdir()
    archive, hidden = root / "Archive", root / ".obsidian"
    archive.mkdir()
    hidden.mkdir()
    (hidden / "Supplement.md").write_text("pagination café")
    for number in range(25):
        (archive / f"{number:02}.md").write_text(f"pagination café {number}")
    source = "Quick brown fox 🦊 source from measurements."
    note_path = root / "Sources.md"
    note_path.write_bytes(source.encode())
    daily = root / "Today.md"
    original = "\ufeff# Today\r\n\r\nOriginal [[link]].\r\n".encode()
    daily.write_bytes(original)

    plain = [binary, "{vault}"]
    writable = [*plain, "--batch-state", str(state)]
    before = {path: path.read_bytes() for path in root.rglob("*.md")}
    async with connect(plain, root) as client:
        page = await call(client, "search", {"query": "PAGINATION CAFÉ", "limit": 10})
        second = await call(client, "search", {"query": "pagination café", "cursor": page["next_cursor"]})
        third = await call(client, "search", {"query": "pagination café", "cursor": second["next_cursor"]})
        pages = [page, second, third]
        assert [len(result["hits"]) for result in pages] == [10, 10, 5]
        assert third["next_cursor"] is None
        assert [hit["path"] for result in pages for hit in result["hits"]] == [
            f"Archive/{number:02}.md" for number in range(25)
        ]
        scoped = await call(client, "search", {"query": "source", "folder": "Archive"})
        assert scoped["hits"] == []
        found = await call(client, "search", {"query": "🦊 SOURCE"})
        citation = found["hits"][0]["citation"]
        assert await call(client, "resolve_citation", citation) == {"status": "valid", "quote": source}
    assert {path: path.read_bytes() for path in root.rglob("*.md")} == before
    assert not list(state.iterdir())

    async with connect(writable, root, writable=True) as client:
        daily_snapshot = await call(client, "read_note", {"path": daily.name})
        note = {"item_id": "research", "op": "create", "path": "Café Résumé.md",
                "source": "# Evidence\n\n[[Sources]]", "citations": [citation]}
        edit = {"item_id": "daily", "op": "edit", "path": daily.name,
                "expected_revision": daily_snapshot["revision"],
                "start_byte": len(original), "end_byte": len(original),
                "replacement": "- [ ] Verify [[Café Résumé]] 📅 2026-12-05\r\n"}
        invalid = {"batch_id": "invalid", "items": [note, note]}
        error = await client.tool("apply_batch", invalid)
        assert error["structuredContent"] == {"error": "invalid_batch"}, error
        assert not (root / note["path"]).exists()
        batch = {"batch_id": "research-one", "items": [note, edit, {**edit, "item_id": "stale"}]}
        result = await call(client, "apply_batch", batch)
        assert result["status"] == "partial", result
        assert [item["status"] for item in result["items"]] == ["applied", "applied", "rejected"]
        assert result["items"][2]["reason"] == "conflict"
        assert result["items"][2]["current_revision"] == result["items"][1]["revision"]
        assert daily.read_bytes() == original + edit["replacement"].encode()

    async with connect(writable, root, writable=True) as client:
        assert await call(client, "apply_batch", batch) == result
        assert daily.read_bytes() == original + edit["replacement"].encode()
        found = await call(client, "search", {"query": "EVIDENCE"})
        assert found["hits"][0]["citation"]["revision"] == result["items"][0]["revision"]
        alternative = unicodedata.normalize("NFD", "café   résumé.MD")
        duplicate = await call(client, "apply_batch", {"batch_id": "duplicate", "items": [
            {**note, "path": alternative}
        ]})
        item = duplicate["items"][0]
        assert item["reason"] == "equivalent_exists" and item["existing_path"] == note["path"]
        assert not (root / alternative).exists()

        note_path.write_bytes("Measurement provided a fresh source. 🐈".encode())
        invalidated = await call(client, "resolve_citation", citation)
        assert invalidated["status"] == "stale"
        new = await call(client, "search", {"query": "fresh source"})
        resolved = await call(client, "resolve_citation", new["hits"][0]["citation"])
        assert "fresh source" in resolved["quote"]
        assert await call(client, "apply_batch", batch) == result
        before_repair = daily.read_bytes()
        repair = {**edit, "item_id": "stale", "expected_revision": result["items"][1]["revision"],
                  "start_byte": len(before_repair), "end_byte": len(before_repair),
                  "replacement": "Repaired item.\r\n"}
        repaired = await call(client, "apply_batch", {"batch_id": "repair", "items": [repair]})
        assert repaired["status"] == "completed"
        assert daily.read_bytes() == before_repair + repair["replacement"].encode()
        (archive / "26.md").write_text("more pagination café")
        expired = await client.tool("search", {"query": "pagination café", "cursor": page["next_cursor"]})
        assert expired["structuredContent"] == {"error": "cursor_expired"}

    async with connect(writable, root, writable=True) as left, connect(writable, root, writable=True) as right:
        def make_batch(path):
            return {"batch_id": path, "items": [
                {"item_id": "concurrent", "path": path, "op": "create", "source": "Created concurrently."}
            ]}
        results = await asyncio.gather(
            call(left, "apply_batch", make_batch("Concurrent.md")),
            call(right, "apply_batch", make_batch("concurrent.MD")),
        )
        assert sorted(value["items"][0]["status"] for value in results) == ["applied", "skipped"]


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(f"Usage: {sys.argv[0]} PKM_MCP_BINARY")
    with TemporaryDirectory(prefix="pkm-workflow-") as directory:
        asyncio.run(smoke(sys.argv[1], Path(directory)))
    print("MCP workflow passed: fresh search, citations, pagination, replay, and concurrent equivalents")
