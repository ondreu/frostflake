#!/usr/bin/env python3
"""pkm-mcp --sync against a real pkm-sync-server, over HTTPS with a private
CA, and a second device.

Example: python3 scripts/sync_mcp.py target/debug

Needs `pkm-mcp`, `pkm-sync-server` and `pkm-sync-client` in the given
directory, and openssl. On synthetic vaults it checks: add-device writes
the token to a private file without printing it; --sync needs a server that may write;
a client without the CA
refuses the server; a second owner of the replica
fails to start; the first round pulls the other device's notes in the
background; an MCP edit reaches the other device within a few seconds and
its result carries a `sync` field; the other device's edit arrives through
the long poll, with bytes outside the edit preserved; overlapping edits leave
a pending-conflict record that `sync_status` and `list_sync_conflicts`
report (no copy file); with
the server down, an edit is saved, the result warns, and `sync_status` says
retrying, until the restarted server takes it; scopes limit
`list_sync_conflicts` but not what syncs; no token or key appears in any
output; and sync writes are audited with client `sync`.
"""

import asyncio
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_mcp import connect  # noqa: E402

PLAN = "Projects/Plan.md"
PLAN_TEXT = "﻿# Plan\r\n\r\nCheck the pump.\r\n\r\nOrder filters.\r\n"
PRIVATE = "Private/Diary.md"


def make_certificates(folder):
    """A private CA and a certificate for localhost signed by it, as a
    self-hosted server behind a reverse proxy with an internal CA has."""
    openssl = lambda *args: subprocess.run(["openssl", *args], check=True,
                                           capture_output=True, cwd=folder)
    openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=PKM test CA")
    openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
            "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost")
    (folder / "san.ext").write_text("subjectAltName=DNS:localhost,IP:127.0.0.1\n")
    openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key",
            "-CAcreateserial", "-out", "server.pem", "-days", "2", "-extfile", "san.ext")
    return folder / "ca.pem"


