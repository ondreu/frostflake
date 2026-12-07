"""Run the A2 syntax latency gates and the checkpoint regression guard.

Every input is synthetic and generated here. The CommonMark cases are the
active cases of cmark 0.31.2 `test/pathological_tests.py`; the gate inputs
match `crates/pkm-syntax/spike/measure.py` byte for byte. The checkpoint
baseline is the A2 checkpoint (b39df91) measured on the session container
(Intel Xeon Platinum 8573C, two-CPU quota); the benchmark fails a case when
its warm time exceeds twice that baseline (and never below a small floor, so
sub-millisecond cases do not flake).

Run through `scripts/syntax_bench.sh`, which builds the native and WASM
probes: `scripts/syntax_bench.sh [--native-only] [--chromium PATH]`.
"""

import argparse
import base64
import itertools
import json
import os
import platform
import runpy
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent.parent
BASELINE = HERE / "syntax-bench-baseline.json"

# cmark 0.31.2 test/pathological_tests.py, active cases. The byte sizes are
# asserted against the A2 checkpoint record in docs/verification.md.
def cmark_cases():
    def collisions():
        count = 25_000
        refmap = 16

        def bad(ref):
            h = 0
            for c in ref:
                h = (ord(c) + ((h << 6) & 0xFFFFFFFF) + ((h << 16) & 0xFFFFFFFF) - h) & 0xFFFFFFFF
            return h % refmap == 0

        keys = (f"x{index}" for index in itertools.count())
        found = itertools.islice((key for key in keys if bad(key)), count)
        bad_key = next(found)
        return "".join(f"[{key}]: /url\n\n[{bad_key}]\n\n" for key in found)

    cases = {
        "nested strong emph": ("*a **a " * 32_500) + "b" + (" a** a*" * 32_500),
        "many emph closers with no openers": "a_ " * 32_500,
        "many emph openers with no closers": "_a " * 32_500,
        "many link closers with no openers": "a]" * 32_500,
        "many link openers with no closers": "[a" * 32_500,
        "mismatched openers and closers": "*a_ " * 25_000,
        "issue #389": "*a " * 20_000 + "_a*_ " * 20_000,
        "openers and closers multiple of 3": "a**b" + "c* " * 25_000,
        "link openers and emph closers": "[ a_" * 25_000,
        "pattern [ (]( repeated": "[ (](" * 40_000,
        "pattern ![[]() repeated": "![[]()" * 160_000,
        "hard link/emph case": "**x [a*b**c*](d)",
        "nested brackets": "[" * 25_000 + "a" + "]" * 25_000,
        "nested block quotes": "> " * 25_000 + "a",
        "deeply nested lists": "".join("  " * x + "* a\n" for x in range(0, 500)),
        "U+0000 in input": "abc\u0000de\u0000",
        "backticks": "".join("e" + "`" * x for x in range(1, 2_500)),
        "unclosed links A": "[a](<b" * 30_000,
        "unclosed links B": "[a](b" * 30_000,
        "unclosed <!--": "</" + "<!--" * 300_000,
        "empty lines in deeply nested lists": "- " * 30_000 + "x" + "\n" * 30_000,
        "empty lines in deeply nested lists in blockquote": "> " + "- " * 30_000 + "x\n" + ">\n" * 30_000,
        "emph in deep blockquote": ">" * 100_000 + "a*" * 100_000,
        "reference collisions": collisions(),
        "nested inlines": "*" * 20_000 + "a" + "*" * 20_000,
    }
    sizes = {
        "nested strong emph": 455_001,
        "many emph closers with no openers": 97_500,
        "many emph openers with no closers": 97_500,
        "many link closers with no openers": 65_000,
        "many link openers with no closers": 65_000,
        "mismatched openers and closers": 100_000,
        "issue #389": 160_000,
        "openers and closers multiple of 3": 75_004,
        "link openers and emph closers": 100_000,
        "pattern [ (]( repeated": 200_000,
        "pattern ![[]() repeated": 960_000,
        "hard link/emph case": 16,
        "nested brackets": 50_001,
        "nested block quotes": 50_001,
        "deeply nested lists": 251_500,
        "U+0000 in input": 7,
        "backticks": 3_126_249,
        "unclosed links A": 180_000,
        "unclosed links B": 150_000,
        "unclosed <!--": 1_200_002,
        "empty lines in deeply nested lists": 90_001,
        "empty lines in deeply nested lists in blockquote": 120_004,
        "emph in deep blockquote": 300_000,
        "reference collisions": 568_036,
        "nested inlines": 40_001,
    }
    for name, text in cases.items():
        data = text.encode()
        assert len(data) == sizes[name], (name, len(data), sizes[name])
    return {name: text.encode() for name, text in cases.items()}


# Two extension scanners from the A2 profile, at the sizes recorded then.
def extension_cases():
    same_line = "Visible %% hidden %% " * 47_619  # 999,999 bytes
    fields = "[a:: b]" * 7_145  # 50,015 bytes
    assert len(same_line.encode()) == 999_999
    assert len(fields.encode()) == 50_015
    return {"same-line comments": same_line.encode(), "nested inline fields": fields.encode()}


def gate_inputs():
    a0 = runpy.run_path(str(HERE / "../spike/measure.py"))
    inputs = a0["inputs"]()
    return {
        name: inputs[name]
        for name in ("normal-1mb", "pathological-1mb", "depth-256", "depth-256-1mb", "record-limit")
    }


