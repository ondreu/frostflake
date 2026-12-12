#!/usr/bin/env python3
"""Sync two synthetic vaults through a real pkm-sync-server, as separate
processes.

Example: python3 scripts/sync_two_vaults.py target/debug

Needs `pkm-sync-server` and `pkm-sync-client` in the given directory. The
script creates a server state, a vault, two devices, and two synthetic
vaults, and checks: the first device's files arrive byte for byte (notes
with BOM, CRLF, frontmatter, and accents in names and text; a note that is
not UTF-8; an image; a PDF larger than one blob), the default exclude list
keeps Obsidian workspace files, .git, OS junk, staging and temp names on
their own devices while other hidden folders sync, edits to different
paragraphs merge on both
sides, overlapping edits pend a conflict record (no copy file) and an
attachment edited on both sides pends the same, a file over a device's
size limit stays on it and is reported, renames and deletes follow,
and an edit shows up on the other device within two seconds with a
watching client.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

DAILY = "Daily/2026-12-06.md"
DAILY_TEXT = ("﻿---\r\ntags: [daily]\r\n---\r\n# Daily\r\n\r\nPlan the pump check.\r\n"
              "\r\nCall Ana about the filters.\r\n")
RESEARCH = "Research/Résumé of pumps.md"
RESEARCH_TEXT = "# Résumé\n\nCentrifugal pumps move water. [[Daily/2026-12-06]]\n"
PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 4
# Larger than one 4 MiB blob, so it travels as two chunks.
PDF = b"%PDF-1.7\n" + bytes((i * 7) % 251 for i in range(5 * 1024 * 1024))


TYPES = ".frostflake/types.json"
NEVER_SYNC = {
    ".obsidian/workspace-mobile.json",
    ".git/HEAD",
    ".DS_Store",
    "Notes/.pkm-staging-0.tmp",
    "Notes/draft.tmp",
    "Private/secret.md",
}


def notes(vault):
    """Every regular file except the paths the shared rule keeps local."""
    found = {}
    for path in sorted(vault.rglob("*")):
        relative = path.relative_to(vault)
        if str(relative) in NEVER_SYNC or not path.is_file():
            continue
        found[str(relative)] = path.read_bytes()
    return found


def main(directory):
    server_binary = os.path.join(directory, "pkm-sync-server")
    client_binary = os.path.join(directory, "pkm-sync-client")
    with tempfile.TemporaryDirectory(prefix="pkm-sync-two-") as root:
        root = Path(root)
        state = root / "server"
        state.mkdir(mode=0o700)
        run = lambda *args: subprocess.run(args, capture_output=True, text=True,
                                           timeout=60, check=True).stdout
        server = subprocess.Popen([server_binary, str(state), "serve", "127.0.0.1:0"],
                                  stderr=subprocess.PIPE, text=True)
        port = re.search(r":(\d+)$", server.stderr.readline().strip()).group(1)
        url = f"http://127.0.0.1:{port}"
        code = run(server_binary, str(state), "setup-code").strip()

        def parse_lines(text):
            return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)

        laptop_state = root / "Laptop.sync"
        claimed = parse_lines(run(client_binary, "claim", "--state", str(laptop_state),
                                  "--server", url, "--code", code, "--name", "Laptop"))
        vault_id = claimed["vault_id"]
        key = laptop_state / "key"
        host = subprocess.Popen(
            [client_binary, "add-session", "--state", str(laptop_state), "--server", url,
             "--vault-id", vault_id, "--token-file", str(laptop_state / "token"),
             "--key-file", str(key), "--device-id", claimed["device_id"]],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        offer = {}
        for line in host.stdout:
            if "=" in line:
                k, v = line.strip().split("=", 1)
                offer[k] = v
            if "join_url" in offer and "code" in offer:
                break
        joined = parse_lines(run(client_binary, "join", offer["join_url"], offer["code"],
                                 "Desktop", "--state", str(root / "Desktop.sync")))
        host.wait(timeout=60)

        devices = {}
        for name, info, state_dir in (("Laptop", claimed, laptop_state),
                                      ("Desktop", joined, root / "Desktop.sync")):
            vault = root / name
            vault.mkdir()
            devices[name] = (vault, [client_binary, str(vault), "--state", str(state_dir),
                                     "--server", url, "--vault-id", vault_id,
                                     "--token-file", str(state_dir / "token"),
                                     "--key-file", str(state_dir / "key"),
                                     "--device", name, "--device-id", info["device_id"]])

        def sync(name):
            result = subprocess.run(devices[name][1], capture_output=True, text=True, timeout=60)
            assert result.returncode == 0, (name, result.stdout, result.stderr)
            return json.loads(result.stdout.strip().splitlines()[-1])

        laptop, desktop = devices["Laptop"][0], devices["Desktop"][0]
        try:
            # 1. The laptop's files arrive byte for byte; default excludes stay put.
            (laptop / "Daily").mkdir()
            (laptop / "Research").mkdir()
            (laptop / "Notes").mkdir()
            (laptop / ".obsidian/plugins/demo").mkdir(parents=True)
            (laptop / ".trash").mkdir()
            (laptop / ".git").mkdir()
            (laptop / ".frostflake").mkdir()
            (laptop / DAILY).write_bytes(DAILY_TEXT.encode())
            (laptop / RESEARCH).write_bytes(RESEARCH_TEXT.encode())
            (laptop / ".obsidian/app.json").write_bytes(b'{"theme":"dark"}')
            (laptop / ".obsidian/plugins/demo/main.js").write_bytes(b"plugin();\n")
            (laptop / ".trash/old.md").write_bytes(b"old note\n")
            (laptop / TYPES).write_bytes(b'{"version":1,"types":[]}')
            excluded = {
                ".obsidian/workspace-mobile.json": b'{"mobile":true}',
                ".git/HEAD": b"ref: refs/heads/main\n",
                ".DS_Store": b"junk",
                "Notes/.pkm-staging-0.tmp": b"leftover",
                "Notes/draft.tmp": b"temp",
            }
            for name, data in excluded.items():
                (laptop / name).write_bytes(data)
            (laptop / "Research/latin1.md").write_bytes(b"caf\xe9\n")
            (laptop / "Research/pump.png").write_bytes(PNG)
            (laptop / "Research/manual.pdf").write_bytes(PDF)
            assert sync("Laptop")["pushed"] == 9
            assert sync("Desktop")["pulled"] == 9
            assert notes(desktop) == notes(laptop)
            for name, data in excluded.items():
                assert (laptop / name).read_bytes() == data
                assert not (desktop / name).exists(), name
            assert (desktop / ".obsidian/app.json").read_bytes() == b'{"theme":"dark"}'
            assert (desktop / TYPES).read_bytes() == b'{"version":1,"types":[]}'

            # 1b. Vault settings sync too; an exclude hides a path and an
            # include brings back a default exclusion. Existing files stay.
            settings = {
                "sync_obsidian": False,
                "sync_obsidian_plugins": True,
                "sync_trash": False,
                "exclude": ["Private/"],
                "include": [],
            }
            settings_bytes = json.dumps(settings).encode()
            (laptop / ".frostflake/sync.json").write_bytes(settings_bytes)
            (laptop / "Private").mkdir()
            (laptop / "Private/secret.md").write_bytes(b"private\n")
            sync("Laptop")
            sync("Desktop")  # the new rule takes effect on the next round
            assert (desktop / ".frostflake/sync.json").read_bytes() == settings_bytes
            assert not (desktop / "Private").exists()
            assert (desktop / "Research/latin1.md").exists()
            assert (desktop / ".obsidian/plugins/demo/main.js").read_bytes() == b"plugin();\n"

            # 2. Edits to different paragraphs merge on both devices.
            (laptop / DAILY).write_bytes(DAILY_TEXT.replace("pump", "valve").encode())
            (desktop / DAILY).write_bytes(DAILY_TEXT.replace("Ana", "Ana Novák").encode())
            sync("Laptop")
            report = sync("Desktop")
            assert report["merged"] == [DAILY], report
            sync("Laptop")
            merged = DAILY_TEXT.replace("pump", "valve").replace("Ana", "Ana Novák").encode()
            assert (laptop / DAILY).read_bytes() == (desktop / DAILY).read_bytes() == merged

            # 3. Overlapping edits pend a record: one file, shown side is the
            # accepted one, and the other side stays in history (no copy).
            (laptop / DAILY).write_bytes(merged.replace(b"valve", b"seal"))
            (desktop / DAILY).write_bytes(merged.replace(b"valve", b"gasket"))
            sync("Laptop")
            report = sync("Desktop")
            assert len(report["conflicts"]) == 1, report
            copy = report["conflicts"][0][0]
            assert copy == DAILY, report
            sync("Laptop")
            assert notes(laptop) == notes(desktop)
            assert (laptop / DAILY).read_bytes() == merged.replace(b"valve", b"seal")
            assert not any("(conflict" in name for name in notes(laptop)), notes(laptop)

            # 3b. An attachment edited on both devices is never merged.
            (laptop / "Research/pump.png").write_bytes(PNG + b"laptop")
            (desktop / "Research/pump.png").write_bytes(PNG + b"desktop")
            sync("Laptop")
            report = sync("Desktop")
            assert len(report["conflicts"]) == 1 and not report["merged"], report
            png_copy = report["conflicts"][0][0]
            assert png_copy == "Research/pump.png", report
            sync("Laptop")
            assert notes(laptop) == notes(desktop)
            assert (laptop / "Research/pump.png").read_bytes() == PNG + b"laptop"
            assert not any("(conflict" in name for name in notes(laptop)), notes(laptop)

            # 3c. Files over a device's size limit stay on that device and
            # are reported; downloads are not limited.
            big = bytes(range(256)) * (7 * 4096)  # 7 MiB
            (desktop / "Research/recording.wav").write_bytes(big)
            limited = devices["Desktop"][1] + ["--max-file-mb", "6"]
            result = subprocess.run(limited, capture_output=True, text=True, timeout=60)
            report = json.loads(result.stdout.strip().splitlines()[-1])
            assert report["skipped"] == ["Research/recording.wav"], report
            assert report["pushed"] == 0, report
            sync("Laptop")
            assert not (laptop / "Research/recording.wav").exists()
            (desktop / "Research/recording.wav").unlink()

            # 4. A rename on one device and a delete on the other follow.
            (laptop / "Archive").mkdir()
            os.rename(laptop / RESEARCH, laptop / "Archive/Résumé of pumps.md")
            assert sync("Laptop")["pushed"] == 1
            sync("Desktop")
            assert (desktop / "Archive/Résumé of pumps.md").read_bytes() == RESEARCH_TEXT.encode()
            assert not (desktop / RESEARCH).exists()
            sync("Laptop")
            assert notes(laptop) == notes(desktop)

            # 5. Latency: a watching desktop shows a laptop edit within 2 s.
            watcher = subprocess.Popen(devices["Desktop"][1] + ["--watch", "0.25"],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                time.sleep(1)
                edited = (laptop / DAILY).read_bytes() + b"Latency check.\r\n"
                (laptop / DAILY).write_bytes(edited)
                started = time.monotonic()
                sync("Laptop")
                while (desktop / DAILY).read_bytes() != edited:
                    assert time.monotonic() - started < 2, "edit did not arrive within 2 s"
                    time.sleep(0.05)
                latency = time.monotonic() - started
            finally:
                watcher.terminate()
                watcher.wait(timeout=30)

            # No staging leftovers in either vault.
            for vault in (laptop, desktop):
                leftovers = [p for p in vault.rglob(".pkm-staging*")
                             if p.relative_to(vault).as_posix() != "Notes/.pkm-staging-0.tmp"]
                assert not leftovers, leftovers
        finally:
            server.terminate()
            server.wait(timeout=30)
    print(f"Two-vault sync passed: bytes, attachments, hidden folders and settings, "
          f"exclude and include rules, merge, pending-conflict records for a note and an "
          f"attachment, rename, delete, latency {latency:.2f} s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