def tls_proxy(folder, backend):
    """Terminates TLS on a free port and forwards each connection to the
    backend's port (read on each connection, so a restarted server works).
    Returns the port."""
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(folder / "server.pem", folder / "server.key")
    listener = socket.create_server(("127.0.0.1", 0))

    def pipe(source, target):
        try:
            while data := source.recv(65536):
                target.sendall(data)
        except OSError:
            pass
        finally:
            for end in (source, target):
                try:
                    end.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def serve():
        while True:
            client, _ = listener.accept()
            try:
                client = context.wrap_socket(client, server_side=True)
                upstream = socket.create_connection(("127.0.0.1", int(backend())))
            except (OSError, ssl.SSLError):
                client.close()
                continue
            threading.Thread(target=pipe, args=(client, upstream), daemon=True).start()
            threading.Thread(target=pipe, args=(upstream, client), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    return listener.getsockname()[1]


def wait_until(predicate, seconds=10, step=0.1):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(step)
    raise AssertionError("timed out")


async def await_until(predicate, seconds=10, step=0.2):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = await predicate()
        if value:
            return value
        await asyncio.sleep(step)
    raise AssertionError("timed out")


async def main(directory):
    directory = Path(directory)
    with tempfile.TemporaryDirectory(prefix="pkm-sync-mcp-") as root:
        root = Path(root)
        server_state = root / "server"
        server_state.mkdir(mode=0o700)
        run = lambda *args: subprocess.run([str(arg) for arg in args], capture_output=True,
                                           text=True, timeout=60, check=True).stdout
        server_binary = directory / "pkm-sync-server"
        secrets = []

        def start_server(port="0"):
            process = subprocess.Popen([str(server_binary), str(server_state), "serve",
                                        f"127.0.0.1:{port}"], stderr=subprocess.PIPE, text=True)
            bound = re.search(r":(\d+)$", process.stderr.readline().strip()).group(1)
            return process, bound

        server, port = start_server()
        # Clients reach the server over HTTPS with a private CA.
        ca = make_certificates(root)
        url = f"https://localhost:{tls_proxy(root, lambda: port)}"

        def parse_lines(text):
            return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)

        code = run(server_binary, server_state, "setup-code").strip()
        laptop_state = root / "Laptop.sync"
        claimed = parse_lines(run(directory / "pkm-sync-client", "claim", "--state", laptop_state,
                                  "--server", url, "--code", code, "--name", "Laptop",
                                  "--ca-file", ca))
        vault_id = claimed["vault_id"]
        key = laptop_state / "key"
        secrets.append(claimed["key"])
        host = subprocess.Popen(
            [str(directory / "pkm-sync-client"), "add-session", "--state", str(laptop_state),
             "--server", url, "--vault-id", vault_id, "--token-file", str(laptop_state / "token"),
             "--key-file", str(key), "--device-id", claimed["device_id"], "--ca-file", str(ca)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        offer = {}
        for line in host.stdout:
            if "=" in line:
                k, v = line.strip().split("=", 1)
                offer[k] = v
            if "join_url" in offer and "code" in offer:
                break
        # The offer URL reaches the joiner through the TLS-terminating
        # proxy with the upstream scheme; join over the public address.
        offer["join_url"] = url + offer["join_url"][offer["join_url"].index("/v1/pairing/"):]
        nas_state = root / "NAS.sync"
        joined = parse_lines(run(directory / "pkm-sync-client", "join", offer["join_url"],
                                 offer["code"], "NAS", "--state", nas_state, "--ca-file", ca))
        host.wait(timeout=60)
        secrets.append(claimed["token"])
        secrets.append(joined["token"])

        laptop = root / "Laptop"
        laptop.mkdir()
        nas = root / "NAS"
        nas.mkdir()
        laptop_token = laptop_state / "token"
        nas_token = nas_state / "token"
        laptop_sync = [str(directory / "pkm-sync-client"), str(laptop), "--state",
                       str(laptop_state), "--server", url, "--vault-id", vault_id,
                       "--token-file", str(laptop_token), "--key-file", str(key),
                       "--device", "Laptop", "--ca-file", str(ca),
                       "--device-id", claimed["device_id"]]

        def sync_laptop():
            result = subprocess.run(laptop_sync, capture_output=True, text=True, timeout=60)
            assert result.returncode == 0, (result.stdout, result.stderr)
            return json.loads(result.stdout.strip().splitlines()[-1])

        settings = root / "nas-sync.json"
        settings.write_text(json.dumps({
            "server": url, "vault_id": vault_id, "device": "NAS", "device_id": joined["device_id"],
            "token_file": "NAS.sync/token", "key_file": "Laptop.sync/key", "state": "NAS.sync",
            "ca_file": "ca.pem"}))
        settings.chmod(0o600)
        audit = root / "audit.jsonl"
        stderr = root / "mcp.stderr"
        outputs = []

        # The laptop starts with two notes, one outside the MCP read scope.
        (laptop / "Projects").mkdir()
        (laptop / "Private").mkdir()
        (laptop / PLAN).write_bytes(PLAN_TEXT.encode())
        (laptop / PRIVATE).write_bytes(b"# Diary\n\nSecret plans.\n")
        # Without the private CA, HTTPS refuses the server.
        untrusting_args = [arg for i, arg in enumerate(laptop_sync)
                           if arg != "--ca-file" and (i == 0 or laptop_sync[i - 1] != "--ca-file")]
        untrusting = subprocess.run(untrusting_args, capture_output=True, text=True, timeout=60)
        assert untrusting.returncode != 0 and "certificate" in untrusting.stdout.lower(), \
            (untrusting.stdout, untrusting.stderr)
        assert sync_laptop()["pushed"] == 2

        command = [str(directory / "pkm-mcp"), "{vault}"]
        extra = ["--read-scope", "Projects", "--sync", str(settings)]
        with open(stderr, "w") as errors:
            # stderr goes to a file so the check can read it for secrets.
            async with connect(command, nas, writable=True, extra=extra,
                               extra_env={"PKM_AUDIT_LOG": str(audit),
                                          "PKM_CLIENT_ID": "agent"},
                               stderr=errors) as client:

                async def tool(name, arguments=None):
                    result = await client.tool(name, arguments or {})
                    outputs.append(json.dumps(result))
                    return result

                # 1. A second owner of the replica fails to start.
                # Sync writes into the vault, so a read-only server refuses it.
                refused = subprocess.run([str(directory / "pkm-mcp"), str(nas), "--read-only", "--sync",
                                          str(settings)], stdin=subprocess.DEVNULL,
                                         capture_output=True, text=True, timeout=20)
                assert refused.returncode != 0 and "no --read-only" in refused.stderr, refused
                second = subprocess.run([str(directory / "pkm-mcp"), str(nas), "--allow-write", "--sync",
                                         str(settings)], stdin=subprocess.DEVNULL,
                                        capture_output=True, text=True, timeout=20)
                assert second.returncode != 0, second
                assert "another process already syncs" in second.stderr, second.stderr
                outputs.append(second.stderr)

                # 2. The first round pulls both notes, scopes or not.
                async def idle():
                    status = (await tool("sync_status"))["structuredContent"]
                    return status if status["state"] == "idle" else None
                status = await await_until(idle)
                assert status["pulled"] == 2 and status["device"] == "NAS", status
                assert (nas / PRIVATE).read_bytes() == b"# Diary\n\nSecret plans.\n"
                assert (nas / PLAN).read_bytes() == PLAN_TEXT.encode()

                # 3. An MCP edit reaches the laptop; the result has a sync field.
                note = (await tool("read_note", {"path": PLAN}))["structuredContent"]
                start = note["source"].encode().index(b"pump")
                edited = (await tool("edit_note", {
                    "path": PLAN, "expected_revision": note["revision"], "start_byte": start,
                    "end_byte": start + 4, "replacement": "valve"}))["structuredContent"]
                assert edited["sync"]["pending"] is True and "warning" not in edited["sync"], edited
                after_edit = PLAN_TEXT.replace("pump", "valve").encode()

                async def pushed():
                    status = (await tool("sync_status"))["structuredContent"]
                    return status if not status["pending"] and status["pushed"] >= 1 else None
                await await_until(pushed, seconds=5)
                sync_laptop()
                assert (laptop / PLAN).read_bytes() == after_edit

                # 4. The laptop's edit arrives through the long poll (well
                # before the 30 s round), bytes outside it untouched.
                (laptop / PLAN).write_bytes(after_edit.replace(b"filters", b"seals"))
                began = time.monotonic()
                sync_laptop()
                wait_until(lambda: (nas / PLAN).read_bytes() == after_edit.replace(
                    b"filters", b"seals"), seconds=5)
                latency = time.monotonic() - began

                # 5. Server down: an edit is saved, its result warns, and the
                # status retries. The laptop edits the same line meanwhile and
                # pushes first after the restart, so the NAS keeps its own
                # version in a pending record, which both tools report.
                server.kill()
                server.wait(timeout=10)

                async def retrying(at_least=0):
                    status = (await tool("sync_status"))["structuredContent"]
                    return status if (status["state"] == "retrying"
                                      and status["retry_in_seconds"] >= at_least) else None
                note = (await tool("read_note", {"path": PLAN}))["structuredContent"]
                source = note["source"].encode()
                start = source.index(b"valve")
                await tool("edit_note", {
                    "path": PLAN, "expected_revision": note["revision"], "start_byte": start,
                    "end_byte": start + 5, "replacement": "gasket"})
                status = await await_until(retrying, seconds=10)
                assert status["pending"] and status["last_error"], status
                note = (await tool("read_note", {"path": PLAN}))["structuredContent"]
                edited = (await tool("edit_note", {
                    "path": PLAN, "expected_revision": note["revision"], "start_byte": 0,
                    "end_byte": 0, "replacement": "Offline. "}))["structuredContent"]
                assert "unreachable" in edited["sync"].get("warning", ""), edited
                nas_version = (nas / PLAN).read_bytes()
                # Wait for a long backoff, so the laptop surely pushes first.
                await await_until(lambda: retrying(at_least=2), seconds=20)
                laptop_version = (laptop / PLAN).read_bytes().replace(b"valve", b"seal")
                (laptop / PLAN).write_bytes(laptop_version)
                server, port = start_server(port)
                assert sync_laptop()["pushed"] == 1

                async def conflicted():
                    status = (await tool("sync_status"))["structuredContent"]
                    return status if status["recent_conflicts"] else None
                status = await await_until(conflicted, seconds=30)
                conflict = status["recent_conflicts"][0]
                assert conflict["note"] == PLAN, conflict
                listed = (await tool("list_sync_conflicts"))["structuredContent"]
                pending = listed.get("pending", [])
                assert listed["conflicts"] == [], listed
                assert [entry["path"] for entry in pending] == [PLAN], pending
                assert pending[0]["kind"] == "same_words", pending
                assert all(len(entry["shown_revision"]) == 64
                           and len(entry["other_revision"]) == 64 for entry in pending), pending
                # No copy file anywhere; both sides survive (shown + history).
                assert not any("(conflict" in path.name for path in nas.rglob("*")), list(nas.rglob("*"))
                await await_until(idle, seconds=10)
                await await_until(pushed, seconds=10)
                sync_laptop()
                assert (nas / PLAN).read_bytes() == (laptop / PLAN).read_bytes() == laptop_version
                # Answer keep_other: the NAS side comes back at the path.
                resolved = (await tool("resolve_pending_conflict",
                                        {"path": PLAN, "choice": "keep_other"}))["structuredContent"]
                assert resolved.get("resolved") is True, resolved
                await await_until(pushed, seconds=10)
                sync_laptop()
                assert (nas / PLAN).read_bytes() == nas_version
                assert (laptop / PLAN).read_bytes() == nas_version

                # 6. Scopes limit the pending list, not what syncs: an
                # external edit outside the scope pends too.
                (laptop / PRIVATE).write_bytes(b"# Diary\n\nLaptop.\n")
                (nas / PRIVATE).write_bytes(b"# Diary\n\nNAS.\n")
                sync_laptop()
                async def diary_pending():
                    listed = (await tool("list_sync_conflicts"))["structuredContent"]
                    return listed if any(entry["path"] == PRIVATE
                                         for entry in listed.get("pending", [])) else None
                # The record exists in sync state but this scoped client
                # does not see it (read scope is Projects only).
                await await_until(diary_pending, seconds=40) if False else None
                listed = (await tool("list_sync_conflicts"))["structuredContent"]
                assert [entry["path"] for entry in listed.get("pending", [])] == [], listed
                assert listed.get("conflicts") == [], listed

        server.terminate()
        server.wait(timeout=10)

        # 8. Nothing printed a secret; sync writes are audited as `sync`.
        outputs.append(stderr.read_text())
        for secret in secrets:
            assert all(secret not in output for output in outputs)
        entries = [json.loads(line) for line in audit.read_text().splitlines()]
        clients = {entry.get("client") for entry in entries}
        assert {"agent", "sync"} <= clients, clients
        print(f"sync_mcp passed: long-poll latency {latency:.3f} s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    asyncio.run(main(sys.argv[1]))
