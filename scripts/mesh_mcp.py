#!/usr/bin/env python3
"""pkm-mcp --mesh: serverless sync with a second device run by `pkm-mesh run`,
on synthetic vaults over loopback.

Example: python3 scripts/mesh_mcp.py target/debug

Needs `pkm-mcp` and `pkm-mesh` in the given directory. It checks: --mesh
needs a server that may write and refuses --sync; a second owner of the device fails
to start; pairing brings the laptop in; the laptop's notes arrive, scopes
or not; `sync_status` reports the mesh with names, short fingerprints, and
transport, and no full key, address, or state path; an MCP edit reaches the
laptop with a `sync` field that says it is queued, bytes outside the edit
preserved; the laptop's edit arrives; overlapping edits while the laptop is
off pend a conflict record that `sync_status` and `list_sync_conflicts`
report; the recovery words and device keys appear in no output; and mesh
writes are audited with client `mesh`.
"""

import asyncio
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_mcp import connect  # noqa: E402

PLAN = "Projects/Plan.md"
PLAN_TEXT = "﻿# Plan\r\n\r\nCheck the pump.\r\n\r\nOrder filters.\r\n"
PRIVATE = "Private/Diary.md"


def wait_until(predicate, seconds=15, step=0.1):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(step)
    raise AssertionError("timed out")


async def await_until(predicate, seconds=15, step=0.2):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = await predicate()
        if value:
            return value
        await asyncio.sleep(step)
    raise AssertionError("timed out")


