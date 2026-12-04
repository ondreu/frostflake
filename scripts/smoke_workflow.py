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
    archive, hidden = root / "Archiv", root / ".obsidian"
    archive.mkdir()
    hidden.mkdir()
    (hidden / "Doplňek.md").write_text("stránkování")
    for number in range(25):
        (archive / f"{number:02}.md").write_text(f"stránkování {number}")
    source = "Žluťoučký 🦊 podklad z měření."
    note_path = root / "Podklady.md"
    note_path.write_bytes(source.encode())
    daily = root / "Dnes.md"
    original = "\ufeff# Dnes\r\n\r\nPůvodní [[odkaz]].\r\n".encode()
    daily.write_bytes(original)

    plain = [binary, "{vault}"]
    writable = [*plain, "--batch-state", str(state)]
    before = {path: path.read_bytes() for path in root.rglob("*.md")}
    async with connect(plain, root) as client:
        page = await call(client, "search", {"query": "STRÁNKOVÁNÍ", "limit": 10})
        second = await call(client, "search", {"query": "stránkování", "cursor": page["next_cursor"]})
        third = await call(client, "search", {"query": "stránkování", "cursor": second["next_cursor"]})
        pages = [page, second, third]
        assert [len(result["hits"]) for result in pages] == [10, 10, 5]
        assert third["next_cursor"] is None
        assert [hit["path"] for result in pages for hit in result["hits"]] == [
            f"Archiv/{number:02}.md" for number in range(25)
        ]
        scoped = await call(client, "search", {"query": "podklad", "folder": "Archiv"})
        assert scoped["hits"] == []
        found = await call(client, "search", {"query": "🦊 PODKLAD"})
        citation = found["hits"][0]["citation"]
        assert await call(client, "resolve_citation", citation) == {"status": "valid", "quote": source}
    assert {path: path.read_bytes() for path in root.rglob("*.md")} == before
    assert not list(state.iterdir())

    async with connect(writable, root, writable=True) as client:
        daily_snapshot = await call(client, "read_note", {"path": daily.name})
        note = {"item_id": "research", "op": "create", "path": "Výzkum Řešení.md",
                "source": "# Důkaz\n\n[[Podklady]]", "citations": [citation]}
        edit = {"item_id": "daily", "op": "edit", "path": daily.name,
                "expected_revision": daily_snapshot["revision"],
                "start_byte": len(original), "end_byte": len(original),
                "replacement": "- [ ] Ověřit [[Výzkum Řešení]] 📅 2026-12-05\r\n"}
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
        found = await call(client, "search", {"query": "DŮKAZ"})
        assert found["hits"][0]["citation"]["revision"] == result["items"][0]["revision"]
        alternative = unicodedata.normalize("NFD", "výzkum   řešení.MD")
        duplicate = await call(client, "apply_batch", {"batch_id": "duplicate", "items": [
            {**note, "path": alternative}
        ]})
        item = duplicate["items"][0]
        assert item["reason"] == "equivalent_exists" and item["existing_path"] == note["path"]
        assert not (root / alternative).exists()

        note_path.write_bytes("Měření poskytlo čerstvý podklad. 🐈".encode())
        invalidated = await call(client, "resolve_citation", citation)
        assert invalidated["status"] == "stale"
        new = await call(client, "search", {"query": "čerstvý podklad"})
        resolved = await call(client, "resolve_citation", new["hits"][0]["citation"])
        assert "čerstvý podklad" in resolved["quote"]
        assert await call(client, "apply_batch", batch) == result
        before_repair = daily.read_bytes()
        repair = {**edit, "item_id": "stale", "expected_revision": result["items"][1]["revision"],
                  "start_byte": len(before_repair), "end_byte": len(before_repair),
                  "replacement": "Opravená položka.\r\n"}
        repaired = await call(client, "apply_batch", {"batch_id": "repair", "items": [repair]})
        assert repaired["status"] == "completed"
        assert daily.read_bytes() == before_repair + repair["replacement"].encode()
        (archive / "26.md").write_text("další stránkování")
        expired = await client.tool("search", {"query": "stránkování", "cursor": page["next_cursor"]})
        assert expired["structuredContent"] == {"error": "cursor_expired"}

    async with connect(writable, root, writable=True) as left, connect(writable, root, writable=True) as right:
        def make_batch(path):
            return {"batch_id": path, "items": [
                {"item_id": "concurrent", "path": path, "op": "create", "source": "Založeno souběžně."}
            ]}
        results = await asyncio.gather(
            call(left, "apply_batch", make_batch("Souběh.md")),
            call(right, "apply_batch", make_batch("souběh.MD")),
        )
        assert sorted(value["items"][0]["status"] for value in results) == ["applied", "skipped"]


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(f"Usage: {sys.argv[0]} PKM_MCP_BINARY")
    with TemporaryDirectory(prefix="pkm-workflow-") as directory:
        asyncio.run(smoke(sys.argv[1], Path(directory)))
    print("MCP workflow passed: fresh search, citations, pagination, replay, and concurrent equivalents")
