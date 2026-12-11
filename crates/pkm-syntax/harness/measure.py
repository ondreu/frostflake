"""Measure release parser latency and memory in native code and in Chromium.

Build pkm-syntax's measure_syntax example natively and for wasm32-unknown-unknown.
Set NODE_PATH to the directory containing playwright-core or playwright.
"""
import argparse
import base64
import json
import os
import runpy
import statistics
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
A0 = runpy.run_path(str(HERE.parent / "spike/measure.py"))
RUNS = 11


def native(binary, source, runs, mode="cold"):
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen([binary, str(runs), str(len(source)), mode], stdin=subprocess.PIPE, stdout=output)
        child.stdin.write(source)
        child.stdin.close()
        _, status, usage = os.wait4(child.pid, 0)
        child.returncode = os.waitstatus_to_exitcode(status)
        if child.returncode != 0:
            raise RuntimeError(f"Native probe exited with {child.returncode}")
        output.seek(0)
        setup, *lines = [line.split() for line in output.read().decode().splitlines()]
    allocation, input_read, empty_parse = map(float, setup)
    tokens = int(lines[0][0])
    assert all(int(line[0]) == tokens for line in lines)
    warm = [float(line[1]) for line in lines[1:]]
    return {
        "tokens": tokens,
        "input_alloc_ms": allocation,
        "input_read_ms": input_read,
        "empty_parse_ms": empty_parse if mode == "primed" else None,
        "cold_ms": float(lines[0][1]),
        "warm_median_ms": statistics.median(warm) if warm else None,
        "peak_rss_kib": usage.ru_maxrss,
    }


def b64(data):
    return base64.b64encode(data).decode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-dir", type=Path, default=Path("target"))
    parser.add_argument("--chromium")
    args = parser.parse_args()
    binary = args.target_dir / "release/examples/measure_syntax"
    wasm = args.target_dir / "wasm32-unknown-unknown/release/examples/measure_syntax.wasm"
    sources = {
        name: source for name, source in A0["inputs"]().items()
        if name in {"normal-1mb", "pathological-1mb", "depth-256", "depth-256-1mb"}
    }
    results = {
        name: {"bytes": len(source), "native": native(binary, source, RUNS)}
        for name, source in sources.items()
    }
    for name, source in sources.items():
        primed = native(binary, source, 1, "primed")
        results[name]["native"]["empty_parse_ms"] = primed["empty_parse_ms"]
        results[name]["native"]["first_after_empty_ms"] = primed["cold_ms"]
    request = {
        "wasm": b64(wasm.read_bytes()),
        "sources": {name: b64(data) for name, data in sources.items()},
        "runs": RUNS,
    }
    command = ["node", str(HERE / "measure-chromium.cjs")]
    if args.chromium:
        command.append(args.chromium)
    chromium = subprocess.run(
        command, input=json.dumps(request), check=True, stdout=subprocess.PIPE, text=True, timeout=120
    )
    browser = json.loads(chromium.stdout)
    assert browser["imports"] == []
    for name in sources:
        results[name]["chromium"] = browser["results"][name]
        assert results[name]["chromium"]["tokens"] == results[name]["native"]["tokens"], name
    print(json.dumps({"chromium": browser["version"], "cases": results}, indent=2))


if __name__ == "__main__":
    main()
