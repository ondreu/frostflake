#!/usr/bin/env python3
"""Fail each named sync in pkm-mcp and check what the client is told.

Example: python3 scripts/sync_fault_mcp.py target/debug/pkm-mcp

Needs a debug build: release builds ignore PKM_TEST_FAIL_SYNC. A sync that
fails before the change is visible (the staged or new file) must fail the
write and leave every byte unchanged. A sync that fails after a rename or
link made the change visible (the directory) must return `sync_failed`,
never a plain success or a permanent rejection: the change is there but may
not survive a crash. Repeating the same batch request then reports it as
applied. Every run ends with a clean `pkm-mcp --check`.

The fault is injected in the server, not the filesystem, so this checks how
failures are reported and replayed; failures inside the kernel or a device
still need a fault-injecting block device.
"""

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from crash_mcp import (  # noqa: E402
    DAILY, DAILY_TEXT, EDITED, LINKS, MOVED_LINKS, SPILLS, SPILLS_TEXT, TASKED, Client,
    batch_request, check, edit_args, findings, move_request, setup, sha, snapshot)

NEW = "Research/New.md"
NEW_TEXT = "# New\n\nCreated by the sync test.\n"


def create_request():
    return {"batch_id": "sync-create", "reason": "sync test", "items": [{
        "item_id": "create", "path": NEW,
        "operation": {"kind": "create", "source": NEW_TEXT}}]}


def run(binary, point):
    with tempfile.TemporaryDirectory(prefix=f"pkm-sync-{point}-") as workspace:
        workspace = Path(workspace)
        vault, _state, env = setup(binary, workspace, "batch")
        before = snapshot(vault)
        injected = "note_directory" if point == "note_directory_batch" else point
        faulty = Client(binary, vault, {**env, "PKM_TEST_FAIL_SYNC": injected})
        client = None

        if point == "staged_file":
            result = faulty.tool("edit_note", edit_args(faulty))
            assert result.get("error") not in (None, "sync_failed"), result
            assert snapshot(vault) == before, point
            faulty.close()
            client = Client(binary, vault, env)
            assert "error" not in client.tool("edit_note", edit_args(client))
            assert (vault / DAILY).read_bytes() == EDITED

        elif point == "note_directory":
            result = faulty.tool("edit_note", edit_args(faulty))
            assert result.get("error") == "sync_failed", result
            # The edit is visible; a fresh read shows it.
            assert snapshot(vault) == {**before, DAILY: EDITED}, point
            faulty.close()
            client = Client(binary, vault, env)
            assert client.tool("read_note", {"path": DAILY})["revision"] == sha(EDITED)

        elif point == "note_directory_batch":
            request = batch_request(faulty)
            result = faulty.tool("apply_batch", request)
            assert result.get("error") == "sync_failed", result
            assert "same batch_id" in result.get("message", ""), result
            assert snapshot(vault) == {**before, DAILY: TASKED}, point
            faulty.close()
            report = check(binary, vault, env)
            findings(report, "pending_batch_items")
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            assert replay["items"][0]["status"] == "applied", replay
            assert replay["items"][0]["revision"] == sha(TASKED), replay

        elif point == "created_file":
            result = faulty.tool("apply_batch", create_request())
            outcome = result["items"][0]
            assert outcome["status"] == "rejected" and outcome["reason"] != "sync_failed", result
            assert snapshot(vault) == before, point
            faulty.close()
            client = Client(binary, vault, env)
            request = {**create_request(), "batch_id": "sync-create-2"}
            assert client.tool("apply_batch", request)["items"][0]["status"] == "applied"
            assert (vault / NEW).read_bytes() == NEW_TEXT.encode()

        elif point == "created_directory":
            request = create_request()
            result = faulty.tool("apply_batch", request)
            assert result.get("error") == "sync_failed", result
            assert snapshot(vault) == {**before, NEW: NEW_TEXT.encode()}, point
            faulty.close()
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            assert replay["items"][0]["status"] == "applied", replay

        elif point in ("journal_file", "journal_directory"):
            request = batch_request(faulty)
            result = faulty.tool("apply_batch", request)
            expected = "sync_failed" if point == "journal_directory" else None
            assert "error" in result and (expected is None or result["error"] == expected), result
            if point == "journal_file":
                assert result["error"] != "sync_failed", result
                assert snapshot(vault) == before, point
            faulty.close()
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            assert replay["items"][0]["status"] == "applied", replay
            assert (vault / DAILY).read_bytes() == TASKED

        elif point == "move_directories":
            request = move_request(faulty)
            result = faulty.tool("apply_batch", request)
            assert result.get("error") == "sync_failed", result
            moved = snapshot(vault)
            assert SPILLS not in moved and moved["Archive/Spill kit.md"] == SPILLS_TEXT.encode()
            assert all(moved[path] == text.encode() for path, text in LINKS.items()), moved
            faulty.close()
            client = Client(binary, vault, env)
            replay = client.tool("apply_batch", request)
            outcome = replay["items"][0]
            assert outcome["status"] == "applied" and not outcome.get("link_conflicts"), replay
            final = snapshot(vault)
            assert all(final[path] == text for path, text in MOVED_LINKS.items()), final
        else:
            raise SystemExit(f"no scenario for sync point {point}")

        client.close()
        report = check(binary, vault, env)
        assert report["clean"], report
        return point


# `note_directory_batch` fails the same sync as `note_directory`, inside a batch.
POINTS = ["staged_file", "note_directory", "note_directory_batch", "created_file",
          "created_directory", "journal_file", "journal_directory", "move_directories"]


def main(binary):
    points = sys.argv[2:] or POINTS
    for point in points:
        os.environ.pop("PKM_TEST_FAIL_SYNC", None)
        run(binary, point)
        print(f"sync point {point}: passed")
    print(f"MCP sync fault harness passed: {len(points)} scenarios")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
