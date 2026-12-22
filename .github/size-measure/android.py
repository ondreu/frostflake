"""Cold start and installed size on an emulator: python3 android.py ROUNDS STARTS label=apk ..."""
import re, statistics, subprocess, sys, time
rounds, starts = int(sys.argv[1]), int(sys.argv[2]); apks = [a.split("=", 1) for a in sys.argv[3:]]
PKG = "cz.frostflake.desktop"
def adb(*a, **k): return subprocess.run(["adb", *a], capture_output=True, text=k.pop("text", True), timeout=180, **k)
def sh(c): return adb("shell", c).stdout.strip()
def button():
    """Sampled pixels in the colour of the welcome screen's first button."""
    raw = adb("exec-out", "screencap", text=False).stdout[16:]
    px = [raw[i:i + 3] for i in range(0, len(raw) - 3, 4 * 37)]
    return sum(abs(p[0] - 214) < 6 and abs(p[1] - 238) < 6 and abs(p[2] - 244) < 6 for p in px)
rows = {l: {"install": [], "drawn": [], "content": [], "size": None} for l, _ in apks}
def launch(shot=None):
    sh(f"am force-stop {PKG}"); time.sleep(1); sh("sync; echo 3 > /proc/sys/vm/drop_caches"); time.sleep(1)
    t = time.monotonic(); p = subprocess.Popen(["adb", "shell", f"am start -W -n {PKG}/.MainActivity"], stdout=subprocess.PIPE, text=True)
    content = None
    while time.monotonic() - t < 60:
        if button() >= 200 and p.poll() is not None and PKG in sh("dumpsys window | grep mCurrentFocus"): content = time.monotonic() - t; break
    text = p.communicate()[0]
    if shot:
        time.sleep(2); open(shot, "wb").write(adb("exec-out", "screencap", "-p", text=False).stdout)
    m = re.search(r"TotalTime: (\d+)", text)
    return (int(m[1]) if m else None), content, re.search(r"LaunchState: (\w+)", text)
for r in range(rounds):
    for label, apk in apks:
        adb("uninstall", PKG); t = time.monotonic(); res = adb("install", apk); rows[label]["install"].append(time.monotonic() - t)
        assert "Success" in res.stdout, (label, res.stdout, res.stderr)
        base = sh(f"pm path {PKG}").removeprefix("package:").rsplit("/", 1)[0]
        rows[label]["size"] = sh(f"du -sk {base}"); print(label, sh(f"find {base} -type f -exec ls -l {{}} +"), flush=True)
        launch(f"shots/android-{label}.png")
        for i in range(starts):
            total, content, state = launch(); print(r, label, total, content, state and state[1], flush=True)
            if total: rows[label]["drawn"].append(total)
            if content: rows[label]["content"].append(content)
for l, v in rows.items():
    print(f"RESULT android {l}: first frame median {statistics.median(v['drawn'])}ms, content median {statistics.median(v['content'] or [0]):.2f}s n={len(v['drawn'])}, install median {statistics.median(v['install']):.1f}s, installed {v['size']}")
