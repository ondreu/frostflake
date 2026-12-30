#!/usr/bin/env python3
"""Exercise pkm-mcp over Streamable HTTP against a synthetic, temporary vault.

Example: python3 scripts/smoke_mcp_http.py target/debug/pkm-mcp
Checks bearer authentication, Host and Origin validation, the MCP handshake
with a session, tool calls, a revision-checked edit, an external-edit conflict,
and per-token clients from a PKM_MCP_CLIENTS file with their own scopes,
write permission, sessions, and audit client ids.
"""

import hashlib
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

    def post(self, message, *, token=None, host=None, origin=None, session=None, expect=200):
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-11-25",
        }
        if token is not False:
            headers["Authorization"] = f"Bearer {token or self.token}"
        if session or self.session:
            headers["Mcp-Session-Id"] = session or self.session
        if host:
            headers["Host"] = host
        if origin:
            headers["Origin"] = origin
        request = urllib.request.Request(
            self.url, data=json.dumps({"jsonrpc": "2.0", **message}).encode(), headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                status, body = response.status, response.read().decode()
                session = response.headers.get("Mcp-Session-Id")
                kind = response.headers.get("Content-Type", "")
                buffering = response.headers.get("X-Accel-Buffering")
        except urllib.error.HTTPError as error:
            status, body, session, kind = error.code, error.read().decode(), None, ""
            buffering = error.headers.get("X-Accel-Buffering")
        assert status == expect, (status, body)
        if status != 421:
            assert buffering == "no", (status, buffering)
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

    def initialize(self):
        self.post(HELLO)
        self.post({"method": "notifications/initialized"}, expect=202)

    def tool(self, name, arguments):
        return self.call("tools/call", {"name": name, "arguments": arguments})


HELLO = {"id": 0, "method": "initialize", "params": {
    "protocolVersion": "2025-11-25", "capabilities": {},
    "clientInfo": {"name": "rust-pkm-http-smoke", "version": "0.1.0"}}}


def private(path, text):
    path.write_text(text)
    path.chmod(0o600)


def launch(binary, args, env, port):
    server = subprocess.Popen([binary, *args, "--http", f"127.0.0.1:{port}"],
                              env=env, stderr=subprocess.PIPE, text=True)
    deadline = time.monotonic() + 20
    while True:
        try:
            socket.create_connection(("127.0.0.1", port), timeout=1).close()
            return server
        except OSError:
            assert time.monotonic() < deadline, "server did not start"
            assert server.poll() is None, server.stderr.read()
            time.sleep(0.1)


def clients_smoke(binary, workspace):
    """Two tokens: a writer scoped to Projects/Alpha and a reader of Projects/Beta."""
    vault = workspace / "clients-vault"
    for folder in ["Projects/Alpha", "Projects/Beta", "Private"]:
        (vault / folder).mkdir(parents=True)
    alpha = "﻿# Alpha\r\n\r\nPlan the valve test.\r\n"
    (vault / "Projects/Alpha/Alpha.md").write_bytes(alpha.encode())
    (vault / "Projects/Beta/Beta.md").write_bytes(b"# Beta\n\nBeta valve notes.\n")
    (vault / "Private/Salary.md").write_bytes(b"# Salary\n\nConfidential valve budget.\n")
    writer_token, reader_token = os.urandom(24).hex(), os.urandom(24).hex()
    digest = lambda token: hashlib.sha256(token.encode()).hexdigest()
    clients = workspace / "clients.json"
    private(clients, json.dumps({"clients": [
        {"id": "writer", "token_sha256": digest(writer_token),
         "read_scope": ["Projects"], "write_scope": ["Projects/Alpha"], "allow_write": True},
        {"id": "reader", "token_sha256": digest(reader_token), "read_scope": ["Projects/Beta"]},
    ]}))
    audit = workspace / "audit.jsonl"
    env = {**os.environ, "PKM_MCP_CLIENTS": str(clients), "PKM_AUDIT_LOG": str(audit),
           "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25"}
    env.pop("PKM_MCP_TOKEN_FILE", None)
    port = free_port()
    # A client scope outside the server's scope is refused at start.
    outside = subprocess.run(
        [binary, str(vault), "--allow-write", "--read-scope", "Projects/Alpha",
         "--http", f"127.0.0.1:{port}"], env=env, capture_output=True, text=True, timeout=20)
    assert outside.returncode != 0 and "outside the server scope" in outside.stderr, outside
    server = launch(binary, [str(vault), "--allow-write", "--read-scope", "Projects"], env, port)
    try:
        url = f"http://127.0.0.1:{port}/mcp"
        writer, reader = Http(url, writer_token), Http(url, reader_token)
        writer.initialize()
        reader.initialize()
        assert writer.session != reader.session
        # A session belongs to the token it was issued to.
        reader.post({"id": 99, "method": "tools/list", "params": {}},
                    session=writer.session, expect=404)
        reader_tools = {tool["name"] for tool in reader.call("tools/list", {})["tools"]}
        assert "edit_note" not in reader_tools and "apply_batch" not in reader_tools, reader_tools
        assert "edit_note" in {tool["name"] for tool in writer.call("tools/list", {})["tools"]}
        access = reader.tool("vault_access", {})["structuredContent"]
        assert access["read_scope"] == ["Projects/Beta"], access
        hidden = reader.tool("read_note", {"path": "Projects/Alpha/Alpha.md"})
        assert hidden["structuredContent"]["error"] == "out_of_scope", hidden
        found = reader.tool("search", {"query": "valve"})["structuredContent"]
        assert {hit["citation"]["path"] for hit in found["hits"]} == {"Projects/Beta/Beta.md"}, found
        read = writer.tool("read_note", {"path": "Projects/Alpha/Alpha.md"})["structuredContent"]
        start_byte = alpha.encode().index(b"valve")
        writer.tool("edit_note", {
            "path": "Projects/Alpha/Alpha.md", "expected_revision": read["revision"],
            "start_byte": start_byte, "end_byte": start_byte + 5, "replacement": "pump",
            "reason": "clients smoke"})
        assert (vault / "Projects/Alpha/Alpha.md").read_bytes() == alpha.replace("valve", "pump").encode()
        refused = writer.tool("edit_note", {
            "path": "Projects/Beta/Beta.md",
            "expected_revision": writer.tool("read_note", {"path": "Projects/Beta/Beta.md"})
            ["structuredContent"]["revision"],
            "start_byte": 0, "end_byte": 0, "replacement": "x"})
        assert refused["structuredContent"]["error"] == "out_of_scope", refused
        assert (vault / "Projects/Beta/Beta.md").read_bytes() == b"# Beta\n\nBeta valve notes.\n"
        records = [json.loads(line) for line in audit.read_text().splitlines()]
        # A client that may write introduces itself in the list of agents once.
        card = [r for r in records if r["kind"] == "ai_file"]
        assert {r["path"] for r in card} == {".frostflake/agents/writer.json"}, card
        records = [r for r in records if r not in card]
        assert [(r["phase"], r["client"]) for r in records] == [
            ("intent", "writer"), ("result", "writer")], records
        assert "pump" not in audit.read_text() and oct(audit.stat().st_mode & 0o777) == "0o600"
    finally:
        server.terminate()
        server.wait(timeout=10)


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
        private(token_file, token + "\n")
        port = free_port()
        env = {**os.environ, "PKM_MCP_TOKEN_FILE": str(token_file),
               "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25"}
        # A world-readable token file is refused before anything is served.
        token_file.chmod(0o644)
        refused = subprocess.run([binary, str(vault), "--http", f"127.0.0.1:{port}"],
                                 env=env, capture_output=True, text=True, timeout=20)
        assert refused.returncode != 0 and "chmod 600" in refused.stderr, refused
        token_file.chmod(0o600)
        server = launch(binary, [str(vault), "--allow-write"], env, port)
        try:
            client = Http(f"http://127.0.0.1:{port}/mcp", token)
            hello = HELLO
            client.post(hello, token=False, expect=401)
            client.post(hello, token="x" * len(token), expect=401)
            client.post(hello, host="attacker.example", expect=421)
            client.post(hello, host="attacker.example", token=False, expect=421)
            client.post(hello, origin="https://attacker.example", expect=403)
            client.post({"id": 98, "method": "tools/list", "params": {}},
                        session="unknown-session", expect=404)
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
        clients_smoke(binary, workspace)
    print("MCP HTTP smoke passed: token file, bearer auth, Host and Origin checks, sessions, "
          "edit, conflict, per-token clients with scopes and audit")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
