#!/usr/bin/env python3
"""Measure MCP list_tags on the 2,000-note synthetic vault of search_latency.py.

Example: python3 scripts/tag_tree_latency.py target/release/pkm-mcp --notes 2000

The vault is generated deterministically and removed afterwards. Every note
gets a nested inline tag (#project/<topic>/<place>, #area/<folder>), and every
third note also gets the frontmatter tag status/open. The server runs
read-only with lexical search, so no embedding model loads. The first
list_tags call is cold (a new process); the next calls reuse the per-note tag
cache. Prefix calls use "project".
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
from search_latency import PLACES, generate  # noqa: E402
from smoke_mcp import Client  # noqa: E402


def add_tags(root, seed=11):
    """Append deterministic nested tags to every note in the vault."""
    rng = random.Random(seed)
    paths = sorted(root.rglob("*.md"))
    for index, path in enumerate(paths):
        lines = path.read_text(encoding="utf-8").rstrip("\n").split("\n")
        if index % 3 == 0:
            at = next(i for i, line in enumerate(lines) if line.startswith("updated: ")) + 1
            lines.insert(at, "tags: [status/open]")
        topic = path.name.split("-")[0]
        place = rng.choice(PLACES).replace(" ", "-")
        folder = path.parent.name.lower()
        path.write_text("\n".join(lines) + f"\n\nTags: #project/{topic}/{place} #area/{folder}\n",
                        encoding="utf-8")
    return len(paths)


async def timed_list_tags(client, arguments):
    begin = time.monotonic()
    result = await client.tool("list_tags", arguments)
    elapsed_ms = (time.monotonic() - begin) * 1000
    assert not result.get("isError"), result
    return elapsed_ms, result["structuredContent"]


async def measure(binary, vault, notes, warm_calls=5):
    env = dict(os.environ, PKM_INDEX_CACHE="off", PKM_SEARCH="bm25")
    process = await asyncio.create_subprocess_exec(
        binary, str(vault), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, env=env, limit=1 << 24)
    client = Client(process)
    try:
        await client.result("initialize", {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "rust-pkm-tag-latency", "version": "0.1.0"}})
        await client.send({"method": "notifications/initialized"})
        cold_ms, tree = await timed_list_tags(client, {})
        assert tree["tagged_notes"] == notes, tree["tagged_notes"]
        project = next(node for node in tree["tags"] if node["name"] == "project")
        assert project["total_notes"] == notes, project["total_notes"]
        warm = [(await timed_list_tags(client, {}))[0] for _ in range(warm_calls)]
        prefix = []
        for _ in range(warm_calls):
            elapsed_ms, subtree = await timed_list_tags(client, {"prefix": "project"})
            assert [node["name"] for node in subtree["tags"]] == ["project"], subtree
            prefix.append(elapsed_ms)
    finally:
        process.stdin.close()
        await process.wait()
    assert process.returncode == 0, process.returncode
    return {
        "root_tags": len(tree["tags"]),
        "tagged_notes": tree["tagged_notes"],
        "cold_ms": round(cold_ms, 1),
        "warm_median_ms": round(statistics.median(warm), 1),
        "warm_max_ms": round(max(warm), 1),
        "prefix_median_ms": round(statistics.median(prefix), 1),
        "prefix_max_ms": round(max(prefix), 1),
    }


async def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("binary")
    parser.add_argument("--notes", type=int, default=2000)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="pkm-tag-latency-") as scratch:
        vault = Path(scratch, "vault")
        vault.mkdir()
        generate(vault, args.notes)
        add_tags(vault)
        report = {"notes": args.notes}
        report.update(await measure(args.binary, vault, args.notes))
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
