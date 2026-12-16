#!/usr/bin/env python3
"""Before/after probe for the desktop_sync.mjs step 5b pending-conflict race.

Uses real pkm-sync-server / pkm-sync-client processes and synthetic vaults,
with no desktop window: two devices share one Daily note. The scenario is
step 5b's second overlapping edit, reduced to the publish ordering that
matters:

  old   - the device that edits first also syncs first (the desktop app's
          background sync winning the race in the shipped harness);
  fixed - the first device withholds its sync until the other device has
          published (the server-down ordering step 5 already uses).

The assertion is the harness assertion: the desktop must see exactly one
pending conflict at the Daily note. Run with --mode old to reproduce the
timeout's cause (RED), --mode fixed to prove the deterministic ordering
(GREEN). Secrets are never printed: only counts, paths and verdicts.
"""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

DAILY = "Daily/2026-12-05.md"
BASE = "# Daily\n\nDraft the outline today\n"
TONIGHT = BASE.replace("today", "tonight")
MORNING = BASE.replace("today", "this morning")


def parse_lines(text):
    return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)


def one_run(binaries, mode):
    server_binary = os.path.join(binaries, "pkm-sync-server")
    client_binary = os.path.join(binaries, "pkm-sync-client")
    with tempfile.TemporaryDirectory(prefix="pkm-step5b-race-") as root:
        root = Path(root)
        state = root / "server"
        state.mkdir(mode=0o700)
        run = lambda *args: subprocess.run(args, capture_output=True, text=True,
                                           timeout=60, check=True).stdout
        server = subprocess.Popen([server_binary, str(state), "serve", "127.0.0.1:0"],
                                  stderr=subprocess.PIPE, text=True)
        try:
            port = re.search(r":(\d+)$", server.stderr.readline().strip()).group(1)
            url = f"http://127.0.0.1:{port}"
            code = run(server_binary, str(state), "setup-code").strip()
            laptop_state = root / "Laptop.sync"
            claimed = parse_lines(run(client_binary, "claim", "--state", str(laptop_state),
                "--server", url, "--code", code, "--name", "Laptop"))
            vault_id = claimed["vault_id"]
            key = laptop_state / "key"
            host = subprocess.Popen([client_binary, "add-session", "--state", str(laptop_state),
                "--server", url, "--vault-id", vault_id, "--token-file", str(laptop_state / "token"),
                "--key-file", str(key), "--device-id", claimed["device_id"]],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            offer = {}
            for line in host.stdout:
                if "=" in line:
                    name, value = line.strip().split("=", 1)
                    offer[name] = value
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
                    "--token-file", str(state_dir / "token"), "--key-file", str(state_dir / "key"),
                    "--device", name, "--device-id", info["device_id"]])

            def sync(name):
                result = subprocess.run(devices[name][1], capture_output=True, text=True, timeout=60)
                assert result.returncode == 0, (name, result.stdout, result.stderr)
                return json.loads(result.stdout.strip().splitlines()[-1])

            laptop, desktop = devices["Laptop"][0], devices["Desktop"][0]
            (laptop / DAILY).parent.mkdir(parents=True, exist_ok=True)
            (laptop / DAILY).write_text(BASE)
            sync("Laptop")
            sync("Desktop")

            # Step 5b: desktop edits to "tonight", laptop edits to "this morning".
            (desktop / DAILY).write_text(TONIGHT)
            if mode == "old":
                # The desktop's background sync lands before the laptop pushes.
                sync("Desktop")
            (laptop / DAILY).write_text(MORNING)
            laptop_report = sync("Laptop")
            desktop_report = sync("Desktop")
            conflicts = desktop_report.get("conflicts", [])
            settled = (desktop / DAILY).read_text() == MORNING
            return {
                "mode": mode,
                "desktop_conflicts": len(conflicts),
                "desktop_conflict_paths": [item[0] for item in conflicts],
                "desktop_note_is_incoming": settled,
                "laptop_pushed": laptop_report.get("pushed", 0),
                "laptop_conflicts": len(laptop_report.get("conflicts", [])),
                "ok": len(conflicts) == 1 and conflicts[0][0] == DAILY and settled,
            }
        finally:
            server.terminate()
            server.wait(timeout=10)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("binaries", help="directory holding pkm-sync-server and pkm-sync-client")
    parser.add_argument("--mode", choices=["old", "fixed"], required=True)
    parser.add_argument("--runs", type=int, default=10)
    args = parser.parse_args()
    assert args.runs > 0
    failed = 0
    for number in range(1, args.runs + 1):
        result = one_run(args.binaries, args.mode)
        result["run"] = number
        print(json.dumps(result), flush=True)
        if not result["ok"]:
            failed += 1
    print(json.dumps({"mode": args.mode, "runs": args.runs,
                      "passed": args.runs - failed, "failed": failed}), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