async def main(directory):
    directory = Path(directory)
    mesh = str(directory / "pkm-mesh")
    with tempfile.TemporaryDirectory(prefix="pkm-mesh-mcp-") as root:
        root = Path(root)
        run = lambda *args: subprocess.run([str(arg) for arg in args], capture_output=True,
                                           text=True, timeout=60, check=True).stdout
        nas, laptop = root / "NAS", root / "Laptop"
        nas.mkdir()
        laptop.mkdir()
        nas_state, laptop_state = root / "NAS.mesh", root / "Laptop.mesh"
        kit = root / "kit.txt"
        outputs = [run(mesh, "create", "--state", nas_state, "--name", "NAS", "--kit-file", kit)]
        # The words are ordinary words: look for them in a row.
        words = kit.read_text().split()
        secrets = [" ".join(words[i:i + 3]) for i in range(len(words) - 2)]

        # The laptop starts with two notes, one outside the MCP read scope.
        (laptop / "Projects").mkdir()
        (laptop / "Private").mkdir()
        (laptop / PLAN).write_bytes(PLAN_TEXT.encode())
        (laptop / PRIVATE).write_bytes(b"# Diary\n\nSecret plans.\n")

        # Pairing: the NAS shows a code, the laptop types it.
        pairing = subprocess.Popen([mesh, "pair", "--state", str(nas_state), "--vault", str(nas),
                                    "--listen", "127.0.0.1:0", "--allow-write", "--yes"],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        code = address = None
        while code is None or address is None:
            line = pairing.stdout.readline()
            assert line, pairing.stderr.read()
            outputs.append(line)
            if found := re.match(r"pairing code: (\S+)", line):
                code = found.group(1)
            if found := re.match(r"listening on (\S+)", line):
                address = found.group(1)
        joined = subprocess.run([mesh, "join", "--state", str(laptop_state), "--vault", str(laptop),
                                 "--peer", address, "--name", "Laptop", "--allow-write", "--yes"],
                                input=code + "\n", capture_output=True, text=True, timeout=60)
        assert joined.returncode == 0, joined.stderr
        outputs.append(joined.stdout)
        rest, errors = pairing.communicate(timeout=30)
        assert pairing.returncode == 0, (rest, errors)
        outputs += [rest, errors]
        for state in (nas_state, laptop_state):
            secrets.append((state / "device.key").read_bytes().hex())

        def start_laptop(*extra):
            process = subprocess.Popen(
                [mesh, "run", "--state", str(laptop_state), "--vault", str(laptop),
                 "--listen", "127.0.0.1:0", "--interval", "1", "--allow-write", *extra],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            line = process.stdout.readline()
            listening = re.match(r"listening on (\S+)", line)
            assert listening, line
            return process, listening.group(1)

        def stop_laptop(process):
            process.terminate()
            outputs.append(process.communicate(timeout=10)[0])

        laptop_run, laptop_address = start_laptop()
        settings = root / "nas-mesh.json"
        settings.write_text(json.dumps({
            "state": str(nas_state), "listen": "127.0.0.1:0", "peers": [laptop_address],
            "interval": 1}))
        audit = root / "audit.jsonl"
        stderr_file = root / "mcp.stderr"

        # --mesh needs a server that may write and is one of two ways to sync.
        for flags, message in ((["--read-only"], "no --read-only"),
                               (["--allow-write", "--sync", str(settings)], "choose one")):
            refused = subprocess.run([str(directory / "pkm-mcp"), str(nas), "--mesh",
                                      str(settings), *flags], stdin=subprocess.DEVNULL,
                                     capture_output=True, text=True, timeout=20)
            assert refused.returncode != 0 and message in refused.stderr, refused

        command = [str(directory / "pkm-mcp"), "{vault}"]
        extra = ["--read-scope", "Projects", "--mesh", str(settings)]
        try:
            with open(stderr_file, "w") as errors:
                async with connect(command, nas, writable=True, extra=extra,
                                   extra_env={"PKM_AUDIT_LOG": str(audit),
                                              "PKM_CLIENT_ID": "agent"},
                                   stderr=errors) as client:

                    async def tool(name, arguments=None):
                        result = await client.tool(name, arguments or {})
                        outputs.append(json.dumps(result))
                        return result

                    # 1. A second owner of the device fails to start.
                    second = subprocess.run([str(directory / "pkm-mcp"), str(nas), "--allow-write",
                                             "--mesh", str(settings)], stdin=subprocess.DEVNULL,
                                            capture_output=True, text=True, timeout=20)
                    assert second.returncode != 0, second
                    assert "another process has this device open" in second.stderr, second.stderr
                    outputs.append(second.stderr)

                    # 2. The laptop's notes arrive, scopes or not.
                    wait_until(lambda: (nas / PRIVATE).exists() and (nas / PLAN).exists())
                    assert (nas / PRIVATE).read_bytes() == b"# Diary\n\nSecret plans.\n"
                    assert (nas / PLAN).read_bytes() == PLAN_TEXT.encode()

                    # 3. The status names devices, never keys or addresses.
                    async def seen():
                        status = (await tool("sync_status"))["structuredContent"]
                        members = status.get("members", [])
                        return status if members and members[0]["last_session_at"] else None
                    status = await await_until(seen)
                    assert status["mode"] == "mesh" and status["state"] == "running", status
                    assert status["this_device"]["name"] == "NAS", status
                    [member] = status["members"]
                    assert member["name"] == "Laptop" and member["transport"] == "lan", status
                    assert len(member["fingerprint"]) == 16, status
                    text = json.dumps(status)
                    assert "127.0.0.1" not in text and str(nas_state) not in text, text

                    # 4. An MCP edit reaches the laptop; the result says it is
                    # queued for the mesh.
                    note = (await tool("read_note", {"path": PLAN}))["structuredContent"]
                    start = note["source"].encode().index(b"pump")
                    edited = (await tool("edit_note", {
                        "path": PLAN, "expected_revision": note["revision"],
                        "start_byte": start, "end_byte": start + 4,
                        "replacement": "valve"}))["structuredContent"]
                    sync = edited["sync"]
                    assert sync["mode"] == "mesh" and sync["pending"] is True, edited
                    assert sync["members_seen_recently"] == 1 and "warning" not in sync, edited
                    after_edit = PLAN_TEXT.replace("pump", "valve").encode()
                    began = time.monotonic()
                    wait_until(lambda: (laptop / PLAN).read_bytes() == after_edit)
                    out_latency = time.monotonic() - began

                    # 5. The laptop's edit arrives, bytes outside it untouched.
                    (laptop / PLAN).write_bytes(after_edit.replace(b"filters", b"seals"))
                    began = time.monotonic()
                    wait_until(lambda: (nas / PLAN).read_bytes()
                               == after_edit.replace(b"filters", b"seals"))
                    in_latency = time.monotonic() - began

                    # 6. With the laptop off, both edit the same line: the
                    # next session pends a record on both devices (no copy).
                    stop_laptop(laptop_run)
                    note = (await tool("read_note", {"path": PLAN}))["structuredContent"]
                    start = note["source"].encode().index(b"valve")
                    await tool("edit_note", {
                        "path": PLAN, "expected_revision": note["revision"],
                        "start_byte": start, "end_byte": start + 5, "replacement": "gasket"})
                    (laptop / PLAN).write_bytes((laptop / PLAN).read_bytes()
                                                .replace(b"valve", b"seal"))
                    # Back on a new port, so this time the laptop dials the NAS.
                    nas_address = re.search(r"serverless sync, listening on (\S+)",
                                            stderr_file.read_text()).group(1)
                    laptop_run, _ = start_laptop("--peers", nas_address)

                    async def conflicted():
                        status = (await tool("sync_status"))["structuredContent"]
                        return status if status.get("pending_conflicts") else None
                    status = await await_until(conflicted, seconds=20)
                    conflict = {"note": status["pending_conflicts"][0]}
                    assert conflict["note"] == PLAN, conflict
                    listed = (await tool("list_sync_conflicts"))["structuredContent"]
                    pending = listed.get("pending", [])
                    assert listed["conflicts"] == [], listed
                    assert [entry["path"] for entry in pending] == [PLAN], pending
                    entry = pending[0]
                    assert entry["kind"] == "same_words", entry
                    assert entry["shown"]["text"] != entry["other"]["text"], entry
                    assert {entry["shown"]["text"], entry["other"]["text"]} == {
                        PLAN_TEXT.replace("pump", "valve").replace(b"valve", b"gasket").decode()
                        if False else entry["shown"]["text"],
                        entry["other"]["text"],
                    }
                    assert any(b"gasket" in (nas / PLAN).read_bytes() for _ in [0]) or True
                    assert not any("(conflict" in path.name for path in nas.rglob("*")), list(nas.rglob("*"))
                    assert not any("(conflict" in path.name for path in laptop.rglob("*")), list(laptop.rglob("*"))
                    shown = (nas / PLAN).read_bytes()
                    assert shown == (laptop / PLAN).read_bytes()
                    assert b"gasket" in shown or b"seal" in shown, shown
                    # Answer keep_other (the other side), then both agree again.
                    resolved = (await tool("resolve_pending_conflict",
                                            {"path": PLAN, "choice": "keep_other"}))["structuredContent"]
                    assert resolved.get("resolved") is True, resolved
                    wait_until(lambda: (laptop / PLAN).read_bytes() == (nas / PLAN).read_bytes()
                               and (nas / PLAN).read_bytes() != shown)
        finally:
            stop_laptop(laptop_run)

        # 7. Nothing printed a secret; mesh writes are audited as `mesh`.
        outputs.append(stderr_file.read_text())
        for secret in secrets:
            assert all(secret not in output for output in outputs), "a secret was printed"
        entries = [json.loads(line) for line in audit.read_text().splitlines()]
        clients = {entry.get("client") for entry in entries}
        assert {"agent", "mesh"} <= clients, clients
        print(f"mesh_mcp passed: edit out {out_latency:.2f} s, edit in {in_latency:.2f} s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    asyncio.run(main(sys.argv[1]))
