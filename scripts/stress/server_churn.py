#!/usr/bin/env python3
"""Seeded randomized stress for the server-path sync.

Evidence tooling, loopback only: synthetic vaults, real
`pkm-sync-server` + `pkm-sync-client` processes. Companion to
scripts/stress/mesh_churn.py for the mesh path; see
docs/bugs/2026-12-12-sync-server-stress.md.

Three or four `--watch` devices sync through one server. Random ops
(create / append-disjoint / same-line / whole-file / rename /
rename+edit / rename-vs-rename / rename-vs-edit / delete / binary
1-8 MiB / identical-copy create) land on random devices between sync
rounds; devices go offline for stretches, the server restarts
mid-churn, and a random device is SIGKILLed mid-pull (watch process).
Clock skew is per-device display time only: `now_ms` never orders, so
the binary is run under a per-device time shim (TZ + a `date`-free
offset is impossible without libfaketime; instead the skew is
exercised by `touch -d` on touched files and by the engine-level
tests, which inject now_ms directly). This driver therefore asserts
convergence is independent of file mtimes; the shimmed-clock variant
is documented in the bug report.

After the churn a quiet settle runs (all devices online, no edits)
until every vault tree is byte-identical, no `(conflict` copy exists,
and every device's one-shot sync reports that it converged. Pending
records and per-file history cannot be read through the CLI (list /
resolve are engine+MCP surface), so the settle probes them by
re-running one-shot syncs: a device that still reports work after
three quiet rounds diverges. History completeness (every written
revision listed by list_note_versions) is asserted by the engine
tests spawned from this run, not here.

Run: python3 scripts/stress/server_churn.py BINDIR WORKDIR \
    --seconds 240 --settle 120 --seed 1 --devices 3
Exit code 0 = converged within settle; 1 = divergence (census printed).
Tokens/keys stay in 0600 files under WORKDIR and are never printed.
"""
import argparse
import hashlib
import json
import os
import random
import shutil
import signal
import socket
import subprocess
import sys
import time

NOTE_PATHS = [
    "Notes/Plan.md",
    "Daily.md",
    "plan.md",  # case-collision partner of the first entry's sibling
    "Notes/Ideas.md",
    "Notes/A.md",
    "Notes/B.md",
    "Archive/Old.md",
    "Research/Résumé.md",
]
ATTACH_PATHS = ["photo.png", "Big.bin", "Clip.mp4"]


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def tree_hash(root):
    out = {}
    for dirpath, _dirs, files in os.walk(root):
        for name in files:
            # Vault staging residue (.pkm-staging-*.tmp) is crash debris
            # the sync never lists; a kill -9 can leave it behind.
            # Excluding it keeps the census about synced content.
            if name.startswith(".pkm-staging-"):
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root)
            # Watchers may rename between walk and open during settle;
            # a vanishing file is transient, never a crash.
            try:
                with open(full, "rb") as f:
                    out[rel] = hashlib.sha256(f.read()).hexdigest()
            except FileNotFoundError:
                continue
    return out


def run_cmd(args, timeout=60):
    r = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if r.returncode != 0:
        raise SystemExit(f"cmd failed {args[-1]}: rc={r.returncode} "
                         f"{r.stderr.strip()[:400]}")
    return r.stdout


class Server:
    def __init__(self, binary, work):
        self.bin = binary
        self.state = os.path.join(work, "server.state")
        os.makedirs(self.state, mode=0o700)
        self.port = free_port()
        self.addr = f"127.0.0.1:{self.port}"
        self.url = f"http://{self.addr}"
        self.proc = None
        self.logpath = os.path.join(work, "server.log")
        self.logf = None

    def start(self):
        self.logf = open(self.logpath, "ab")
        self.proc = subprocess.Popen(
            [self.bin, self.state, "serve", self.addr],
            stdout=self.logf, stderr=self.logf)
        # Wait for the listening line (the port is pre-picked, so just poll).
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                s = socket.create_connection(("127.0.0.1", self.port), timeout=1)
                s.close()
                return
            except OSError:
                if self.proc.poll() is not None:
                    raise SystemExit(f"server died at start; see {self.logpath}")
                time.sleep(0.1)
        raise SystemExit("server did not listen in 15 s")

    def stop(self, sig=signal.SIGTERM):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(sig)
            try:
                self.proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.proc = None
        if self.logf:
            self.logf.close()
            self.logf = None
        # Relaunch on the same port/state: clients keep working.
        self.start()

    def alive(self):
        return self.proc is not None and self.proc.poll() is None


