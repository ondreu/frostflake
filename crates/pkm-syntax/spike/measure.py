"""Measure the standalone offset projection in native code and in Chromium."""
import argparse
import base64
import json
import os
import shutil
import statistics
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SIZE = 1_000_000
RUNS = 11


def exact_size(chunk):
    repeats = SIZE // len(chunk)
    return chunk * repeats + b" " * (SIZE - len(chunk) * repeats)


def inputs():
    note = b"""# Meeting notes

Review the draft and [open the plan](/plan). Note the **next step**.

- [x] Send the draft.
- [ ] Read the feedback.

> Check the examples before the review.

"""
    # Scaled versions of three cmark 0.31.2 pathological_tests.py inputs:
    # nested strong emph, link openers and emph closers, and unclosed links A.
    pathological = (
        b"*a **a " * 2048 + b"b" + b" a** a*" * 2048 + b"\n\n"
        + b"[ a_" * 2048 + b"\n\n"
        + b"[a](<b" * 2048 + b"\n\n"
    )
    # A 256-deep variant of the cmark nested block quotes case.
    deep = b"> " * 256 + b"Text\n\n"
    return {path.name: path.read_bytes() for path in sorted((HERE / "corpus").iterdir())} | {
        "normal-1mb": exact_size(note),
        "pathological-1mb": exact_size(pathological),
        "depth-256": deep,
        "depth-256-1mb": exact_size(deep),
        "record-limit": b"\n" * 1_000_001,
    }


def native_probe(binary, source, runs):
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen([binary, str(runs)], stdin=subprocess.PIPE, stdout=output)
        child.stdin.write(source)
        child.stdin.close()
        _, status, usage = os.wait4(child.pid, 0)
        child.returncode = os.waitstatus_to_exitcode(status)
        if child.returncode != 0:
            raise RuntimeError(f"Native probe exited with {child.returncode}")
        output.seek(0)
        lines = [line.split() for line in output.read().decode().splitlines()]
    digest, records, limited, _ = lines[0]
    assert all(line[:3] == lines[0][:3] for line in lines)
    return {
        "hash": digest,
        "records": int(records),
        "limited": limited == "true",
        "cold_ms": float(lines[0][3]),
        "warm_median_ms": statistics.median(float(line[3]) for line in lines[1:]) if runs > 1 else None,
        "peak_rss_kib": usage.ru_maxrss,
    }


def b64(data):
    return base64.b64encode(data).decode()


def chromium_probe(chromium, wasm, sources):
    request = {
        "wasm": b64(wasm),
        "sources": {name: b64(data) for name, data in sources.items()},
        "runs": RUNS,
    }
    result = subprocess.run(
        ["node", str(HERE / "measure-chromium.cjs"), chromium],
        input=json.dumps(request), check=True, stdout=subprocess.PIPE, text=True, timeout=60,
    )
    return json.loads(result.stdout)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", default=shutil.which("chromium"), required=shutil.which("chromium") is None)
    args = parser.parse_args()
    wasm = (HERE / "target/wasm32-unknown-unknown/release/pkm_syntax_spike.wasm").read_bytes()
    native = HERE / "target/release/pkm-syntax-spike"
    sources = inputs()
    results = {
        name: {"bytes": len(source), "native": native_probe(native, source, RUNS if len(source) >= SIZE else 1)}
        for name, source in sources.items()
    }
    chromium = chromium_probe(args.chromium, wasm, sources)
    assert chromium["imports"] == []
    for name, case in results.items():
        case["chromium"] = chromium["results"][name]
        assert case["native"]["hash"] == case["chromium"]["hash"], name
    print(json.dumps({"wasm_bytes": len(wasm), "cases": results}, indent=2))
