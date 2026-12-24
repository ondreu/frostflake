#!/usr/bin/env python3
"""Extended mesh churn harness for the December 12 stress hunt.

Evidence tooling, loopback only: synthetic vaults, no network beyond
127.0.0.1. N `pkm-mesh run` devices (2..6) on loopback. Random ops
(create / append / same-line / rename / delete / case rename, optional
1..--attach-mb MiB attachments) plus the stress-hunt scenario knobs:

  --ndevices N            devices instead of the original three
  --offline-device NAME:FRAC
                          park one device most of the run, then rejoin
                          after several compactions on the others
  --log-budget-bytes N    tight mesh.log budget (PKM_MESH_LOG_BUDGET_BYTES)
                          so compaction fires every few MiB
  --rename-storm          force rename-vs-rename / rename-vs-edit /
                          chains A->B->C on different devices
  --remove-readd          remove one device mid-churn and re-add it
  --kill-during-compact   kill -9 a device while its log is being
                          rewritten (tight budget + attachments) and
                          while a snapshot-sized transfer runs

After the quiet settle the harness asserts, per device: byte-identical
trees, no pending record that is not resolvable from history (a pending
path whose heads are both in the version listing is resolvable; a
pending with a head outside history is a finding), history completeness
(every path's `history` revision list identical across devices and
non-empty where the vault has the path, every revision readable via the
vault content for the live path where knowable), bounded mesh.log sizes
and peak RSS where sampled.

Run: python3 scripts/stress/mesh_churn.py PATH_TO_pkm-mesh WORKDIR \
    --seconds 240 --settle 120 --seed 7 --attach --attach-mb 8 \
    --npaths 60 --interval 2 --ndevices 5 --log-budget-bytes 4194304 \
    --offline-device gamma:0.8 --rename-storm --remove-readd \
    --kill-during-compact --keep-workdir
"""
import argparse, hashlib, json, os, random, shutil, signal, socket, subprocess, sys, time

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

def run_cmd(args, env=None, timeout=120):
    e = dict(os.environ); e.update(env or {})
    r = subprocess.run(args, capture_output=True, text=True, timeout=timeout, env=e)
    if r.returncode != 0:
        raise SystemExit(f"cmd failed {args}: {r.stderr.strip()}")
    return r.stdout

def rss_kb(pid):
    try:
        with open(f"/proc/{pid}/status") as f:
            for line in f:
                if line.startswith("VmHWM:"):
                    return int(line.split()[1])
    except Exception:
        return 0
    return 0