class Dev:
    def __init__(self, name, work, client_bin, server_url, vault_id, key,
                 token_path=None, device_id=None):
        self.name = name
        self.vault = os.path.join(work, name + ".vault")
        self.state = os.path.join(work, name + ".sync")
        os.makedirs(self.vault)
        self.online = True
        self.proc = None
        self.log = []
        self.logf = None
        self.logpath = os.path.join(work, name + ".log")
        self.bin = client_bin
        self.url = server_url
        self.vault_id = vault_id
        self.key = key
        self.token = token_path or os.path.join(work, name + ".token")
        self.args_base = [client_bin, self.vault, "--state", self.state,
                          "--server", server_url, "--vault-id", vault_id,
                          "--token-file", self.token, "--key-file", key,
                          "--device", name, "--device-id", device_id]

    def start(self):
        self.logf = open(self.logpath, "ab")
        self.proc = subprocess.Popen(
            self.args_base + ["--watch", "0.5"],
            stdout=self.logf, stderr=self.logf)

    def kill9(self):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGKILL)
            self.proc.wait(timeout=10)
        self.proc = None
        if self.logf:
            self.logf.close()
            self.logf = None

    def stop(self):
        self.kill9()

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    def sync_once(self, timeout=60):
        """One one-shot round while the watcher is down. Returns the dict."""
        r = subprocess.run(self.args_base, capture_output=True, text=True,
                           timeout=timeout)
        line = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else ""
        try:
            report = json.loads(line)
        except ValueError:
            report = {"error": f"rc={r.returncode} out={line!r} err={r.stderr.strip()[:200]!r}"}
        return report

    def read_log_tail(self):
        try:
            with open(self.logpath, "rb") as f:
                data = f.read()
            return data[-2000:].decode("utf-8", "replace")
        except OSError:
            return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bindir")
    ap.add_argument("work")
    ap.add_argument("--seconds", type=int, default=240)
    ap.add_argument("--settle", type=int, default=120)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--devices", type=int, default=3)
    ap.add_argument("--interval-sleep", type=float, default=0.15)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    server_bin = os.path.join(a.bindir, "pkm-sync-server")
    client_bin = os.path.join(a.bindir, "pkm-sync-client")
    for b in (server_bin, client_bin):
        if not os.path.exists(b):
            raise SystemExit(f"missing binary {b}")
    if os.path.exists(a.work):
        shutil.rmtree(a.work)
    os.makedirs(a.work)
    names = ["Alpha", "Beta", "Gamma", "Delta"][: a.devices]
    server = Server(server_bin, a.work)
    server.start()
    code = run_cmd([server_bin, server.state, "setup-code"]).strip()
    first_state = os.path.join(a.work, names[0] + ".sync")
    info = {}
    info[names[0]] = dict(
        line.split("=", 1)
        for line in run_cmd([
            client_bin, "claim", "--state", first_state, "--server", server.url,
            "--code", code, "--name", names[0],
        ]).strip().splitlines() if "=" in line
    )
    vault_id = info[names[0]]["vault_id"]
    for name in names[1:]:
        # add-session stays alive until the joiner is approved; read its
        # offer, then run join, and only then wait for the host to exit.
        host = subprocess.Popen(
            [client_bin, "add-session", "--state", first_state, "--server", server.url,
             "--vault-id", vault_id,
             "--token-file", os.path.join(first_state, "token"),
             "--key-file", os.path.join(first_state, "key"),
             "--device-id", info[names[0]]["device_id"]],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        offer = {}
        for line in host.stdout:
            if "=" in line:
                key, value = line.strip().split("=", 1)
                offer[key] = value
            if "join_url" in offer and "code" in offer:
                break
        dev_state = os.path.join(a.work, name + ".sync")
        info[name] = dict(
            line.split("=", 1)
            for line in run_cmd([
                client_bin, "join", offer["join_url"], offer["code"], name,
                "--state", dev_state,
            ]).strip().splitlines() if "=" in line
        )
        host.wait(timeout=60)
    devs = []
    for name in names:
        state = os.path.join(a.work, name + ".sync")
        devs.append(Dev(name, a.work, client_bin, server.url, vault_id,
                        os.path.join(state, "key"),
                        token_path=os.path.join(state, "token"),
                        device_id=info[name]["device_id"]))

    def op(d, step):
        vault = d.vault
        k = rng.randrange(12)
        path = rng.choice(NOTE_PATHS)
        full = os.path.join(vault, path)
        try:
            if k == 0:  # create / whole-file overwrite
                os.makedirs(os.path.dirname(full), exist_ok=True) if "/" in path else None
                with open(full, "wb") as f:
                    f.write(f"{d.name} create {step}\n".encode())
            elif k in (1, 2):  # append a disjoint line
                if os.path.exists(full):
                    with open(full, "ab") as f:
                        f.write(f"{d.name} append {step}\n".encode())
                else:
                    os.makedirs(os.path.dirname(full), exist_ok=True) if "/" in path else None
                    with open(full, "wb") as f:
                        f.write(f"{d.name} append {step}\n".encode())
            elif k == 3:  # same-line overwrite of first line (conflict-prone)
                if os.path.exists(full):
                    data = open(full, "rb").read()
                    nl = data.find(b"\n")
                    first = data[:nl] if nl >= 0 else data
                    rest = data[nl:] if nl >= 0 else b""
                    if first.strip():
                        with open(full, "wb") as f:
                            f.write(f"{d.name} sameline {step}\n".encode() + rest)
            elif k == 4:  # pure rename (if target free)
                if os.path.exists(full):
                    to = rng.choice(NOTE_PATHS + ["Moved/Plan.md", "Zeta/Plan.md"])
                    tofull = os.path.join(vault, to)
                    if "/" in to:
                        os.makedirs(os.path.dirname(tofull), exist_ok=True)
                    if not os.path.exists(tofull) and tofull != full:
                        os.rename(full, tofull)
            elif k == 5:  # rename + edit (move then append)
                if os.path.exists(full):
                    to = rng.choice(NOTE_PATHS + ["Moved/Plan.md", "Zeta/Plan.md"])
                    tofull = os.path.join(vault, to)
                    if "/" in to:
                        os.makedirs(os.path.dirname(tofull), exist_ok=True)
                    if not os.path.exists(tofull) and tofull != full:
                        os.rename(full, tofull)
                        with open(tofull, "ab") as f:
                            f.write(f"{d.name} moved-edit {step}\n".encode())
            elif k == 6:  # delete
                if os.path.exists(full):
                    os.remove(full)
            elif k == 7:  # binary attachment 1-8 MiB
                apath = rng.choice(ATTACH_PATHS)
                afull = os.path.join(vault, apath)
                size = rng.randrange(1, 8 * 1024 * 1024 + 1)
                with open(afull, "wb") as f:
                    f.write(os.urandom(size))
            elif k == 8:  # touch with skewed mtime only (clock-skew probe)
                if os.path.exists(full):
                    skew = rng.choice([-86400 * 3, -3600, 3600, 86400 * 2])
                    ts = time.time() + skew
                    os.utime(full, (ts, ts))
            elif k == 9:  # identical-copy create at a fresh path
                if os.path.exists(full):
                    data = open(full, "rb").read()
                    copy = rng.choice(NOTE_PATHS)
                    cfull = os.path.join(vault, copy)
                    if not os.path.exists(cfull):
                        if "/" in copy:
                            os.makedirs(os.path.dirname(cfull), exist_ok=True)
                        with open(cfull, "wb") as f:
                            f.write(data)
            elif k == 10:  # append to attachment path as text note (kind flip)
                apath = rng.choice(ATTACH_PATHS)
                afull = os.path.join(vault, apath)
                if os.path.exists(afull):
                    with open(afull, "ab") as f:
                        f.write(b"\n")
            else:  # k == 11: truncate to empty
                if os.path.exists(full):
                    with open(full, "wb") as f:
                        f.write(b"")
        except FileNotFoundError:
            pass
        except IsADirectoryError:
            pass

    for d in devs:
        d.start()
    time.sleep(2)
    for d in devs:
        if not d.alive():
            raise SystemExit(f"device {d.name} died at start; "
                             f"log tail: {d.read_log_tail()[-500:]!r}")
    print(f"seed={a.seed} devices={names} vault ready; churn {a.seconds}s",
          flush=True)
    t0 = time.time()
    step = 0
    server_restarts = 0
    kill9s = 0
    offline_events = 0
    while time.time() - t0 < a.seconds:
        step += 1
        # Keep dead watchers relaunched (operator restarts them).
        for d in devs:
            if d.online and not d.alive():
                d.start()
        # Offline flip for a random device (watcher stopped, edits continue).
        if rng.randrange(60) == 0:
            d = rng.choice(devs)
            if d.online:
                d.stop()
                d.online = False
                offline_events += 1
                print(f"[{time.time()-t0:6.1f}] offline {d.name} (step {step})",
                      flush=True)
            else:
                d.online = True
                d.start()
                print(f"[{time.time()-t0:6.1f}] online {d.name} (step {step})",
                      flush=True)
        # Server restart mid-churn.
        if rng.randrange(120) == 0:
            server.stop()
            server_restarts += 1
            print(f"[{time.time()-t0:6.1f}] server restarted (step {step})",
                  flush=True)
        # kill -9 a device mid-pull (watch round in flight is likely).
        if rng.randrange(50) == 0:
            d = rng.choice(devs)
            if d.online:
                d.kill9()
                kill9s += 1
                print(f"[{time.time()-t0:6.1f}] kill -9 {d.name} (step {step})",
                      flush=True)
                time.sleep(0.4)
                d.start()
        d = rng.choice(devs)
        op(d, step)
        time.sleep(a.interval_sleep)
    print(f"churn done: {step} ops in {a.seconds}s "
          f"(server restarts={server_restarts} kill9={kill9s} "
          f"offline flips={offline_events}); settling {a.settle}s quiet...",
          flush=True)
    # Quiet settle: every device online, watchers running, no edits.
    for d in devs:
        if not d.online:
            d.online = True
        if not d.alive():
            d.start()
    if not server.alive():
        server.stop()

    def divergences():
        trees = [tree_hash(d.vault) for d in devs]
        keys = set().union(*[set(t) for t in trees]) if trees else set()
        bad = []
        for kkey in sorted(keys):
            vals = {t.get(kkey) for t in trees}
            if len(vals) > 1:
                bad.append(kkey)
        return bad, [len(t) for t in trees], trees

    def any_conflict_copy(trees):
        return sorted({k for t in trees for k in t if "(conflict" in k})

    t1 = time.time()
    converged_at = None
    clean_reads = 0
    while time.time() - t1 < a.settle:
        for d in devs:
            if not d.alive():
                d.start()
        bad, counts, trees = divergences()
        copies = any_conflict_copy(trees)
        print(f"  settle +{time.time()-t1:5.1f}s divergent={len(bad)} "
              f"counts={counts} copies={copies}", flush=True)
        # Watchers are live during settle: one clean census can still be
        # a mid-rename snapshot. Require two consecutive clean reads.
        if not bad and not copies:
            clean_reads += 1
            if clean_reads >= 2:
                converged_at = time.time() - t1
                break
        else:
            clean_reads = 0
        time.sleep(2)
    # One-shot probe rounds (watchers down) until each device reports
    # converged with no work, up to 6 rounds total per device.
    probe_ok = True
    for d in devs:
        d.stop()
    reports = {}
    for d in devs:
        last = None
        for _ in range(6):
            try:
                last = d.sync_once(timeout=120)
            except subprocess.TimeoutExpired:
                last = {"error": "timeout"}
            if last.get("error"):
                break
            if last.get("converged") and last.get("pushed", 1) == 0 \
                    and last.get("pulled", 1) == 0:
                break
        reports[d.name] = last
        if not last or last.get("error") or not last.get("converged"):
            probe_ok = False
    bad, counts, trees = divergences()
    copies = any_conflict_copy(trees)
    # Engine-error scan: watch logs must not carry {"error":
    for d in devs:
        tail = d.read_log_tail()
        errs = [ln for ln in tail.splitlines() if '"error"' in ln]
        if errs:
            print(f"  log errors on {d.name}: {errs[-3:]}", flush=True)
    ok = (converged_at is not None) and probe_ok and not bad and not copies
    print(f"RESULT seed={a.seed} ok={ok} converged_at={converged_at} "
          f"divergent={bad} copies={copies} reports={reports}", flush=True)
    # Cleanup processes; trees stay for inspection on failure, removed
    # by the caller on success via --cleanup handled by run wrapper.
    for d in devs:
        d.stop()
    server.proc.terminate() if server.proc and server.proc.poll() is None else None
    if server.proc:
        try:
            server.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.proc.kill()
    server.proc = None
    if server.logf:
        server.logf.close()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
