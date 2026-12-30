#!/usr/bin/env python3
"""Cut the power under pkm-mcp, the sync server, and the sync client, and
check what survives.

Example (as root, on a machine with device-mapper):
    python3 scripts/power_cut.py target/debug --cut flakey --rounds 20
Example (anywhere; process kills only, which checks the harness itself):
    python3 scripts/power_cut.py target/debug --cut kill --rounds 3

Needs `pkm-mcp`, `pkm-sync-server`, and `pkm-sync-client` in the given
directory. With `--cut flakey`, the data under test lives on ext4 on a
dm-flakey device over a loop file. At a random moment while writes run, the
device switches to dropping every write (as if power failed: nothing that
was not flushed reaches the disk, and the page cache is lost), the
processes are killed, the file system is unmounted, the device is switched
back, and the file system is mounted again (journal replay), checked with
`e2fsck -fn`, and the scenario's invariants are checked. Binaries never live
on the device. `--cut kill` only kills the processes: page-cache data
survives, so it checks ordering and the harness, not durability.

Scenarios (`--scenario`, default all):
  vault   pkm-mcp appends tasks to a note through `apply_batch`. Every
          acknowledged batch survives, the note holds a whole prefix of the
          tasks, other files keep their bytes, `--check` runs, and resending
          the last batch with the same id finishes it without a duplicate.
  server  The sync server's state is on the device; two clients append to
          their own notes and sync. SQLite passes `integrity_check`, every
          stored version's blobs exist, no client sees the server rewound
          (acknowledged pushes survived), and both vaults converge to every
          line written, with no duplicates and no conflict copies.
  client  One client's vault and sync state are on the device; it appends
          lines (each saved durably, as an editor would) and syncs. After
          the cut, the note holds every durably saved line, the client syncs
          without errors, and the other device converges to the same bytes.

The script prints one line per round and a summary; findings that are not
failures (such as `--check` reports) are printed too. It never reboots,
suspends, or touches any device but the loop file it creates.
"""

import argparse
import json
import os
import random
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from crash_mcp import Client, DAILY, DAILY_TEXT  # noqa: E402

UNTOUCHED = {
    ".obsidian/workspace.json": b'{"main": {}}\n',
    "Research/latin1.md": b"caf\xe9\n",
    "Research/pump.png": b"\x89PNG\r\n\x1a\n",
    "Research/Spills.md": "# Spills\n\nKit list.\n".encode(),
}


def run(*args, check=True, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, timeout=120,
                          check=check, **kwargs)