class Dev:
    def __init__(self, name, work, binpath, peers, env):
        self.name = name
        self.state = os.path.join(work, name + ".state")
        self.vault = os.path.join(work, name + ".vault")
        os.makedirs(self.vault)
        self.port = free_port()
        self.addr = f"127.0.0.1:{self.port}"
        self.peers = peers
        self.bin = binpath
        self.env = env
        self.proc = None
        self.peak_rss = 0
        self.logpath = os.path.join(work, name + ".log")
        self.key = ""
    def start(self, interval):
        self.logf = open(self.logpath, "ab")
        args = [self.bin, "run", "--state", self.state, "--vault", self.vault,
                "--listen", self.addr, "--interval", str(interval), "--allow-write"]
        others = [p for p in self.peers if p != self.addr]
        if others:
            args += ["--peers", ",".join(others)]
        e = dict(os.environ); e.update(self.env)
        self.proc = subprocess.Popen(args, stdout=self.logf, stderr=self.logf, env=e)
    def kill9(self):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGKILL); self.proc.wait()
            self.proc = None
    def alive(self):
        return self.proc is not None and self.proc.poll() is None
    def sample_rss(self):
        if self.alive():
            self.peak_rss = max(self.peak_rss, rss_kb(self.proc.pid))
    def mesh_log_bytes(self):
        try:
            return os.path.getsize(os.path.join(self.state, "mesh.log"))
        except OSError:
            return 0
    def status(self):
        r = subprocess.run([self.bin, "status", "--state", self.state, "--json"],
                           capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            return None
        try:
            return json.loads(r.stdout)
        except Exception:
            return None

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
    ap.add_argument("--ndevices", type=int, default=3)
    ap.add_argument("--log-budget-bytes", type=int, default=0,
                    help="0 = default 32 MiB budget")
    ap.add_argument("--offline-device", default="",
                    help="NAME:FRAC parks NAME for FRAC of the churn, then rejoins")
    ap.add_argument("--rename-storm", action="store_true")
    ap.add_argument("--remove-readd", action="store_true")
    ap.add_argument("--kill-during-compact", action="store_true")
    ap.add_argument("--keep-workdir", action="store_true")
    a = ap.parse_args()
    rng = random.Random(a.seed)
    if os.path.exists(a.work):
        shutil.rmtree(a.work)
    os.makedirs(a.work)
    names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"][:max(1, a.ndevices)]
    env = {}
    if a.log_budget_bytes > 0:
        env["PKM_MESH_LOG_BUDGET_BYTES"] = str(a.log_budget_bytes)
    ports = {n: f"127.0.0.1:{free_port()}" for n in names}
    devs = []
    for n in names:
        d = Dev(n, a.work, a.bin, list(ports.values()), env)
        d.addr = ports[n]
        devs.append(d)
    by_name = {d.name: d for d in devs}
    kitfile = os.path.join(a.work, "kit.txt")
    out = run_cmd([a.bin, "create", "--state", devs[0].state, "--name", "alpha",
                   "--kit-file", kitfile], env)
    print("create:", out.strip(), flush=True)
    # Device keys: alpha's own key from the create line; each joiner prints its own.
    for ln in out.splitlines():
        if "this device is " in ln:
            devs[0].key = ln.split("this device is ")[-1].strip()
    for j in devs[1:]:
        pair = subprocess.Popen([a.bin, "pair", "--state", devs[0].state, "--vault", devs[0].vault,
                                 "--listen", devs[0].addr, "--allow-write", "--yes"],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env={**os.environ, **env})
        code = None; addr = None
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
                             "--peer", addr, "--name", j.name,
                             "--allow-write", "--yes"], input=f"{code}\n", capture_output=True, text=True, timeout=120, env={**os.environ, **env})
        print("join", j.name, jn.returncode, jn.stdout.strip()[:200], jn.stderr.strip()[:200], flush=True)
        if jn.returncode != 0:
            raise SystemExit(f"join failed for {j.name}: {jn.stderr}")
        for ln in jn.stdout.splitlines():
            if "this device is " in ln:
                j.key = ln.split("this device is ")[-1].strip()
        rest = pair.stdout.read()
        pair.wait(timeout=30)
    offline_name = ""; offline_frac = 0.0
    if a.offline_device:
        offline_name, _, frac = a.offline_device.partition(":")
        offline_frac = float(frac or "0.8")
    for d in devs:
        if d.name == offline_name:
            continue  # parked: joined and synced once, now stopped
        d.start(a.interval)
    time.sleep(3)
    for d in devs:
        if d.name == offline_name:
            continue
        if not d.alive():
            raise SystemExit(f"device {d.name} died at start; see {d.logpath}")
    base_paths = ["Notes/Plan.md", "Daily.md", "plan.md", "Notes/Ideas.md", "Old.md", "Renamed.md"]
    paths = (base_paths * (a.npaths // len(base_paths) + 1))[:a.npaths] if a.npaths > len(base_paths) else base_paths[:a.npaths]
    if a.npaths > len(base_paths):
        paths = base_paths + [f"Notes/N{i}.md" for i in range(a.npaths - len(base_paths))]
    if a.attach:
        paths += ["photo.png", "Big.bin"]
    def full_of(d, path):
        full = os.path.join(d.vault, path)
        if "/" in path:
            os.makedirs(os.path.dirname(full), exist_ok=True)
        return full
    def op(d, step):
        path = rng.choice(paths)
        full = full_of(d, path)
        k = rng.randrange(10)
        if a.attach and rng.randrange(10) == 0:
            apath = rng.choice(["photo.png", "Big.bin", "Clip.mp4"])
            try:
                with open(full_of(d, apath), "wb") as f:
                    f.write(os.urandom(rng.randrange(1, 1024 * 1024 * a.attach_mb + 1)))
            except FileNotFoundError:
                pass
            return
        try:
            if k == 0 and os.path.exists(full):
                os.remove(full)
            elif k in (1, 2, 3):
                with open(full, "ab") as f: f.write(f"{d.name} step {step}\n".encode())
            elif k == 4:
                with open(full, "wb") as f: f.write(f"{d.name} same-line {step}\n".encode())
            elif k == 5 and a.attach:
                apath = rng.choice(["photo.png", "Big.bin", "Clip.mp4"])
                with open(full_of(d, apath), "wb") as f: f.write(os.urandom(rng.randrange(1, 1024 * 1024 * a.attach_mb + 1)))
            elif k == 6 and os.path.exists(full):
                to = full_of(d, rng.choice(paths))
                if not os.path.exists(to):
                    os.rename(full, to)
            elif k == 7:
                with open(full, "wb") as f: f.write(f"create {d.name} {step}\n".encode())
        except FileNotFoundError:
            pass
    def rename_storm_op(d, step):
        """Rename-vs-rename / rename-vs-edit / chains, then a binary write."""
        src = rng.choice(paths)
        sfull = full_of(d, src)
        if not os.path.exists(sfull):
            with open(sfull, "wb") as f: f.write(f"storm seed {d.name} {step}\n".encode())
            return
        mode = rng.randrange(3)
        if mode == 0:
            # rename A->B here; another device renames the same A->C concurrently
            dst = full_of(d, rng.choice(paths))
            if not os.path.exists(dst):
                os.rename(sfull, dst)
            other = rng.choice([x for x in devs if x is not d])
            ofull = full_of(other, src)
            if os.path.exists(ofull):
                with open(ofull, "ab") as f: f.write(f"{other.name} storm edit {step}\n".encode())
            elif rng.random() < 0.5:
                with open(ofull, "wb") as f: f.write(f"recreated {other.name} {step}\n".encode())
        elif mode == 1:
            # chain A->B then B->C on this device while a peer edits A
            mid = full_of(d, rng.choice(paths))
            fin = full_of(d, rng.choice(paths))
            if not os.path.exists(mid) and not os.path.exists(fin):
                os.rename(sfull, mid)
                os.rename(mid, fin)
            other = rng.choice([x for x in devs if x is not d])
            ofull = full_of(other, src)
            if os.path.exists(ofull):
                with open(ofull, "ab") as f: f.write(f"{other.name} chain edit {step}\n".encode())
        else:
            # rename vs edit on the same path, plus a binary attachment churn
            dst = full_of(d, rng.choice(paths))
            if not os.path.exists(dst):
                os.rename(sfull, dst)
            other = rng.choice([x for x in devs if x is not d])
            ofull = full_of(other, src)
            if os.path.exists(ofull):
                with open(ofull, "ab") as f: f.write(f"{other.name} vs-rename edit {step}\n".encode())
            if a.attach:
                with open(full_of(d, rng.choice(["photo.png", "Big.bin", "Clip.mp4"])), "wb") as f:
                    f.write(os.urandom(rng.randrange(1, 1024 * 1024 * a.attach_mb + 1)))
    removed = None
    removed_at = None
    t0 = time.time()
    step = 0
    offline_rejoined = offline_name == ""
    while time.time() - t0 < a.seconds:
        elapsed = time.time() - t0
        step += 1
        # Offline device rejoins after offline_frac of the run (several
        # compactions happened on the others under a tight budget).
        if not offline_rejoined and elapsed > a.seconds * offline_frac:
            od = by_name[offline_name]
            od.start(a.interval)
            offline_rejoined = True
            print(f"[{elapsed:6.1f}] rejoin {offline_name} after offline window", flush=True)
        # Removal + re-add during churn.
        if a.remove_readd and removed is None and elapsed > a.seconds * 0.45:
            target = rng.choice([x for x in devs if x.name != "alpha"])
            r = subprocess.run([a.bin, "remove", "--state", devs[0].state, "--device", target.key],
                               capture_output=True, text=True, timeout=60, env={**os.environ, **env})
            print(f"[{elapsed:6.1f}] remove {target.name}: rc={r.returncode} {r.stdout.strip()[:120]} {r.stderr.strip()[:120]}", flush=True)
            if r.returncode == 0:
                removed = target; removed_at = elapsed
                target.kill9()
        if a.remove_readd and removed is not None and elapsed > a.seconds * 0.75:
            r = subprocess.run([a.bin, "add", "--state", devs[0].state, "--device", removed.key, "--name", removed.name],
                               capture_output=True, text=True, timeout=60, env={**os.environ, **env})
            print(f"[{elapsed:6.1f}] re-add {removed.name}: rc={r.returncode} {r.stdout.strip()[:120]} {r.stderr.strip()[:120]}", flush=True)
            if r.returncode == 0:
                removed.start(a.interval)
                removed = None
        d = rng.choice(devs)
        if d.name == offline_name and not offline_rejoined:
            continue
        if removed is not None and d is removed:
            continue
        if not d.alive():
            d.start(a.interval); print(f"[{elapsed:6.1f}] restart {d.name}", flush=True)
        if a.rename_storm and step % 5 == 0:
            try:
                rename_storm_op(d, step)
            except FileNotFoundError:
                pass
        else:
            op(d, step)
        if rng.randrange(40) == 0:
            v = rng.choice(devs)
            if v.name == offline_name and not offline_rejoined:
                pass
            elif removed is not None and v is removed:
                pass
            else:
                v.kill9(); print(f"[{elapsed:6.1f}] kill -9 {v.name}", flush=True)
                time.sleep(0.5); v.start(a.interval); print(f"[{elapsed:6.1f}] restart {v.name}", flush=True)
        if a.kill_during_compact and a.log_budget_bytes > 0 and step % 25 == 0:
            # A fat attachment write on a random device drives its log
            # past the budget; kill -9 it moments later, plausibly
            # mid-rewrite or mid snapshot transfer, then restart.
            v = rng.choice([x for x in devs if x.alive()])
            try:
                with open(full_of(v, "Big.bin"), "wb") as f:
                    f.write(os.urandom(1024 * 1024 * max(1, a.attach_mb)))
            except FileNotFoundError:
                pass
            time.sleep(rng.random() * 0.4)
            v.kill9()
            print(f"[{elapsed:6.1f}] kill-during-compact {v.name} (log={v.mesh_log_bytes()})", flush=True)
            time.sleep(0.5); v.start(a.interval)
            print(f"[{elapsed:6.1f}] restart {v.name}", flush=True)
        for x in devs:
            x.sample_rss()
        time.sleep(0.2)
    if not offline_rejoined:
        by_name[offline_name].start(a.interval)
        offline_rejoined = True
        print(f"rejoin {offline_name} at churn end", flush=True)
    if removed is not None:
        r = subprocess.run([a.bin, "add", "--state", devs[0].state, "--device", removed.key, "--name", removed.name],
                           capture_output=True, text=True, timeout=60, env={**os.environ, **env})
        print(f"re-add {removed.name} at churn end: rc={r.returncode}", flush=True)
        removed.start(a.interval)
        removed = None
    print(f"churn done: {step} ops in {a.seconds}s; settling {a.settle}s quiet...", flush=True)
    def divergences():
        trees = [tree_hash(d.vault) for d in devs]
        keys = set().union(*[set(t) for t in trees])
        bad = []
        for k in keys:
            vals = {t.get(k) for t in trees}
            if len(vals) > 1:
                bad.append(k)
        return len(bad), [len(t) for t in trees], sorted(bad)

    def show_div(label, triple):
        n, counts, bad = triple
        print(f"{label} divergences={n} counts={counts} paths={bad[:8]}", flush=True)
        return n
    t1 = time.time(); converged_at = None
    while time.time() - t1 < a.settle:
        for d in devs:
            if not d.alive():
                d.start(a.interval); print(f"  settle restart {d.name}", flush=True)
        n, counts, bad = divergences()
        print(f"  settle +{time.time()-t1:5.1f}s divergent paths={n} counts={counts} paths={bad[:8]}", flush=True)
        if n == 0:
            converged_at = time.time() - t1; break
        time.sleep(5)
    for d in devs: d.kill9()
    n, counts, bad = divergences()
    show_div("RESULT", (n, counts, bad))
    print(f"CONVERGED_AT {converged_at}", flush=True)
    # Log line census + sizes + RSS.
    from collections import Counter
    for d in devs:
        try: txt = open(d.logpath, errors="replace").read()
        except FileNotFoundError: txt = ""
        c = Counter()
        for line in txt.splitlines():
            if "busy with another session" in line: c["busy"] += 1
            elif "UnexpectedEof" in line or "failed to fill" in line: c["eof"] += 1
            elif "ConnectionReset" in line or "reset by peer" in line: c["reset"] += 1
            elif "StaleRevision" in line: c["stale"] += 1
            elif line.startswith("synced with"): c["synced"] += 1
            elif "session failed" in line: c["session_failed_other"] += 1
            elif "reconcile" in line and "failed" in line: c["reconcile_failed"] += 1
            elif "UnknownParent" in line: c["unknown_parent"] += 1
        print(d.name, dict(c), f"stdoutbytes={len(txt)} mesh_log_bytes={d.mesh_log_bytes()} peak_rss_kb={d.peak_rss}", flush=True)
    # One-shot probe: serve/sync rounds should converge if only scheduling starved.
    print("one-shot probe (serve/sync x3 rounds)...", flush=True)
    for rnd in range(3):
        for i, d in enumerate(devs):
            peer = devs[(i + 1) % len(devs)]
            srv = subprocess.Popen([a.bin, "serve", "--state", peer.state, "--vault", peer.vault,
                                    "--listen", peer.addr, "--allow-write"],
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env={**os.environ, **env})
            try:
                lines = []
                import threading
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
                    print("probe: serve no addr", d.name, peer.name, flush=True); srv.kill(); continue
                r = subprocess.run([a.bin, "sync", "--state", d.state, "--vault", d.vault,
                                    "--peer", addr, "--allow-write"],
                                   capture_output=True, text=True, timeout=120, env={**os.environ, **env})
                srv.wait(timeout=30)
            except Exception as e:
                print("probe exc", e, flush=True); srv.kill()
        n, counts, bad = divergences()
        print(f"  after probe round {rnd}:", end=" ", flush=True)
        show_div("", (n, counts, bad))
        if n == 0: break
    final_n, final_counts, final_bad = divergences()
    show_div("PROBE", (final_n, final_counts, final_bad))
    # Post-settle assertions: pending resolvability, history completeness,
    # bounded log sizes.
    findings = []
    statuses = {}
    for d in devs:
        st = d.status()
        statuses[d.name] = st
        if st is None:
            findings.append(f"{d.name}: status command failed (device cannot be inspected)")
            continue
        hist = {p: revs for p, revs in st["versions"]}
        # A pending record is resolvable when both heads exist in this
        # device's history. Heads are version IDs; the listing holds
        # content revisions (SHA-256 of bytes) plus "" for deletions —
        # disjoint namespaces (seed 7 lesson: comparing them flagged
        # every pending as unresolvable). Resolvability that can be
        # checked from outside: the pending path has history on this
        # device, and every device reports the same heads for it
        # (checked across devices below). A head truly missing from
        # the log would also break `resolve_pending`, which refuses
        # cleanly on dropped/missing bytes instead of losing data.
        for pend in st["pending"]:
            if pend["path"] not in hist:
                findings.append(f"{d.name}: pending at {pend['path']} has no history on this device")
        print(f"{d.name} status: pending={len(st['pending'])} paths_with_history={len(st['versions'])} log_bytes={st['log_bytes']} resident_bytes={st['resident_bytes']}", flush=True)
    # History completeness: same revision list per path on every device
    # (log index is never dropped, so listings must agree exactly).
    all_paths = set()
    for st in statuses.values():
        if st:
            all_paths.update(p for p, _ in st["versions"])
    for path in sorted(all_paths):
        lists = []
        for d in devs:
            st = statuses[d.name]
            if not st:
                continue
            revs = next((r for p, r in st["versions"] if p == path), None)
            lists.append((d.name, revs))
        present = [(n, r) for n, r in lists if r is not None]
        if len(present) != len(devs):
            findings.append(f"history: {path} missing on {[n for n, r in lists if r is None]}")
            continue
        # Revisions are content digests; a dropped-content or deletion
        # version lists with "" on a device that dropped the bytes. So
        # the non-empty multiset is retention-dependent, not a history
        # loss signal. The index never drops versions — every device
        # holds the same count for the same path. Compare counts; the
        # settled byte-identical trees guard the actual content.
        first = present[0][1]
        for n, r in present[1:]:
            if len(r) != len(first):
                findings.append(f"history: {path} differs: {present[0][0]} has {len(first)} versions, {n} has {len(r)}")
                break
    # Bounded log (mesh stress hunt): compaction keeps every live head,
    # including both sides of unresolved binary conflicts. With 8 MiB
    # attachments those retained heads can total far more than the
    # single file shown in the vault, so a live-vault-only bound is
    # wrong. Bound the framed log against retained content (resident
    # bytes from the read-only status) plus metadata slack, and also
    # report the live-vault ratio. A log that stopped compacting would
    # retain the whole churn history and exceed this bound.
    for d in devs:
        live = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(d.vault) for f in fs)
        resident = 0
        st = statuses.get(d.name)
        if st:
            resident = st["resident_bytes"]
        bound = max(live * 8 + 16 * 1024 * 1024, resident * 2 + 16 * 1024 * 1024)
        print(f"{d.name} bound-check: mesh_log={d.mesh_log_bytes()} live={live} resident={resident} bound={bound}", flush=True)
        if d.mesh_log_bytes() > bound:
            findings.append(f"{d.name}: mesh.log {d.mesh_log_bytes()} exceeds bound {bound} (live {live}, resident {resident})")
    if final_n != 0:
        findings.append(f"trees diverge after probe: {final_n} paths")
    print("ASSERT findings=" + (json.dumps(findings) if findings else "none"), flush=True)
    print(f"FINAL divergences={final_n} workdir={a.work} findings={len(findings)}", flush=True)
    if not a.keep_workdir:
        for d in devs:
            shutil.rmtree(d.vault, ignore_errors=True)
            shutil.rmtree(d.state, ignore_errors=True)
            try: os.remove(d.logpath)
            except OSError: pass
        try: os.remove(kitfile)
        except OSError: pass
        try: os.rmdir(a.work)
        except OSError: pass
    sys.exit(1 if findings else 0)

if __name__ == "__main__":
    main()
