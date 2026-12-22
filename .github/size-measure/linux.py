"""Cold start of Linux builds under Xvfb: python3 linux.py RUNS label=/abs/program ..."""
import json, os, signal, statistics, struct, subprocess, sys, tempfile, time
runs = int(sys.argv[1]); apps = [a.split("=", 1) for a in sys.argv[2:]]
def colours():
    raw = subprocess.run(["xwd", "-root", "-silent"], capture_output=True).stdout
    if not raw: return 0
    head = struct.unpack(">25I", raw[:100]); start = head[0] + head[19] * 12
    px = memoryview(raw)[start:start + (len(raw) - start) // 4 * 4].cast("I")
    return len(set(px[::61]))
def start(label, program, home, shot=None):
    subprocess.run("sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null", shell=True, check=True)
    env = {**os.environ, "HOME": home, "XDG_DATA_HOME": home + "/data", "XDG_CONFIG_HOME": home + "/config", "XDG_CACHE_HOME": home + "/cache", "GDK_BACKEND": "x11", "DBUS_SESSION_BUS_ADDRESS": os.environ["PROBE_BUS"]}
    t = time.monotonic(); p = subprocess.Popen([program], env=env, stdout=subprocess.DEVNULL, stderr=open(f"/tmp/{label}.err", "w"), start_new_session=True)
    window = ready = None; seen = []
    while time.monotonic() - t < 60:
        n = colours(); now = time.monotonic() - t; seen.append((round(now, 2), n))
        if window is None and n > 1: window = now
        if n >= 25: ready = now; break
        if p.poll() is not None: break
        time.sleep(0.02)
    if shot: time.sleep(2); subprocess.run(["import", "-window", "root", shot])
    try: os.killpg(p.pid, signal.SIGTERM); p.wait(10)
    except Exception: os.killpg(p.pid, signal.SIGKILL)
    subprocess.run(["pkill", "-f", "WebKit"]); time.sleep(1.5)
    if ready is None: print(label, "never ready", seen[-5:], open(f"/tmp/{label}.err").read()[-800:], flush=True)
    return window, ready
out = {l: [] for l, _ in apps}; homes = {l: tempfile.mkdtemp() for l, _ in apps}
for l, p in apps: start(l, p, homes[l], f"shots/{l}.png")
for i in range(runs):
    for l, p in apps:
        r = start(l, p, homes[l]); out[l].append(r); print(i, l, r, flush=True)
for l, rows in out.items():
    w = [a for a, b in rows if a]; r = [b for a, b in rows if b]
    if r: print(f"RESULT linux {l}: window median {statistics.median(w):.2f}s, content median {statistics.median(r):.2f}s min {min(r):.2f} max {max(r):.2f} n={len(r)}")
json.dump(out, open("linux.json", "w"))
