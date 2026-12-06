#!/usr/bin/env python3
"""Exercise pkm-mcp over Streamable HTTP against a synthetic, temporary vault.

Example: python3 scripts/smoke_mcp_http.py target/debug/pkm-mcp
Checks bearer authentication, Host validation, the MCP handshake with a
session, tool calls, a revision-checked edit, and an external-edit conflict.
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Http:
    def __init__(self, url, token):
        self.url = url
        self.token = token
        self.session = None
        self.next_id = 1

    def post(self, message, *, token=None, host=None, expect=200):
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-11-25",
        }
        if token is not False:
            headers["Authorization"] = f"Bearer {token or self.token}"
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        if host:
            headers["Host"] = host
        request = urllib.request.Request(
            self.url, data=json.dumps({"jsonrpc": "2.0", **message}).encode(), headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                status, body = response.status, response.read().decode()
                session = response.headers.get("Mcp-Session-Id")
                kind = response.headers.get("Content-Type", "")
        except urllib.error.HTTPError as error:
            status, body, session, kind = error.code, error.read().decode(), None, ""
        assert status == expect, (status, body)
        if session:
            self.session = session
        if status != 200 or not body.strip():
            return None
        if kind.startswith("text/event-stream"):
            events = [json.loads(line[5:]) for line in body.splitlines()
                      if line.startswith("data:") and line[5:].strip()]
            return next(event for event in events if "id" in event and event.get("id") == message.get("id"))
        return json.loads(body)

    def call(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        response = self.post({"id": request_id, "method": method, "params": params})
        assert "result" in response, response
        return response["result"]

    def tool(self, name, arguments):
        return self.call("tools/call", {"name": name, "arguments": arguments})


def main(binary):
    with TemporaryDirectory(prefix="pkm-http-") as workspace:
        workspace = Path(workspace)
        vault = workspace / "vault"
        vault.mkdir()
        note = vault / "Today.md"
        source = "﻿# Today\r\n\r\nRésumé text.\r\n"
        note.write_bytes(source.encode())
        token = os.urandom(24).hex()
        token_file = workspace / "token"
        token_file.write_text(token + "\n")
        token_file.chmod(0o600)
        port = free_port()
        env = {**os.environ, "PKM_MCP_TOKEN_FILE": str(token_file),
               "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25"}
        # A world-readable token file is refused before anything is served.
        token_file.chmod(0o644)
        refused = subprocess.run([binary, str(vault), "--http", f"127.0.0.1:{port}"],
                                 env=env, capture_output=True, text=True, timeout=20)
        assert refused.returncode != 0 and "chmod 600" in refused.stderr, refused
        token_file.chmod(0o600)
        server = subprocess.Popen(
            [binary, str(vault), "--allow-write", "--http", f"127.0.0.1:{port}"],
            env=env, stderr=subprocess.PIPE, text=True)
        try:
            deadline = time.monotonic() + 20
            while True:
                try:
                    socket.create_connection(("127.0.0.1", port), timeout=1).close()
                    break
                except OSError:
                    assert time.monotonic() < deadline, "server did not start"
                    assert server.poll() is None, server.stderr.read()
                    time.sleep(0.1)
            client = Http(f"http://127.0.0.1:{port}/mcp", token)
            hello = {"id": 0, "method": "initialize", "params": {
                "protocolVersion": "2025-11-25", "capabilities": {},
                "clientInfo": {"name": "rust-pkm-http-smoke", "version": "0.1.0"}}}
            client.post(hello, token=False, expect=401)
            client.post(hello, token="x" * len(token), expect=401)
            client.post(hello, host="attacker.example", expect=403)
            initialized = client.post(hello)["result"]
            assert initialized["serverInfo"]["name"] == "pkm-mcp", initialized
            client.post({"method": "notifications/initialized"}, expect=202)
            tools = {tool["name"] for tool in client.call("tools/list", {})["tools"]}
            assert {"read_note", "edit_note", "search", "vault_access"} <= tools, tools
            read = client.tool("read_note", {"path": "Today.md"})["structuredContent"]
            assert read["source"] == source, read
            start = source.encode().index("Résumé".encode())
            edited = client.tool("edit_note", {
                "path": "Today.md", "expected_revision": read["revision"],
                "start_byte": start, "end_byte": start + len("Résumé".encode()),
                "replacement": "Summary"})["structuredContent"]
            source = source.replace("Résumé", "Summary")
            assert note.read_bytes() == source.encode()
            note.write_bytes((source + "Outside.\r\n").encode())
            stale = client.tool("edit_note", {
                "path": "Today.md", "expected_revision": edited["revision"],
                "start_byte": 0, "end_byte": 0, "replacement": "x"})
            assert stale["structuredContent"]["error"] == "conflict", stale
            assert note.read_bytes() == (source + "Outside.\r\n").encode()
            found = client.tool("search", {"query": "summary"})["structuredContent"]
            assert found["hits"][0]["citation"]["path"] == "Today.md", found
        finally:
            server.terminate()
            server.wait(timeout=10)
    print("MCP HTTP smoke passed: token file, bearer auth, Host check, session, edit, conflict")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
