#!/usr/bin/env python3
"""Exercise the MCP subprocess against a synthetic, temporary Markdown vault.

Example: python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'
For Docker, pass docker run with a bind mount using {vault} as its source.
"""

import asyncio
import json
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory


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


@asynccontextmanager
async def connect(command, root, *, writable=False, batch_state=None):
    args = [argument.replace("{vault}", str(root)) for argument in command]
    if writable:
        args.append("--allow-write")
    if batch_state is not None:
        args.extend(["--batch-state", str(batch_state)])
    process = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE
    )
    try:
        client = Client(process)
        initialized = await client.result("initialize", {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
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


async def smoke(command, root):
    note = root / "Dnes.md"
    source = "\ufeff# Dnes\r\n\r\nPůvodní text.\r\n- [ ] [[Výzkum]] [x-import:: zachovat]\r\n"
    note.write_bytes(source.encode())
    async with connect(command, root) as client:
        tools = (await client.result("tools/list", {}))["tools"]
        assert {tool["name"] for tool in tools} == {"read_note", "search", "resolve_citation"}, tools
        assert all(tool["annotations"]["readOnlyHint"] for tool in tools)
        read = await client.tool("read_note", {"path": note.name})
        assert read["structuredContent"]["source"] == source, read
        denied = await client.call("tools/call", {"name": "edit_note", "arguments": {
            "path": note.name, "expected_revision": read["structuredContent"]["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "Blocked.",
        }})
        assert "error" in denied or denied["result"]["isError"] is True, denied
    assert note.read_bytes() == source.encode()

    async with connect(command, root, writable=True) as client:
        tools = (await client.result("tools/list", {}))["tools"]
        assert {tool["name"] for tool in tools} == {"read_note", "edit_note", "search", "resolve_citation"}, tools
        original = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        old_text = "Původní text"
        start = source.encode().index(old_text.encode())
        patch = {
            "path": note.name,
            "expected_revision": original["revision"],
            "start_byte": start,
            "end_byte": start + len(old_text.encode()),
            "replacement": "Nový text",
        }
        updated_text = source.replace(old_text, patch["replacement"])
        updated = (await client.tool("edit_note", patch))["structuredContent"]
        assert updated["source"] == updated_text, updated
        assert updated["revision"] != original["revision"], updated
        assert note.read_bytes() == updated_text.encode()
        read = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        assert read == updated, read

        external = updated_text + "\r\nZměna mimo MCP.\r\n"
        note.write_bytes(external.encode())
        patch["expected_revision"] = updated["revision"]
        conflict = await client.tool("edit_note", patch)
        assert conflict["isError"] is True, conflict
        current = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        assert conflict["structuredContent"] == {
            "error": "conflict", "current_revision": current["revision"]
        }, conflict
        assert note.read_bytes() == external.encode()
        assert list(root.iterdir()) == [note]


async def batch_smoke(command, root, state):
    note = root / "Dnes.md"
    source = "\ufeff# Dnes\r\n\r\nPůvodní zdroj.\r\n"
    note.write_bytes(source.encode())
    (root / "Výzkum").mkdir()
    (root / "Výzkum" / "Přehled  zdrojů.md").write_text("# Přehled\n", encoding="utf-8")
    (root / ".obsidian").mkdir()
    (root / ".obsidian" / "Skryté.md").write_text("dohledatelná citace\n", encoding="utf-8")

    async def content(client, name, args):
        response = await client.tool(name, args)
        assert not response.get("isError"), response
        return response["structuredContent"]

    query = {"query": "DOHLEDATELNÁ citace", "limit": 1}
    async with connect(command, root, writable=True, batch_state=state) as client:
        names = {tool["name"] for tool in (await client.result("tools/list", {}))["tools"]}
        assert "apply_batch" in names, names
        assert (await content(client, "search", query))["hits"] == []
        snapshot = await content(client, "read_note", {"path": note.name})
        checkbox = "- [ ] Projít [[Nový rozbor]] 📅 2026-12-06"
        request = {"batch_id": "synthetic-1", "items": [
            {"item_id": "create", "path": "Výzkum/Nový rozbor.md", "op": "create",
             "source": "# Rozbor\n\nDohledatelná citace z [[Dnes]].\nDohledatelná citace podruhé.\n"},
            {"item_id": "duplicate", "path": "pŘeHLeD zdroju\u030a.md", "op": "create", "source": "Duplikát"},
            {"item_id": "possible", "path": "Prehled zdroju.md", "op": "create", "source": "Kandidát"},
            {"item_id": "task", "path": note.name, "op": "append_task", "expected_revision": snapshot["revision"], "checkbox": checkbox},
            {"item_id": "conflict", "path": note.name, "op": "edit", "expected_revision": snapshot["revision"],
             "start_byte": 0, "end_byte": 0, "replacement": "Odmítnout"},
        ]}
        result = await content(client, "apply_batch", request)
        assert result["status"] == "partial", result
        assert [item["status"] for item in result["items"]] == ["applied", "skipped", "rejected", "applied", "rejected"], result
        assert result["items"][1]["reason"] == "equivalent_exists", result
        assert result["items"][2]["existing_path"] == "Výzkum/Přehled  zdrojů.md", result
        assert result["items"][4]["reason"] == "conflict", result
        assert note.read_bytes() == (source + checkbox + "\r\n").encode()
        first = await content(client, "search", query)
        citation = first["hits"][0]["citation"]
        assert citation["line"] == 3 and citation["path"] == "Výzkum/Nový rozbor.md", first
        second = await content(client, "search", {**query, "cursor": first["next_cursor"]})
        assert second["hits"][0]["citation"]["line"] == 4 and second["next_cursor"] is None, second
        assert (await content(client, "search", {**query, "folder": "Výzkum"}))["hits"] == first["hits"]
        assert await content(client, "resolve_citation", citation) == {"status": "current", "excerpt": first["hits"][0]["excerpt"]}
        forged = await client.tool("resolve_citation", {**citation, "quote_sha256": "0" * 64})
        assert forged["isError"], forged

    async with connect(command, root, writable=True, batch_state=state) as client:
        note.write_bytes(note.read_bytes() + b"\r\nExternal.\r\n")
        assert await content(client, "apply_batch", request) == result
        assert note.read_bytes().count(checkbox.encode()) == 1
        current = await content(client, "read_note", {"path": note.name})
        same_task = {**request["items"][3], "expected_revision": current["revision"]}
        skipped = await content(client, "apply_batch", {"batch_id": "same-task", "items": [same_task]})
        assert skipped["items"][0]["reason"] == "unchanged", skipped
        reused = await client.tool("apply_batch", {**request, "items": [same_task]})
        assert reused["structuredContent"] == {"error": "idempotency_key_reuse"}, reused
        (root / citation["path"]).write_text("# Rozbor\nExterní změna.\n", encoding="utf-8")
        assert not (await content(client, "search", query))["hits"]
        assert (await content(client, "resolve_citation", citation))["status"] == "stale"
        assert (await client.tool("search", {**query, "cursor": first["next_cursor"]}))["isError"]
        assert {file.name for file in root.iterdir()} == {note.name, "Výzkum", ".obsidian"}


if __name__ == "__main__":
    command = sys.argv[1:]
    if not any("{vault}" in argument for argument in command):
        raise SystemExit(__doc__)
    with TemporaryDirectory(prefix="pkm-mcp-") as directory:
        asyncio.run(smoke(command, Path(directory)))
    if command[0] not in {"docker", "podman"}:
        with TemporaryDirectory(prefix="pkm-mcp-vault-") as vault, TemporaryDirectory(prefix="pkm-mcp-state-") as state:
            asyncio.run(batch_smoke(command, Path(vault), Path(state)))
        print("MCP batch smoke test passed: partial result, replay after restart, live search and citations")
    print("MCP smoke test passed: read-only, save, read-back, external edit conflict")