def native(binary, source, runs):
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen(
            [str(binary), str(runs), str(len(source)), "cold"],
            stdin=subprocess.PIPE,
            stdout=output,
        )
        assert child.stdin is not None
        child.stdin.write(source)
        child.stdin.close()
        _, status, usage = os.wait4(child.pid, 0)
        child.returncode = os.waitstatus_to_exitcode(status)
        if child.returncode != 0:
            raise RuntimeError(f"the native probe exited with {child.returncode}")
        output.seek(0)
        _, *lines = [line.split() for line in output.read().decode().splitlines()]
    tokens = int(lines[0][0])
    warm = [float(line[1]) for line in lines[1:]]
    return {
        "tokens": tokens,
        "cold_ms": float(lines[0][1]),
        "warm_median_ms": statistics.median(warm) if warm else None,
        "peak_rss_kib": usage.ru_maxrss,
    }


def chromium(wasm, sources, runs, executable):
    request = {
        "wasm": base64.b64encode(wasm.read_bytes()).decode(),
        "sources": {name: base64.b64encode(data).decode() for name, data in sources.items()},
        "runs": runs,
    }
    command = ["node", str(HERE / "measure-chromium.cjs")]
    if executable:
        command.append(executable)
    result = subprocess.run(
        command, input=json.dumps(request), check=True, stdout=subprocess.PIPE, text=True, timeout=300,
    )
    output = json.loads(result.stdout)
    assert output["imports"] == [], output["imports"]
    return output


def machine():
    model = platform.processor() or platform.machine()
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                model = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    return {
        "cpu": model,
        "cores": os.cpu_count(),
        "platform": platform.platform(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target-dir", type=Path, default=ROOT / "target")
    parser.add_argument("--native-only", action="store_true")
    parser.add_argument("--chromium")
    parser.add_argument("--json", type=Path)
    parser.add_argument("--commit", default="")
    args = parser.parse_args()

    baseline = json.loads(BASELINE.read_text())
    factor = float(baseline["factor"])
    floor = float(baseline["floor_ms"])
    cases = cmark_cases() | extension_cases() | gate_inputs()
    order = list(cmark_cases()) + list(extension_cases()) + list(gate_inputs())
    binary = args.target_dir / "release/examples/measure_syntax"
    if not binary.exists():
        sys.exit(f"missing {binary}; run scripts/syntax_bench.sh")
    wasm = args.target_dir / "wasm32-unknown-unknown/release/examples/measure_syntax.wasm"

    results = {}
    failures = []
    for name in order:
        source = cases[name]
        try:
            result = native(binary, source, 4)
        except Exception as error:  # noqa: BLE001 - report, do not stop the sweep
            failures.append(f"{name}: {error}")
            results[name] = {"error": str(error)}
            continue
        result["bytes"] = len(source)
        results[name] = {"native": result}
        warm = result["warm_median_ms"]
        cold = result["cold_ms"]
        if name == "normal-1mb":
            if warm >= 100.0:
                failures.append(f"{name}: native warm {warm:.1f} ms is over the 100 ms gate")
        elif warm >= 500.0:
            failures.append(f"{name}: native warm {warm:.1f} ms is over the 500 ms gate")
        if name != "normal-1mb" and cold >= 1_000.0:
            failures.append(f"{name}: native cold {cold:.1f} ms is over the 1 s gate")
        expected = baseline["native_warm_ms"].get(name)
        if expected is not None:
            limit = max(factor * float(expected), floor)
            if warm > limit:
                failures.append(
                    f"{name}: native warm {warm:.1f} ms is over twice the checkpoint "
                    f"({expected:.1f} ms -> limit {limit:.1f} ms)"
                )

    browser = None
    if not args.native_only:
        if not wasm.exists():
            failures.append(f"missing {wasm}; run scripts/syntax_bench.sh without --native-only")
        else:
            gate = {name: cases[name] for name in ("normal-1mb", "pathological-1mb", "depth-256", "depth-256-1mb")}
            browser = chromium(wasm, gate, 7, args.chromium)
            for name, result in browser["results"].items():
                results[name]["chromium"] = result
                warm = result["warm_median_ms"]
                if name == "normal-1mb" and warm >= 150.0:
                    failures.append(f"{name}: WASM warm {warm:.1f} ms is over the 150 ms gate")
                expected = baseline["wasm_warm_ms"].get(name)
                if expected is not None and warm > max(factor * float(expected), floor):
                    failures.append(
                        f"{name}: WASM warm {warm:.1f} ms is over twice the checkpoint "
                        f"({expected:.1f} ms -> limit {max(factor * float(expected), floor):.1f} ms)"
                    )

    report = {
        "commit": args.commit,
        "measured": {
            "machine": machine(),
            "baseline": baseline["commit"],
            "runs": 4,
        },
        "cases": results,
        "failures": failures,
    }
    if args.json:
        args.json.write_text(json.dumps(report, indent=2) + "\n")

    print("| Input | Bytes | Native cold (ms) | Native warm (ms) | WASM cold (ms) | WASM warm (ms) |")
    print("| --- | ---: | ---: | ---: | ---: | ---: |")
    for name in order:
        entry = results[name]
        if "error" in entry:
            print(f"| {name} | — | error | error | — | — |")
            continue
        native_result = entry["native"]
        browser_result = entry.get("chromium")
        wasm_cold = f"{browser_result['cold_ms']:.1f}" if browser_result else "—"
        wasm_warm = f"{browser_result['warm_median_ms']:.1f}" if browser_result else "—"
        print(
            f"| {name} | {native_result['bytes']:,} | {native_result['cold_ms']:.1f} | "
            f"{native_result['warm_median_ms']:.1f} | {wasm_cold} | {wasm_warm} |"
        )
    if browser:
        print(f"\nChromium: {browser['version']}")
    print(f"\nMachine: {report['measured']['machine']['cpu']}, {report['measured']['machine']['cores']} CPUs")
    if failures:
        print("\nFAIL")
        for failure in failures:
            print(f"- {failure}")
        return 1
    print("\nPASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
