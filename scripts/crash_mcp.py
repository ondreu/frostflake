#!/usr/bin/env python3
"""Abort pkm-mcp at each named crash point and check what it leaves behind.

Example: python3 scripts/crash_mcp.py target/debug/pkm-mcp

Needs a debug build: release builds ignore PKM_TEST_CRASH_AT. For every
point, a fresh synthetic vault and private state are created; one write is
started over stdio and the process aborts at the point, as with `kill -9`.
The script then checks that every note holds either its old or its new
bytes, runs `pkm-mcp VAULT --check`, restarts the server, finishes the write
the way a client would (replaying the batch, or reviewing the recovery
record), and checks the final bytes and state. Process aborts are not power
loss: page-cache data survives them, so this checks ordering and replay, not
durability.
"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

DAILY = "Daily.md"
DAILY_TEXT = "﻿# Daily\r\n\r\nPlan the pump check.\r\n"
SPILLS = "Research/Spills.md"
SPILLS_TEXT = "# Spills\n\nKit list.\n"
LINKS = {
    "Daily/Today.md": "See [[Spills]] and [[Spills#Kit|the kit]].\n",
    "Procedures/Kit.md": "Back to [spills](../Research/Spills.md).\n",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Client:
    def __init__(self, binary, vault, env, writable=True):
        args = [binary, str(vault)] + ([] if writable else ["--read-only"])
        self.process = subprocess.Popen(
            args, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True)
        self.next_id = 1
        self.call("initialize", {"protocolVersion": "2025-11-25", "capabilities": {},
                                 "clientInfo": {"name": "crash-harness", "version": "0.1.0"}})
        self.send({"method": "notifications/initialized"})

    def send(self, message):
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        self.process.stdin.flush()

    def call(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        self.send({"id": request_id, "method": method, "params": params})
        line = self.process.stdout.readline()
        if not line:
            return None
        response = json.loads(line)
        assert "result" in response, response
        return response["result"]

    def tool(self, name, arguments):
        result = self.call("tools/call", {"name": name, "arguments": arguments})
        return None if result is None else result["structuredContent"]

    def aborted(self, name, arguments):
        """Calls a tool that must abort the process before answering."""
        try:
            result = self.tool(name, arguments)
        except BrokenPipeError:
            result = None
        assert result is None, f"{name} answered instead of aborting: {result}"
        code = self.process.wait(timeout=30)
        stderr = self.process.stderr.read()
        assert code != 0 and "aborting at crash point" in stderr, (code, stderr)

    def close(self):
        self.process.stdin.close()
        self.process.wait(timeout=30)


_agent_data = tempfile.TemporaryDirectory(prefix="pkm-agent-data-")


def agent_data():
    """A new place for this computer's list of agents: not in the user's own data folder."""
    return tempfile.mkdtemp(dir=_agent_data.name)


def introduce(binary, vault, env, client=None):
    """The client's card is written now, so a fault later hits the edit and not the card."""
    client = (client or Client)(binary, vault, env)
    client.tool("list_notes", {})
    client.close()
    assert len(list((vault / ".frostflake/agents").glob("*.json"))) == 1