def fsync_directory(path):
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def save_durably(path, data):
    """Writes like a careful editor: temporary file, fsync, rename, fsync."""
    temporary = path.with_name(f".{path.name}.tmp")
    with open(temporary, "wb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)
    fsync_directory(path.parent)


# ----- Disks -----

class KillDisk:
    """No device: a directory, and a cut only kills processes."""

    name = "kill"

    def __init__(self, work, label=""):
        self.mount = work / "disk"
        self.mount.mkdir()

    def cut(self):
        pass

    def restore(self):
        pass

    def close(self):
        pass


class FlakeyDisk:
    """ext4 on dm-flakey on a loop file."""

    name = "flakey"

    def __init__(self, work, size_mb=256, label=""):
        if os.geteuid() != 0:
            raise SystemExit("--cut flakey needs root (losetup, dmsetup, mount)")
        self.image = work / "disk.img"
        with open(self.image, "wb") as image:
            image.truncate(size_mb << 20)
        self.loop = run("losetup", "--find", "--show", str(self.image)).stdout.strip()
        self.sectors = int(run("blockdev", "--getsz", self.loop).stdout)
        self.dm = f"pkm-power-cut-{os.getpid()}{label}"
        self.device = f"/dev/mapper/{self.dm}"
        run("dmsetup", "create", self.dm, "--table", self.table(up=True))
        run("mkfs.ext4", "-q", "-F", self.device)
        self.mount = work / "disk"
        self.mount.mkdir()
        run("mount", self.device, str(self.mount))

    def table(self, up):
        if up:
            return f"0 {self.sectors} linear {self.loop} 0"
        # Up for 0 s, down for 180 s, dropping every write meanwhile.
        return f"0 {self.sectors} flakey {self.loop} 0 0 180 1 drop_writes"

    def load(self, up):
        run("dmsetup", "suspend", "--nolockfs", self.dm)
        run("dmsetup", "load", self.dm, "--table", self.table(up))
        run("dmsetup", "resume", self.dm)

    def cut(self):
        self.load(up=False)

    def restore(self):
        """After the processes are gone: unmount, so the page cache goes,
        switch writes back on, replay the journal, and check the file
        system."""
        for _ in range(50):
            if run("umount", str(self.mount), check=False).returncode == 0:
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("the file system stayed busy after the cut")
        self.load(up=True)
        run("mount", self.device, str(self.mount))
        run("umount", str(self.mount))
        fsck = run("e2fsck", "-fn", self.device, check=False)
        assert fsck.returncode == 0, f"e2fsck after the cut:\n{fsck.stdout}{fsck.stderr}"
        run("mount", self.device, str(self.mount))

    def close(self):
        """Removes the mount, the device, and the loop; raises if any stays,
        so later rounds do not run on top of it."""
        for _ in range(50):
            mounted = run("findmnt", "--noheadings", str(self.mount), check=False)
            if not mounted.stdout.strip():
                break
            run("umount", str(self.mount), check=False)
            time.sleep(0.2)
        run("udevadm", "settle", check=False)
        for _ in range(50):
            if run("dmsetup", "info", self.dm, check=False).returncode != 0:
                break
            run("dmsetup", "remove", "--retry", self.dm, check=False)
            time.sleep(0.2)
        else:
            raise RuntimeError(f"could not remove {self.dm}; remove it by hand")
        run("losetup", "-d", self.loop, check=False)


# ----- Helpers -----

class Workload:
    """Runs `step(k)` for k = 1, 2, ... on a thread until stopped or until
    a step returns False."""

    def __init__(self, step):
        self.step = step
        self.stop = threading.Event()
        self.error = None
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def loop(self):
        k = 0
        try:
            while not self.stop.is_set():
                k += 1
                if self.step(k) is False:
                    return
        except Exception as error:  # noqa: BLE001 - the cut breaks pipes
            if not self.stop.is_set():
                self.error = error

    def halt(self):
        self.stop.set()
        self.thread.join(timeout=60)
        assert not self.thread.is_alive(), "the workload did not stop"


def kill(process):
    if process is not None and process.poll() is None:
        process.send_signal(signal.SIGKILL)
        process.wait(timeout=30)


def cut_after(disk, delay, processes, workloads, before=lambda: None):
    """Cuts the power after `delay`. `before` runs just before the cut and
    returns what was durable then: writes acknowledged while the cut is
    being made (dmsetup takes a moment) may be lost, as in a real outage."""
    time.sleep(delay)
    durable = before()
    disk.cut()
    for workload in workloads:
        workload.stop.set()
    for process in processes():
        kill(process)
    for workload in workloads:
        workload.halt()
    disk.restore()
    return durable


class SyncServer:
    def __init__(self, binary, state):
        self.process = subprocess.Popen([binary, str(state), "serve", "127.0.0.1:0"],
                                        stderr=subprocess.PIPE, text=True)
        line = self.process.stderr.readline().strip()
        match = re.search(r":(\d+)$", line)
        assert match, f"the sync server did not start: {line}"
        self.url = f"http://127.0.0.1:{match.group(1)}"
        threading.Thread(target=self.process.stderr.read, daemon=True).start()


class SyncWorld:
    """A server state, a vault id, a key, and devices."""

    def __init__(self, build, work, server_state):
        self.server_binary = str(build / "pkm-sync-server")
        self.client_binary = str(build / "pkm-sync-client")
        self.work = work
        self.state = server_state
        self.state.mkdir(mode=0o700)
        self.vault_id = None
        self.key = None
        self.server = None
        self.current = {}
        self.claimed = None

    def start(self):
        self.server = SyncServer(self.server_binary, self.state)

    def device(self, name, vault, sync_state):
        def parse_lines(text):
            return dict(line.split("=", 1) for line in text.strip().splitlines() if "=" in line)

        if self.claimed is None:
            code = run(self.server_binary, str(self.state), "setup-code").stdout.strip()
            claimed = parse_lines(run(self.client_binary, "claim", "--state", str(sync_state),
                                      "--server", self.server.url, "--code", code,
                                      "--name", name).stdout)
            self.vault_id = claimed["vault_id"]
            self.key = Path(sync_state) / "key"
            self.claimed = (claimed, sync_state)
            info = claimed
        else:
            claimed, host_state = self.claimed
            host = subprocess.Popen(
                [self.client_binary, "add-session", "--state", str(host_state),
                 "--server", self.server.url, "--vault-id", self.vault_id,
                 "--token-file", str(Path(host_state) / "token"),
                 "--key-file", str(Path(host_state) / "key"),
                 "--device-id", claimed["device_id"]],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            offer = {}
            for line in host.stdout:
                if "=" in line:
                    k, v = line.strip().split("=", 1)
                    offer[k] = v
                if "join_url" in offer and "code" in offer:
                    break
            info = parse_lines(run(self.client_binary, "join", offer["join_url"], offer["code"],
                                   name, "--state", str(sync_state)).stdout)
            host.wait(timeout=60)
        token = Path(sync_state) / "token"
        vault.mkdir(parents=True, exist_ok=True)
        return lambda: [self.client_binary, str(vault), "--state", str(sync_state),
                        "--server", self.server.url, "--vault-id", self.vault_id,
                        "--token-file", str(token), "--key-file", str(self.key),
                        "--device", name, "--device-id", info["device_id"]]

    def sync(self, name, command):
        """One client run; returns its report, or None if it failed."""
        process = subprocess.Popen(command(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True)
        self.current[name] = process
        out, err = process.communicate(timeout=120)
        self.current.pop(name, None)
        if process.returncode != 0:
            return None
        return json.loads(out.strip().splitlines()[-1])

    def converge(self, devices, rounds=8):
        """Syncs every device until a full pass changes nothing."""
        reports = []
        for _ in range(rounds):
            quiet = True
            for name, command in devices.items():
                report = self.sync(name, command)
                assert report is not None and "error" not in report, (name, report)
                reports.append(report)
                if report["pulled"] or report["pushed"] or not report["converged"]:
                    quiet = False
            if quiet:
                return reports
        raise AssertionError(f"no convergence after {rounds} passes: {reports[-4:]}")


def notes(vault):
    found = {}
    for path in sorted(vault.rglob("*.md")):
        relative = path.relative_to(vault)
        if any(part.startswith(".") for part in relative.parts):
            continue
        found[str(relative)] = path.read_bytes()
    return found


def lines_of(prefix, count):
    return "".join(f"{prefix} {i}\n" for i in range(1, count + 1)).encode()


# ----- Scenarios -----

def scenario_vault(build, disk, work, rng):
    binary = str(build / "pkm-mcp")
    vault = disk.mount / "vault"
    state = disk.mount / "batch-state"
    (vault / ".obsidian").mkdir(parents=True)
    (vault / "Research").mkdir()
    state.mkdir(mode=0o700)
    save_durably(vault / DAILY, DAILY_TEXT.encode())
    for path, data in UNTOUCHED.items():
        save_durably(vault / path, data)
    fsync_directory(vault)
    fsync_directory(disk.mount)
    # Without a data folder there is no list of agents, so the fault hits the edit and not a client's card.
    env = {**os.environ, "PKM_INDEX_CACHE": "off", "PKM_SEARCH": "bm25", "HOME": "", "XDG_DATA_HOME": "",
           "PKM_AUDIT_LOG": str(disk.mount / "audit.jsonl"), "PKM_BATCH_STATE": str(state)}
    for name in ("PKM_TEST_CRASH_AT", "PKM_TEST_FAIL_SYNC", "PKM_TEST_RECOVERY_STATE"):
        env.pop(name, None)

    def expected(count):
        return DAILY_TEXT.encode() + "".join(
            f"- [ ] Task {i}\r\n" for i in range(1, count + 1)).encode()

    client = Client(binary, vault, env)
    revision = client.tool("read_note", {"path": DAILY})["revision"]
    requests, acked = {}, [0]

    def step(k):
        nonlocal revision
        request = {"batch_id": f"power-cut-{k}", "reason": "power cut test", "items": [{
            "item_id": "task", "path": DAILY, "operation": {
                "kind": "append_task", "expected_revision": revision,
                "line": f"- [ ] Task {k}"}}]}
        requests[k] = request
        result = client.tool("apply_batch", request)
        if result is None:
            return False
        item = result["items"][0]
        assert item["status"] == "applied", result
        revision = item["revision"]
        acked[0] = k

    workload = Workload(step)
    durable = cut_after(disk, rng.uniform(0.3, 2.0), lambda: [client.process], [workload],
                        before=lambda: acked[0])
    if workload.error:
        raise workload.error
    sent = max(requests, default=0)

    data = (vault / DAILY).read_bytes()
    survived = next((m for m in range(sent, -1, -1) if data == expected(m)), None)
    assert survived is not None, f"{DAILY} is not a whole prefix of the tasks: {data[-200:]!r}"
    assert survived >= durable, f"task {durable}, acknowledged before the cut, was lost " \
        f"(kept {survived}; {acked[0]} acknowledged by the time the processes died)"
    for path, original in UNTOUCHED.items():
        assert (vault / path).read_bytes() == original, f"{path} changed"
    check = run(binary, str(vault), "--check", env=env, check=False)
    assert check.returncode in (0, 3), f"--check failed: {check.stdout}{check.stderr}"
    report = json.loads(check.stdout)
    findings = sorted(key for key, value in report.items() if key != "clean" and value)

    # A client resends, with the same ids, every batch whose task is not on
    # disk: the last one it sent, and those acknowledged while the cut was
    # being made, whose writes the device dropped.
    replayed = "nothing to resend"
    if survived < sent:
        client = Client(binary, vault, env)
        for k in range(survived + 1, sent + 1):
            result = client.tool("apply_batch", requests[k])
            item = result["items"][0]
            assert item["status"] == "applied", (k, result)
        client.close()
        assert (vault / DAILY).read_bytes() == expected(sent), "the resent batches did not finish"
        replayed = f"resent tasks {survived + 1} to {sent}"
    leftovers = [str(p.relative_to(vault)) for p in vault.rglob(".pkm-staging*")]
    return (f"sent {sent}, acknowledged {durable} before the cut and {acked[0]} in all, "
            f"on disk {survived}, {replayed}; "
            f"--check findings {findings or 'none'}"
            + (f"; staging leftovers {leftovers}" if leftovers else ""))


def append_and_sync(world, name, command, note, prefix, written, acked, durable=False,
                    pushed=None):
    def step(k):
        data = lines_of(prefix, k)
        if durable:
            save_durably(note, data)
        else:
            note.write_bytes(data)
        written[0] = k
        report = world.sync(name, command)
        if report is not None and "error" not in report and report["pushed"]:
            acked[0] = k
            if pushed is not None:
                pushed[0] += report["pushed"]
    return step


def blob_paths(state, vault_id):
    database = sqlite3.connect(f"file:{state / 'sync.sqlite3'}?mode=ro", uri=True)
    try:
        integrity = database.execute("PRAGMA integrity_check").fetchone()[0]
        assert integrity == "ok", f"SQLite integrity_check: {integrity}"
        missing = []
        for (body,) in database.execute("SELECT body FROM versions WHERE vault_id = ?",
                                        (vault_id,)):
            content = json.loads(body)["content"]
            for blob in content.get("blobs", []):
                if not (state / "blobs" / vault_id / blob[:2] / blob).exists():
                    missing.append(blob)
        count = database.execute("SELECT count(*) FROM versions").fetchone()[0]
    finally:
        database.close()
    assert not missing, f"versions refer to missing blobs: {missing[:3]}"
    return count


def scenario_server(build, disk, work, rng):
    world = SyncWorld(build, work, disk.mount / "server")
    world.start()
    devices, steps, counters, pushed = {}, [], {}, [0]
    for name in ("Laptop", "Desktop"):
        vault = work / name
        devices[name] = world.device(name, vault, work / f"{name}.sync")
        note = vault / f"{name}.md"
        counters[name] = ([0], [0])
        steps.append(append_and_sync(world, name, devices[name], note, name, *counters[name],
                                     pushed=pushed))
    workloads = [Workload(step) for step in steps]
    # Versions accepted before the cut must all be on disk after it.
    accepted = cut_after(disk, rng.uniform(0.5, 3.0),
                         lambda: [world.server.process, *world.current.values()], workloads,
                         before=lambda: pushed[0])
    for workload in workloads:
        if workload.error:
            raise workload.error
    versions = blob_paths(world.state, world.vault_id)
    assert versions >= accepted, \
        f"{accepted} versions were accepted before the cut, {versions} are on disk"
    world.start()
    try:
        reports = world.converge(devices)
    finally:
        kill(world.server.process)
    # Pushes accepted while the cut was being made may be lost; the clients
    # must then find out and send them again.
    rewound = sum(bool(report.get("rewound")) for report in reports)
    laptop, desktop = notes(work / "Laptop"), notes(work / "Desktop")
    assert laptop == desktop, "the vaults differ after converging"
    assert sorted(laptop) == ["Desktop.md", "Laptop.md"], sorted(laptop)
    for name, (written, acked) in counters.items():
        assert laptop[f"{name}.md"] == lines_of(name, written[0]), f"{name}.md lost lines"
    summary = ", ".join(f"{name} wrote {w[0]} (acknowledged {a[0]})"
                        for name, (w, a) in counters.items())
    return (f"{summary}; {accepted} versions accepted before the cut, {versions} on disk; "
            f"{rewound} rewound syncs; converged")


def scenario_client(build, disk, work, rng):
    world = SyncWorld(build, work, work / "server")
    world.start()
    laptop_vault = disk.mount / "Laptop"
    laptop = world.device("Laptop", laptop_vault, disk.mount / "Laptop.sync")
    desktop = world.device("Desktop", work / "Desktop", work / "Desktop.sync")
    written, acked = [0], [0]
    note = laptop_vault / "Laptop.md"
    workload = Workload(append_and_sync(world, "Laptop", laptop, note, "Laptop",
                                        written, acked, durable=True))
    try:
        durable = cut_after(disk, rng.uniform(0.5, 3.0), lambda: list(world.current.values()),
                            [workload], before=lambda: written[0])
        if workload.error:
            raise workload.error
        data = note.read_bytes() if note.exists() else b""
        kept = next((m for m in range(written[0], -1, -1) if data == lines_of("Laptop", m)),
                    None)
        assert kept is not None, f"the note is not a whole prefix: {data[-60:]!r}"
        assert kept >= durable, \
            f"line {durable}, saved durably before the cut, was lost (kept {kept})"
        reports = world.converge({"Laptop": laptop, "Desktop": desktop})
    finally:
        kill(world.server.process)
    assert not any(report.get("rewound") for report in reports), reports
    conflicts = [c for report in reports for c in report["conflicts"]]
    assert not conflicts, conflicts
    # Lines pushed while the cut was being made may come back from the
    # server although the device lost them.
    final = notes(laptop_vault)
    assert final == notes(work / "Desktop"), "the vaults differ after converging"
    assert list(final) == ["Laptop.md"], sorted(final)
    restored = next((m for m in range(kept, written[0] + 1)
                     if final["Laptop.md"] == lines_of("Laptop", m)), None)
    assert restored is not None, f"Laptop.md is not {kept} to {written[0]} lines: " \
        f"{final['Laptop.md'][-80:]!r}"
    leftovers = [str(p.relative_to(laptop_vault)) for p in laptop_vault.rglob(".pkm-staging*")]
    return (f"saved {durable} before the cut, {written[0]} in all, {kept} on disk, "
            f"{restored} after converging (pushed {acked[0]})"
            + (f"; staging leftovers {leftovers}" if leftovers else ""))


SCENARIOS = {"vault": scenario_vault, "server": scenario_server, "client": scenario_client}


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("build", type=Path)
    parser.add_argument("--cut", choices=["flakey", "kill"], required=True)
    parser.add_argument("--scenario", choices=[*SCENARIOS, "all"], default="all")
    parser.add_argument("--rounds", type=int, default=5)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--work", type=Path, default=None,
                        help="parent directory for the loop file and other data "
                             "(default: the system temporary directory)")
    arguments = parser.parse_args()
    seed = arguments.seed if arguments.seed is not None else random.randrange(1 << 32)
    rng = random.Random(seed)
    names = list(SCENARIOS) if arguments.scenario == "all" else [arguments.scenario]
    print(f"power cut harness: cut {arguments.cut}, seed {seed}")
    failures = 0
    for name in names:
        for round_number in range(1, arguments.rounds + 1):
            work = Path(tempfile.mkdtemp(prefix=f"pkm-power-cut-{name}-", dir=arguments.work))
            disk = None
            try:
                disk = (FlakeyDisk if arguments.cut == "flakey" else KillDisk)(
                    work, label=f"-{name}-{round_number}")
                outcome = SCENARIOS[name](arguments.build, disk, work, rng)
                print(f"{name} round {round_number}: passed: {outcome}", flush=True)
            except Exception as error:  # noqa: BLE001 - report and go on
                failures += 1
                print(f"{name} round {round_number}: FAILED: {type(error).__name__}: {error}",
                      flush=True)
            finally:
                if disk is not None:
                    try:
                        disk.close()
                    except Exception as error:  # noqa: BLE001
                        raise SystemExit(f"cleanup failed, stopping: {error}") from error
                shutil.rmtree(work, ignore_errors=True)
    total = len(names) * arguments.rounds
    if failures:
        raise SystemExit(f"power cut harness: {failures} of {total} rounds failed (seed {seed})")
    print(f"Power cut harness passed: {total} rounds ({', '.join(names)}), "
          f"cut {arguments.cut}, seed {seed}")


if __name__ == "__main__":
    main()
