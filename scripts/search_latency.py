#!/usr/bin/env python3
"""Measure MCP search warm-up, query latency, and memory on a large synthetic vault.

Example: python3 scripts/search_latency.py target/release/pkm-mcp --notes 2000

The vault is generated deterministically in English and removed afterwards,
as is the persistent vector cache (PKM_INDEX_CACHE). The script starts the
server twice: a cold start embeds every passage, and a warm start must load
the vectors from the cache. It needs the model from scripts/fetch_model.sh.
Pass --bm25 to measure lexical search only.
"""

import argparse
import asyncio
import json
import os
import random
import statistics
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent))
from smoke_mcp import Client  # noqa: E402

TOPICS = ["pump", "freezer", "centrifuge", "plasmid", "ethanol", "antibody", "heating",
          "backup", "invoice", "ticket", "visitor", "spill", "laser", "printer", "badge"]
PLACES = ["basement", "cold room", "lab 2", "office", "loading dock", "roof", "corridor"]
ACTIONS = ["was checked", "needs a new filter", "is noisy again", "moved to a new shelf",
           "failed the weekly test", "was replaced", "is booked for Friday", "got a new label"]
PEOPLE = ["Okafor", "Novak", "Lindqvist", "Haddad", "Moreau", "Tanaka", "Silva"]
QUERIES = ["noisy pump in the basement", "who replaced the freezer filter",
           "centrifuge booking on Friday", "plasmid storage temperature",
           "ethanol in the cold room", "badge for a visitor", "laser safety test failed",
           "printer moved to a new shelf", "heating schedule at night", "backup of antibodies"]


def generate(root, notes, seed=7):
    rng = random.Random(seed)
    passages = 0
    for index in range(notes):
        topic = rng.choice(TOPICS)
        folder = root / rng.choice(["Research", "Ops", "Daily", "Archive", "Projects"])
        folder.mkdir(parents=True, exist_ok=True)
        lines = ["---", f"updated: 2026-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}",
                 "---", f"# {topic.title()} note {index}", ""]
        for section in range(rng.randint(2, 4)):
            lines.append(f"## {rng.choice(PLACES).title()} {section}")
            for _ in range(rng.randint(2, 4)):
                lines.append(f"The {topic} in the {rng.choice(PLACES)} {rng.choice(ACTIONS)}; "
                             f"{rng.choice(PEOPLE)} logged ticket OPS-{rng.randint(10, 9999)}.")
                passages += 1
            lines.append("")
        (folder / f"{topic}-{index:05d}.md").write_text("\n".join(lines), encoding="utf-8")
    return passages


def peak_rss_mib(pid):
    try:
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) / 1024
    except OSError:
        pass
    return None


async def run(binary, vault, env, queries, warm_timeout):
    started = time.monotonic()
    process = await asyncio.create_subprocess_exec(
        binary, str(vault), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE, env=env, limit=1 << 24)
    log, ready = [], asyncio.Event()
    warm_seconds = None

    async def read_stderr():
        nonlocal warm_seconds
        while line := await process.stderr.readline():
            text = line.decode(errors="replace").rstrip()
            log.append(text)
            if "search index ready" in text or "embedding failed" in text:
                warm_seconds = time.monotonic() - started
                ready.set()
            if "search ranking bm25" in text:
                ready.set()

    reader = asyncio.create_task(read_stderr())
    client = Client(process)
    try:
        await client.result("initialize", {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "rust-pkm-latency", "version": "0.1.0"}})
        await client.send({"method": "notifications/initialized"})
        await asyncio.wait_for(ready.wait(), timeout=warm_timeout)
        latencies, ranking = [], None
        for query in queries:
            begin = time.monotonic()
            result = await client.tool("search", {"query": query, "limit": 5})
            latencies.append((time.monotonic() - begin) * 1000)
            page = result.get("structuredContent") or json.loads(result["content"][0]["text"])
            ranking = page["ranking"]
        return {
            "warm_up_s": round(warm_seconds, 2) if warm_seconds is not None else None,
            "ranking": ranking,
            "query_ms_p50": round(statistics.median(latencies), 1),
            "query_ms_max": round(max(latencies), 1),
            "peak_rss_mib": peak_rss_mib(process.pid),
            "log": [line for line in log if "pkm-mcp:" in line],
        }
    finally:
        process.stdin.close()
        await process.wait()
        reader.cancel()


async def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("binary")
    parser.add_argument("--notes", type=int, default=2000)
    parser.add_argument("--bm25", action="store_true")
    parser.add_argument("--warm-timeout", type=float, default=1800)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="pkm-latency-") as scratch:
        vault, cache = Path(scratch, "vault"), Path(scratch, "index")
        vault.mkdir()
        passages = generate(vault, args.notes)
        env = dict(os.environ, PKM_INDEX_CACHE=str(cache))
        if args.bm25:
            env["PKM_SEARCH"] = "bm25"
        else:
            env.pop("PKM_SEARCH", None)
        report = {"notes": args.notes, "passages": passages}
        queries = QUERIES * 2
        report["cold"] = await run(args.binary, vault, env, queries, args.warm_timeout)
        report["warm"] = await run(args.binary, vault, env, queries, args.warm_timeout)
        report["index_bytes"] = sum(f.stat().st_size for f in cache.rglob("*") if f.is_file())
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