def check(binary, vault, env):
    result = subprocess.run([binary, str(vault), "--check"], env=env,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode in (0, 3), result
    report = json.loads(result.stdout)
    assert report["clean"] == (result.returncode == 0), report
    return report


def findings(report, *expected):
    """Asserts that exactly the listed categories have entries."""
    keys = [key for key, value in report.items() if key != "clean" and value]
    assert sorted(keys) == sorted(expected), report


def snapshot(vault):
    return {str(path.relative_to(vault)): path.read_bytes()
            for path in sorted(vault.rglob("*")) if path.is_file()}


def setup(binary, workspace, mode):
    vault = workspace / "vault"
    state = workspace / "state"
    (vault / "Research").mkdir(parents=True)
    (vault / "Daily").mkdir()
    (vault / "Procedures").mkdir()
    (vault / "Archive").mkdir()
    state.mkdir(mode=0o700)
    (vault / DAILY).write_bytes(DAILY_TEXT.encode())
    (vault / SPILLS).write_bytes(SPILLS_TEXT.encode())
    for path, text in LINKS.items():
        (vault / path).write_bytes(text.encode())
    env = {**os.environ, "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25", "XDG_DATA_HOME": agent_data(),
           "PKM_AUDIT_LOG": str(workspace / "audit.jsonl")}
    env.pop("PKM_TEST_CRASH_AT", None)
    env["PKM_TEST_RECOVERY_STATE" if mode == "recovery" else "PKM_BATCH_STATE"] = str(state)
    introduce(binary, vault, env)
    return vault, state, env


def edit_args(client):
    note = client.tool("read_note", {"path": DAILY})
    start = DAILY_TEXT.encode().index(b"pump")
    return {"path": DAILY, "expected_revision": note["revision"],
            "start_byte": start, "end_byte": start + 4, "replacement": "valve",
            "reason": "crash test"}


EDITED = DAILY_TEXT.replace("pump", "valve").encode()


def batch_request(client):
    note = client.tool("read_note", {"path": DAILY})
    return {"batch_id": "crash-batch", "reason": "crash test", "items": [{
        "item_id": "task", "path": DAILY, "operation": {
            "kind": "append_task", "expected_revision": note["revision"],
            "line": "- [ ] Check the valve"}}]}


TASKED = DAILY_TEXT.encode() + b"- [ ] Check the valve\r\n"


def move_request(client):
    note = client.tool("read_note", {"path": SPILLS})
    move = {"kind": "move", "expected_revision": note["revision"],
            "new_path": "Archive/Spill kit.md", "link_updates": []}
    request = {"batch_id": "crash-move", "reason": "crash test",
               "items": [{"item_id": "move", "path": SPILLS, "operation": move}]}
    preview = client.tool("preview_batch", request)
    move["link_updates"] = preview["items"][0]["link_updates"]
    assert len(move["link_updates"]) == 3, preview
    return request


MOVED_LINKS = {
    "Daily/Today.md": b"See [[Spill kit]] and [[Spill kit#Kit|the kit]].\n",
    "Procedures/Kit.md": b"Back to [spills](../Archive/Spill%20kit.md).\n",
}


def unpaired(report, count, kind):
    intents = report["unpaired_audit_intents"]
    assert len(intents) == count and all(i["kind"] == kind for i in intents), report


def run(binary, point):
    with tempfile.TemporaryDirectory(prefix=f"pkm-crash-{point}-") as workspace:
        workspace = Path(workspace)
        mode = "recovery" if point.startswith("recovery") else "batch"
        vault, state, env = setup(binary, workspace, mode)
        before = snapshot(vault)
        crash = {**env, "PKM_TEST_CRASH_AT": point}
        client = Client(binary, vault, crash)

        if point in ("staged", "audit_intent", "audit_written"):
            client.aborted("edit_note", edit_args(client))
            after = snapshot(vault)
            expected = EDITED if point == "audit_written" else DAILY_TEXT.encode()
            assert after == {**before, DAILY: expected}, point
            report = check(binary, vault, env)
            findings(report, "unpaired_audit_intents")
            unpaired(report, 1, "edit")
            # The client reads the note again and finishes the edit.
            client = Client(binary, vault, env)
            if point != "audit_written":
                result = client.tool("edit_note", edit_args(client))
                assert "error" not in result, result
            assert (vault / DAILY).read_bytes() == EDITED
            client.close()

        elif point in ("batch_pending", "batch_applied"):
            request = batch_request(client)
            client.aborted("apply_batch", request)
            expected = TASKED if point == "batch_applied" else DAILY_TEXT.encode()
            assert snapshot(vault) == {**before, DAILY: expected}, point
            report = check(binary, vault, env)
            # The journal entry is written before the audit intent and the
            # result after it, so neither point leaves an unpaired intent.
            findings(report, "pending_batch_items")
            assert len(report["pending_batch_items"]) == 1, report
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            assert replay["items"][0]["status"] == "applied", replay
            assert replay["items"][0]["revision"] == sha(TASKED), replay
            again = client.tool("apply_batch", request)
            assert again == replay, (again, replay)
            client.close()
            assert snapshot(vault) == {**before, DAILY: TASKED}
            report = check(binary, vault, env)
            findings(report)
            assert report["clean"], report

        elif point == "recovery_prepared":
            client.aborted("edit_note", edit_args(client))
            assert snapshot(vault) == before
            report = check(binary, vault, env)
            findings(report, "recovery_needing_review", "unpaired_audit_intents")
            record = report["recovery_needing_review"][0]
            client = Client(binary, vault, env)
            blocked = client.tool("edit_note", edit_args(client))
            assert blocked.pop("message", ""), blocked
            assert blocked == {"error": "recovery_required", "recovery_id": record}, blocked
            review = client.tool("read_recovery", {"id": record})
            assert review["status"] == "prepared", review
            assert review["proposed"]["source"].encode() == EDITED, review
            # Acknowledging a prepared record abandons its proposal.
            client.tool("acknowledge_recovery",
                        {"id": record, "review_revision": review["review_revision"]})
            assert snapshot(vault) == before
            result = client.tool("edit_note", edit_args(client))
            assert "error" not in result, result
            client.close()
            assert (vault / DAILY).read_bytes() == EDITED
            findings(check(binary, vault, env), "unpaired_audit_intents")

        elif point == "recovery_exchanged":
            client.aborted("edit_note", edit_args(client))
            assert snapshot(vault) == {**before, DAILY: EDITED}
            report = check(binary, vault, env)
            # The exchange is complete, so the record reads as applied.
            findings(report, "unpaired_audit_intents")
            client = Client(binary, vault, env)
            note = client.tool("read_note", {"path": DAILY})
            end = len(EDITED)
            result = client.tool("edit_note", {
                "path": DAILY, "expected_revision": note["revision"],
                "start_byte": end, "end_byte": end, "replacement": "Done.\r\n"})
            assert "error" not in result, result
            records = client.tool("list_recoveries", {})["records"]
            assert len(records) == 2 and all(r["status"] == "applied" for r in records), records
            client.close()
            findings(check(binary, vault, env), "unpaired_audit_intents")

        elif point in ("move_renamed", "move_link_updated"):
            request = move_request(client)
            client.aborted("apply_batch", request)
            moved = snapshot(vault)
            assert SPILLS not in moved and moved["Archive/Spill kit.md"] == SPILLS_TEXT.encode()
            for path, text in LINKS.items():
                assert moved[path] in (text.encode(), MOVED_LINKS[path]), (path, moved[path])
            if point == "move_renamed":
                assert all(moved[path] == text.encode() for path, text in LINKS.items())
            else:
                assert sum(moved[path] == MOVED_LINKS[path] for path in LINKS) == 1, moved
            report = check(binary, vault, env)
            # Each step is audited as a whole before the next starts.
            findings(report, "pending_batch_items")
            assert sorted(report["pending_batch_items"][0]["link_notes"]) == sorted(LINKS), report
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            outcome = replay["items"][0]
            assert outcome["status"] == "applied" and not outcome.get("link_conflicts"), replay
            client.close()
            final = snapshot(vault)
            for path, text in MOVED_LINKS.items():
                assert final[path] == text, (path, final[path])
            assert final[DAILY] == DAILY_TEXT.encode()
            assert check(binary, vault, env)["clean"]
        else:
            raise SystemExit(f"no scenario for crash point {point}")
        return point


def main(binary):
    points = sys.argv[2:] or ["staged", "audit_intent", "audit_written", "batch_pending",
                              "batch_applied", "recovery_prepared", "recovery_exchanged",
                              "move_renamed", "move_link_updated"]
    for point in points:
        run(binary, point)
        print(f"crash point {point}: passed")
    print(f"MCP crash harness passed: {len(points)} crash points")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
