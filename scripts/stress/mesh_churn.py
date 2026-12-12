#!/usr/bin/env python3
"""Shrunk mesh churn repro for B1 (docs/bugs/2026-12-11-sync.md).

Evidence tooling, loopback only: synthetic vaults, no network beyond
127.0.0.1. Three `pkm-mesh run` devices on loopback. Random ops
(create / append / same-line / rename / delete / case rename, optional
1..--attach-mb MiB attachments), kill -9 + restart of a random device.
Then a quiet settle: no edits (dead processes are relaunched); measure
whether/when the three vault trees converge byte-for-byte, then probe
with one-shot serve/sync rounds. Prints a divergence census per device.

Run: python3 scripts/stress/mesh_churn.py PATH_TO_pkm-mesh WORKDIR \
    --seconds 300 --settle 120 --seed 42 --attach --attach-mb 20 \
    --npaths 60 --interval 2
"""
import argparse, hashlib, os, random, shutil, signal, socket, subprocess, sys, time

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def tree_hash(root):
    out = {}
    for dirpath, _dirs, files in os.walk(root):
        for name in files:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root)
            out[rel] = hashlib.sha256(open(full, "rb").read()).hexdigest()
    return out

def run_cmd(args, **kw):
    r = subprocess.run(args, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        raise SystemExit(f"cmd failed {args}: {r.stderr.strip()}")
    return r.stdout

class Dev:
    def __init__(self, name, work, binpath, peers):
        self.name = name
        self.state = os.path.join(work, name + ".state")
        self.vault = os.path.join(work, name + ".vault")
        os.makedirs(self.vault)
        self.port = free_port()
        self.addr = f"127.0.0.1:{self.port}"
        self.peers = peers
        self.bin = binpath
        self.proc = None
        self.logpath = os.path.join(work, name + ".log")
    def start(self, interval):
        self.logf = open(self.logpath, "ab")
        args = [self.bin, "run", "--state", self.state, "--vault", self.vault,
                "--listen", self.addr, "--interval", str(interval), "--allow-write"]
        others = [p for p in self.peers if p != self.addr]
        if others:
            args += ["--peers", ",".join(others)]
        self.proc = subprocess.Popen(args, stdout=self.logf, stderr=self.logf)
    def kill9(self):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGKILL); self.proc.wait()
            self.proc = None
    def alive(self):
        return self.proc is not None and self.proc.poll() is None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bin"); ap.add_argument("work")
    ap.add_argument("--seconds", type=int, default=120)
    ap.add_argument("--settle", type=int, default=60)
    ap.add_argument("--attach", action="store_true")
    ap.add_argument("--attach-mb", type=int, default=20)
    ap.add_argument("--npaths", type=int, default=6)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--interval", type=int, default=2)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    if os.path.exists(a.work):
        shutil.rmtree(a.work)
    os.makedirs(a.work)
    names = ["alpha", "beta", "gamma"]
    # Ports first so peers lists are complete.
    ports = {n: f"127.0.0.1:{free_port()}" for n in names}
    devs = []
    for n in names:
        d = Dev(n, a.work, a.bin, list(ports.values()))
        d.addr = ports[n]
        devs.append(d)
    # create alpha, pair beta/gamma via codes is fiddly; use approve+join? The
    # CLI has no direct join-without-pairing... pair needs a code printed by
    # `pair`. Simpler: create alpha with kit, then for each joiner run `join`
    # against alpha's `pair` process. Reuse approach from processes.rs in
    # spirit but in python: start pair, read code, run join.
    kitfile = os.path.join(a.work, "kit.txt")
    out = run_cmd([a.bin, "create", "--state", devs[0].state, "--name", "alpha",
                   "--kit-file", kitfile])
    print("create:", out.strip())
    joiners = devs[1:]
    joiner_procs = {}
    for j in joiners:
        pair = subprocess.Popen([a.bin, "pair", "--state", devs[0].state, "--vault", devs[0].vault,
                                 "--listen", devs[0].addr, "--allow-write", "--yes"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        code = None
        addr = None
        while code is None or addr is None:
            ln = pair.stdout.readline()
            if not ln:
                break
            print("pair:", ln.strip(), flush=True)
            if "pairing code:" in ln:
                code = ln.split()[-1].strip()
            if "listening on " in ln:
                addr = ln.split("listening on ")[-1].strip()
        jn = subprocess.run([a.bin, "join", "--state", j.state, "--vault", j.vault,
                             "--peer", addr, "--code", code, "--name", j.name,
                             "--allow-write"], capture_output=True, text=True, timeout=60)
        print("join", j.name, jn.returncode, jn.stdout.strip()[:200], jn.stderr.strip()[:200], flush=True)
        if jn.returncode != 0:
            raise SystemExit(f"join failed for {j.name}: {jn.stderr}")
        rest = pair.stdout.read()
        pair.wait(timeout=30)
    for d in devs:
        d.start(a.interval)
    time.sleep(3)
    for d in devs:
        if not d.alive():
            raise SystemExit(f"device {d.name} died at start; see {d.logpath}")
    base_paths = ["Notes/Plan.md", "Daily.md", "plan.md", "Notes/Ideas.md", "Old.md", "Renamed.md"]
    paths = (base_paths * (a.npaths // len(base_paths) + 1))[:a.npaths] if a.npaths > len(base_paths) else base_paths[:a.npaths]
    if a.npaths > len(base_paths):
        paths = base_paths + [f"Notes/N{i}.md" for i in range(a.npaths - len(base_paths))]
    if a.attach:
        paths += ["photo.png", "Big.bin"]
    def op(d, step):
        path = rng.choice(paths)
        full = os.path.join(d.vault, path)
        os.makedirs(os.path.dirname(full), exist_ok=True) if "/" in path else None
        k = rng.randrange(10)
        # Attachments are a dedicated op class (as in the original harness):
        # ~1 in 10 ops writes 1..attach-mb MiB to an attachment path.
        if a.attach and rng.randrange(10) == 0:
            apath = rng.choice(["photo.png", "Big.bin", "Clip.mp4"])
            try:
                with open(os.path.join(d.vault, apath), "wb") as f:
                    f.write(os.urandom(rng.randrange(1, 1024 * 1024 * a.attach_mb + 1)))
            except FileNotFoundError:
                pass
            return
        try:
            if k == 0 and os.path.exists(full):
                os.remove(full)
            elif k in (1, 2, 3):
                old = open(full, "rb").read() if os.path.exists(full) else b""
                with open(full, "ab") as f: f.write(f"{d.name} step {step}\n".encode())
            elif k == 4:
                with open(full, "wb") as f: f.write(f"{d.name} same-line {step}\n".encode())
            elif k == 5 and a.attach:
                # Dedicated attachment paths, original-harness sizes.
                apath = rng.choice(["photo.png", "Big.bin", "Clip.mp4"])
                afull = os.path.join(d.vault, apath)
                with open(afull, "wb") as f: f.write(os.urandom(rng.randrange(1, 1024 * 1024 * a.attach_mb + 1)))
            elif k == 6 and os.path.exists(full):
                to = os.path.join(d.vault, rng.choice(paths))
                os.makedirs(os.path.dirname(to), exist_ok=True) if "/" in path else None
                if not os.path.exists(to):
                    os.rename(full, to)
            elif k == 7:
                with open(full, "wb") as f: f.write(f"create {d.name} {step}\n".encode())
        except FileNotFoundError:
            pass
    t0 = time.time()
    step = 0
    while time.time() - t0 < a.seconds:
        step += 1
        d = rng.choice(devs)
        if not d.alive():
            d.start(a.interval); print(f"[{time.time()-t0:6.1f}] restart {d.name}")
        op(d, step)
        if rng.randrange(40) == 0:
            v = rng.choice(devs); v.kill9(); print(f"[{time.time()-t0:6.1f}] kill -9 {v.name}")
            time.sleep(0.5); v.start(a.interval); print(f"[{time.time()-t0:6.1f}] restart {v.name}")
        time.sleep(0.2)
    print(f"churn done: {step} ops in {a.seconds}s; settling {a.settle}s quiet...")
    def divergences():
        trees = [tree_hash(d.vault) for d in devs]
        keys = set().union(*[set(t) for t in trees])
        n = 0
        for k in keys:
            vals = {t.get(k) for t in trees}
            if len(vals) > 1: n += 1
        return n, [len(t) for t in trees]
    t1 = time.time(); converged_at = None
    while time.time() - t1 < a.settle:
        # A quiet settle has no edits, but a crashed/killed device would be
        # relaunched by its user: restart dead processes.
        for d in devs:
            if not d.alive():
                d.start(a.interval); print(f"  settle restart {d.name}", flush=True)
        n, counts = divergences()
        print(f"  settle +{time.time()-t1:5.1f}s divergent paths={n} counts={counts}")
        if n == 0:
            converged_at = time.time() - t1; break
        time.sleep(5)
    for d in devs: d.kill9()
    n, counts = divergences()
    print(f"RESULT divergences={n} counts={counts} converged_at={converged_at}")
    # log line census
    for d in devs:
        try: txt = open(d.logpath, errors="replace").read()
        except FileNotFoundError: txt = ""
        from collections import Counter
        c = Counter()
        for line in txt.splitlines():
            if "busy with another session" in line: c["busy"] += 1
            elif "UnexpectedEof" in line or "failed to fill" in line: c["eof"] += 1
            elif "ConnectionReset" in line or "reset by peer" in line: c["reset"] += 1
            elif "StaleRevision" in line: c["stale"] += 1
            elif line.startswith("synced with"): c["synced"] += 1
            elif "session failed" in line: c["session_failed_other"] += 1
            elif "reconcile" in line and "failed" in line: c["reconcile_failed"] += 1
        print(d.name, dict(c), f"logbytes={len(txt)}")
    # one-shot probe: serve/sync rounds should converge if only scheduling starved
    print("one-shot probe (serve/sync x3 rounds)...")
    for rnd in range(3):
        for i, d in enumerate(devs):
            peer = devs[(i + 1) % len(devs)]
            srv = subprocess.Popen([a.bin, "serve", "--state", peer.state, "--vault", peer.vault,
                                    "--listen", peer.addr, "--allow-write"],
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            try:
                addr_line = ""
                import select
                srv.stdout.flush() if False else None
                # read with timeout via threads-free approach: peek lines
                import threading
                lines = []
                def rd():
                    for ln in srv.stdout: lines.append(ln)
                th = threading.Thread(target=rd, daemon=True); th.start()
                t_end = time.time() + 10
                addr = None
                while time.time() < t_end:
                    for ln in list(lines):
                        if ln.startswith("listening on "): addr = ln.split()[-1].strip()
                    if addr: break
                    time.sleep(0.1)
                if not addr:
                    print("probe: serve no addr", d.name, peer.name); srv.kill(); continue
                r = subprocess.run([a.bin, "sync", "--state", d.state, "--vault", d.vault,
                                    "--peer", addr, "--allow-write"],
                                   capture_output=True, text=True, timeout=60)
                srv.wait(timeout=30)
            except Exception as e:
                print("probe exc", e); srv.kill()
        n, counts = divergences()
        print(f"  after probe round {rnd}: divergences={n} counts={counts}")
        if n == 0: break
    print(f"FINAL divergences={divergences()[0]} workdir={a.work}")

if __name__ == "__main__":
    main()
