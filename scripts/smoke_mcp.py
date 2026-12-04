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
async def connect(command, root, *, writable=False):
    args = [argument.replace("{vault}", str(root)) for argument in command]
    if writable:
        args.append("--allow-write")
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
    note = root / "Today.md"
    source = "\ufeff# Today\r\n\r\nOriginal text.\r\n- [ ] [[Research]] [x-import:: keep]\r\n"
    note.write_bytes(source.encode())
    async with connect(command, root) as client:
        tools = (await client.result("tools/list", {}))["tools"]
        assert {tool["name"] for tool in tools} == {"read_note", "resolve_citation", "search"}, tools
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
        assert {tool["name"] for tool in tools} == {"read_note", "edit_note", "resolve_citation", "search"}, tools
        original = (await client.tool("read_note", {"path": note.name}))["structuredContent"]
        old_text = "Original text"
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
        assert conflict["structuredContent"] == {
            "error": "conflict", "current_revision": current["revision"]
        }, conflict
        assert note.read_bytes() == external.encode()
        assert list(root.iterdir()) == [note]


if __name__ == "__main__":
    command = sys.argv[1:]
    if not any("{vault}" in argument for argument in command):
        raise SystemExit(__doc__)
    with TemporaryDirectory(prefix="pkm-mcp-") as directory:
        asyncio.run(smoke(command, Path(directory)))
    print("MCP smoke test passed: read-only, save, read-back, external edit conflict")
