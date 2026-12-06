#!/usr/bin/env python3
"""Sync two synthetic vaults through a real pkm-sync-server, as separate
processes.

Example: python3 scripts/sync_two_vaults.py target/debug

Needs `pkm-sync-server` and `pkm-sync-client` in the given directory. The
script creates a server state, a vault, two devices, and two synthetic
vaults, and checks: the first device's files arrive byte for byte (notes
with BOM, CRLF, frontmatter, and accents in names and text; a note that is
not UTF-8; an image; a PDF larger than one blob), hidden folders stay
untouched and are not copied, edits to different paragraphs merge on both
sides, overlapping edits keep a conflict copy, an attachment edited on both
sides keeps a conflict copy instead of merging, a file over a device's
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


def notes(vault):
    """Every synced file: regular files outside hidden folders."""
    found = {}
    for path in sorted(vault.rglob("*")):
        relative = path.relative_to(vault)
        if any(part.startswith(".") for part in relative.parts) or not path.is_file():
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
        vault_id = run(server_binary, str(state), "create-vault").strip()
        key = root / "vault.key"
        run(client_binary, "new-key", str(key))
        server = subprocess.Popen([server_binary, str(state), "serve", "127.0.0.1:0"],
                                  stderr=subprocess.PIPE, text=True)
        port = re.search(r":(\d+)$", server.stderr.readline().strip()).group(1)
        url = f"http://127.0.0.1:{port}"

        devices = {}
        for name in ("Laptop", "Desktop"):
            out = run(server_binary, str(state), "add-device", vault_id, name)
            token = root / f"{name}.token"
            token.write_text(re.search(r"^token (\w+)$", out, re.M).group(1))
            token.chmod(0o600)
            vault = root / name
            vault.mkdir()
            devices[name] = (vault, [client_binary, str(vault), "--state", str(root / f"{name}.sync"),
                                     "--server", url, "--vault-id", vault_id,
                                     "--token-file", str(token), "--key-file", str(key),
                                     "--device", name])

        def sync(name):
            result = subprocess.run(devices[name][1], capture_output=True, text=True, timeout=60)
            assert result.returncode == 0, (name, result.stdout, result.stderr)
            return json.loads(result.stdout.strip().splitlines()[-1])

        laptop, desktop = devices["Laptop"][0], devices["Desktop"][0]
        try:
            # 1. The laptop's files arrive byte for byte; hidden ones stay put.
            (laptop / "Daily").mkdir()
            (laptop / "Research").mkdir()
            (laptop / ".obsidian").mkdir()
            (laptop / DAILY).write_bytes(DAILY_TEXT.encode())
            (laptop / RESEARCH).write_bytes(RESEARCH_TEXT.encode())
            (laptop / ".obsidian/workspace.md").write_bytes(b"hidden")
            (laptop / "Research/latin1.md").write_bytes(b"caf\xe9\n")
            (laptop / "Research/pump.png").write_bytes(PNG)
            (laptop / "Research/manual.pdf").write_bytes(PDF)
            assert sync("Laptop")["pushed"] == 5
            assert sync("Desktop")["pulled"] == 5
            assert notes(desktop) == notes(laptop) == {
                DAILY: DAILY_TEXT.encode(), RESEARCH: RESEARCH_TEXT.encode(),
                "Research/latin1.md": b"caf\xe9\n", "Research/pump.png": PNG,
                "Research/manual.pdf": PDF}
            assert (laptop / ".obsidian/workspace.md").read_bytes() == b"hidden"
            assert not (desktop / ".obsidian").exists()

            # 2. Edits to different paragraphs merge on both devices.
            (laptop / DAILY).write_bytes(DAILY_TEXT.replace("pump", "valve").encode())
            (desktop / DAILY).write_bytes(DAILY_TEXT.replace("Ana", "Ana Novák").encode())
            sync("Laptop")
            report = sync("Desktop")
            assert report["merged"] == [DAILY], report
            sync("Laptop")
            merged = DAILY_TEXT.replace("pump", "valve").replace("Ana", "Ana Novák").encode()
            assert (laptop / DAILY).read_bytes() == (desktop / DAILY).read_bytes() == merged

            # 3. Overlapping edits keep a conflict copy everywhere.
            (laptop / DAILY).write_bytes(merged.replace(b"valve", b"seal"))
            (desktop / DAILY).write_bytes(merged.replace(b"valve", b"gasket"))
            sync("Laptop")
            report = sync("Desktop")
            assert len(report["conflicts"]) == 1, report
            copy = report["conflicts"][0][0]
            sync("Laptop")
            assert notes(laptop) == notes(desktop)
            assert (laptop / DAILY).read_bytes() == merged.replace(b"valve", b"seal")
            assert (laptop / copy).read_bytes() == merged.replace(b"valve", b"gasket")

            # 3b. An attachment edited on both devices is never merged.
            (laptop / "Research/pump.png").write_bytes(PNG + b"laptop")
            (desktop / "Research/pump.png").write_bytes(PNG + b"desktop")
            sync("Laptop")
            report = sync("Desktop")
            assert len(report["conflicts"]) == 1 and not report["merged"], report
            png_copy = report["conflicts"][0][0]
            sync("Laptop")
            assert notes(laptop) == notes(desktop)
            assert (laptop / "Research/pump.png").read_bytes() == PNG + b"laptop"
            assert (laptop / png_copy).read_bytes() == PNG + b"desktop"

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
            os.remove(desktop / copy)
            sync("Desktop")
            sync("Laptop")
            assert not (laptop / copy).exists()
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
                leftovers = [p for p in vault.rglob(".pkm-staging*")]
                assert not leftovers, leftovers
        finally:
            server.terminate()
            server.wait(timeout=30)
    print(f"Two-vault sync passed: bytes, attachments, hidden files untouched, merge, "
          f"conflict copies for a note and an attachment, rename, "
          f"delete, latency {latency:.2f} s")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
