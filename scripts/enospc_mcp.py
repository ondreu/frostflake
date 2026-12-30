#!/usr/bin/env python3
"""Run pkm-mcp writes on a nearly full filesystem and check what they leave.

Example (as root, or on any small dedicated filesystem you can write):
    mkdir -p /tmp/pkm-full && mount -t tmpfs -o size=1m,mode=0700 tmpfs /tmp/pkm-full
    python3 scripts/enospc_mcp.py target/debug/pkm-mcp /tmp/pkm-full
    umount /tmp/pkm-full

The directory must be empty and on its own small filesystem: the script
fills it. For the batch and the test-recovery configurations it checks that
a write that does not fit fails with `storage_full` (or `audit_unavailable`
when not even the audit intent fits), leaves the note's bytes and every other
file unchanged, leaves no staging or unpublished recovery files, reports a
clean or explainable `pkm-mcp --check`, and succeeds once space is freed.
"""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

NOTE = "Daily.md"
TEXT = "﻿# Daily\r\n\r\nPlan the pump check.\r\n"
BIG = "x" * (256 * 1024)
REFUSED = ("storage_full", "audit_unavailable")


class Client:
    def __init__(self, binary, vault, env):
        self.process = subprocess.Popen(
            [binary, str(vault), "--allow-write"], env=env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.next_id = 1
        self.call("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                 "clientInfo": {"name": "enospc", "version": "0.1.0"}})
        self.process.stdin.write(json.dumps(
            {"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")

    def call(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        self.process.stdin.write(json.dumps(
            {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        response = json.loads(self.process.stdout.readline())
        assert "result" in response, response
        return response["result"]

    def tool(self, name, arguments):
        return self.call("tools/call", {"name": name, "arguments": arguments})["structuredContent"]

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=30)


def fill(root, leave):
    """Fills the filesystem, then frees about `leave` bytes."""
    filler = root / "filler"
    with open(filler, "wb") as out:
        chunk = b"\0" * 4096
        try:
            while True:
                out.write(chunk)
                out.flush()
        except OSError:
            pass
    size = filler.stat().st_size
    os.truncate(filler, max(0, size - leave))
    return filler


def snapshot(vault):
    return {str(p.relative_to(vault)): p.read_bytes()
            for p in sorted(vault.rglob("*")) if p.is_file()}


def check(binary, vault, env):
    result = subprocess.run([binary, str(vault), "--check"], env=env,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode in (0, 3), result
    return json.loads(result.stdout)


def edit(client, replacement):
    note = client.tool("read_note", {"path": NOTE})
    start = TEXT.encode().index(b"pump")
    return client.tool("edit_note", {
        "path": NOTE, "expected_revision": note["revision"], "start_byte": start,
        "end_byte": start + 4, "replacement": replacement, "reason": "enospc test"})


def scenario(binary, root, mode):
    for entry in root.iterdir():
        shutil.rmtree(entry) if entry.is_dir() else entry.unlink()
    vault, state = root / "vault", root / "state"
    vault.mkdir()
    state.mkdir(mode=0o700)
    (vault / NOTE).write_bytes(TEXT.encode())
    (vault / "Other.md").write_bytes(b"# Other\n")
    # Without a data folder there is no list of agents, so the fault hits the edit and not a client's card.
    env = {**os.environ, "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25", "HOME": "", "XDG_DATA_HOME": "",
           "PKM_AUDIT_LOG": str(state / "audit.jsonl")}
    env["PKM_TEST_RECOVERY_STATE" if mode == "recovery" else "PKM_BATCH_STATE"] = str(state)
    client = Client(binary, vault, env)
    before = snapshot(vault)

    # 1. An edit larger than the free space fails and changes nothing.
    filler = fill(root, 16 * 1024)
    result = edit(client, BIG)
    # Btrfs can refuse even the small audit intent while some data space is
    # left; the write is then refused before it starts.
    assert result.get("error") in REFUSED, result
    assert snapshot(vault) == before, mode
    report = check(binary, vault, env)
    assert not report["staging_files"] and not report["unpublished_recovery"], report
    assert not report["recovery_needing_review"] and not report["damaged"], report

    # 2. A batch whose new note does not fit is recorded as rejected; its
    # replay returns the same outcome, and a new batch id applies once
    # there is space.
    request = {"batch_id": "big-note", "items": [{"item_id": "create", "path": "Big.md",
               "operation": {"kind": "create", "source": BIG}}]}
    first = client.tool("apply_batch", request)
    if "error" in first:
        # Not even the journal entry fit: nothing was recorded or written.
        assert first["error"] in REFUSED, first
    else:
        outcome = first["items"][0]
        assert outcome["status"] == "rejected" and outcome["reason"] in REFUSED, first
        assert client.tool("apply_batch", request) == first
    assert snapshot(vault) == before, mode

    # 3. With no space at all, not even the audit intent fits: the write is
    # refused before it starts.
    filler.unlink()
    os.sync()
    filler = fill(root, 0)
    result = edit(client, "valve")
    assert result.get("error") in REFUSED, result
    assert snapshot(vault) == before, mode

    # 4. Once space is freed, the same edits succeed.
    filler.unlink()
    os.sync()
    result = edit(client, "valve")
    assert "error" not in result, result
    expected = TEXT.replace("pump", "valve").encode()
    assert (vault / NOTE).read_bytes() == expected
    request["batch_id"] = "big-note-2"
    second = client.tool("apply_batch", request)
    assert second["items"][0]["status"] == "applied", second
    assert (vault / "Big.md").read_bytes() == BIG.encode()
    client.close()
    report = check(binary, vault, env)
    assert not report["staging_files"] and not report["unpublished_recovery"], report
    assert not report["recovery_needing_review"] and not report["damaged"], report
    assert not report["pending_batch_items"], report
    return report


def main(binary, root):
    root = Path(root)
    assert root.is_dir() and not any(root.iterdir()), f"{root} must be an empty directory"
    for mode in ("batch", "recovery"):
        report = scenario(binary, root, mode)
        print(f"{mode}: passed (unpaired audit intents: {len(report['unpaired_audit_intents'])})")
    for entry in root.iterdir():
        shutil.rmtree(entry) if entry.is_dir() else entry.unlink()
    print("MCP ENOSPC check passed: storage_full, unchanged bytes, no leftovers, retry")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
