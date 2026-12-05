#!/usr/bin/env python3
"""Compare Rust PKM search with experimental embeddings on a synthetic English vault."""

import argparse
import asyncio
import hashlib
import json
import math
import os
import time
from collections import defaultdict
from dataclasses import dataclass, replace
from pathlib import Path
from statistics import mean
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from smoke_mcp import connect

FIXTURE = Path(__file__).with_name("fixtures") / "rag_english.json"
TOP_K = 3
RANK_DEPTH = 20
RRF_K = 60


@dataclass(frozen=True)
class Passage:
    id: str
    path: str
    revision: str
    start: int
    end: int
    text: str
    cluster: str

    def citation(self):
        return {
            "path": self.path, "revision": self.revision,
            "start_byte": self.start, "end_byte": self.end,
        }


def make_vault(root, notes):
    passages = []
    for path, lines in notes.items():
        note = root / path
        note.parent.mkdir(parents=True, exist_ok=True)
        source = ("\ufeff" + "\r\n".join(lines) + "\r\n").encode()
        note.write_bytes(source)
        revision = hashlib.sha256(source).hexdigest()
        offset = 0
        for number, line in enumerate(source.decode().split("\r\n")[:-1], start=1):
            end = offset + len(line.encode())
            if not line or len(line) > 240:
                raise ValueError(f"{path}:{number} must fit in one search excerpt")
            cluster = " ".join(line.removeprefix("\ufeff").casefold().split())
            passages.append(Passage(f"{path}:{number}", path, revision, offset, end, line, cluster))
            offset = end + len(b"\r\n")
    return passages


def manifest(root):
    return {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}


async def call(client, name, arguments):
    result = await client.tool(name, arguments)
    if result.get("isError"):
        raise RuntimeError(f"{name} failed: {result.get('structuredContent')}")
    return result["structuredContent"]


async def lexical_search(client, query, passages):
    hits = []
    arguments = {"query": query, "limit": 5}
    while True:
        page = await call(client, "search", arguments)
        for hit in page["hits"]:
            location = hit["citation"]
            start, end = location["start_byte"], location["end_byte"]
            passage = next((p for p in passages[location["path"]] if p.start <= start < end <= p.end), None)
            if passage is None:
                raise RuntimeError(f"Search returned an excerpt outside the fixture lines: {location}")
            excerpt = passage.text.encode()[start - passage.start:end - passage.start].decode()
            match = replace(passage, start=start, end=end, text=excerpt)
            if location != match.citation() or hit["excerpt"] != excerpt:
                raise RuntimeError(f"Search returned a different excerpt for {passage.id}")
            hits.append(match)
        cursor = page["next_cursor"]
        if cursor is None:
            return hits
        arguments["cursor"] = cursor


def openrouter_embeddings(model, inputs, key):
    request = Request(
        "https://openrouter.ai/api/v1/embeddings",
        data=json.dumps({"model": model, "input": inputs, "encoding_format": "float"}).encode(),
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    try:
        with urlopen(request, timeout=60) as response:
            payload = json.load(response)
    except HTTPError as error:
        raise RuntimeError(f"OpenRouter embeddings returned HTTP {error.code}") from None
    except (URLError, TimeoutError):
        raise RuntimeError("Could not reach OpenRouter embeddings") from None
    rows = sorted(payload["data"], key=lambda row: row["index"])
    if [row["index"] for row in rows] != list(range(len(inputs))):
        raise RuntimeError("OpenRouter returned missing or duplicate embedding indexes")
    vectors = []
    dimension = len(rows[0]["embedding"])
    for row in rows:
        vector = row["embedding"]
        magnitude = math.hypot(*vector)
        if len(vector) != dimension or not math.isfinite(magnitude) or magnitude == 0:
            raise RuntimeError("OpenRouter returned inconsistent or unusable embeddings")
        vectors.append([value / magnitude for value in vector])
    usage = payload.get("usage", {})
    return vectors, {
        "requested_model": model, "model": payload.get("model", model), "dimension": dimension,
        "inputs": len(inputs), "prompt_tokens": usage.get("prompt_tokens"), "cost_usd": usage.get("cost"),
    }


def scoped_unique(ranking, folder):
    seen = set()
    result = []
    for passage in ranking:
        if folder and not passage.path.startswith(folder + "/"):
            continue
        if passage.cluster not in seen:
            seen.add(passage.cluster)
            result.append(passage)
    return result[:RANK_DEPTH]


def fuse(*rankings):
    scores = {}
    for ranking in rankings:
        for rank, passage in enumerate(ranking, start=1):
            prior, score = scores.get(passage.cluster, (passage, 0))
            scores[passage.cluster] = prior, score + 1 / (RRF_K + rank)
    ordered = sorted(scores.values(), key=lambda entry: (-entry[1], entry[0].id))
    return [passage for passage, _ in ordered]


async def assess(client, ranking, relevant, folder):
    hits = ranking[:TOP_K]
    matches = []
    for rank, passage in enumerate(hits, start=1):
        if folder and not passage.path.startswith(folder + "/"):
            raise RuntimeError(f"Result outside {folder}: {passage.id}")
        resolution = await call(client, "resolve_citation", passage.citation())
        if resolution != {"status": "current", "excerpt": passage.text}:
            raise RuntimeError(f"Citation failed for {passage.id}: {resolution}")
        if passage.cluster in relevant:
            matches.append(rank)
    return {
        "top": [passage.id for passage in hits],
        "hit": bool(matches) if relevant else None,
        "reciprocal_rank": (1 / matches[0] if matches else 0) if relevant else None,
        "recall": len(matches) / len(relevant) if relevant else None,
        "ndcg": sum(1 / math.log2(rank + 1) for rank in matches) / sum(
            1 / math.log2(rank + 1) for rank in range(1, min(len(relevant), TOP_K) + 1)
        ) if relevant else None,
        "verified_citations": len(hits),
    }


def summarize(rows, method):
    positive = [row[method] for row in rows if row["kind"] != "no_answer"]
    negative = [row[method] for row in rows if row["kind"] == "no_answer"]
    return {
        "hit_at_3": sum(row["hit"] for row in positive),
        "answerable_queries": len(positive),
        "mrr_at_3": round(mean(row["reciprocal_rank"] for row in positive), 3),
        "recall_at_3": round(mean(row["recall"] for row in positive), 3),
        "ndcg_at_3": round(mean(row["ndcg"] for row in positive), 3),
        "no_answer_queries_with_candidates": sum(bool(row["top"]) for row in negative),
        "no_answer_queries": len(negative),
        "verified_citations": sum(row[method]["verified_citations"] for row in rows),
    }


async def evaluate(binary, embedding_model, key):
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    queries = fixture["queries"]
    methods = ["lexical"]
    embedding_info = None
    with TemporaryDirectory(prefix="pkm-rag-") as directory:
        root = Path(directory)
        passages = make_vault(root, fixture["notes"])
        original = manifest(root)
        locations = defaultdict(list)
        for passage in passages:
            locations[passage.path].append(passage)
        by_id = {p.id: p for p in passages}

        if embedding_model:
            inputs = [p.text.removeprefix("\ufeff") for p in passages] + [query["text"] for query in queries]
            started = time.monotonic()
            vectors, embedding_info = openrouter_embeddings(embedding_model, inputs, key)
            embedding_info["request_seconds"] = round(time.monotonic() - started, 2)
            document_vectors = vectors[:len(passages)]
            query_vectors = vectors[len(passages):]
            methods.extend(("dense", "hybrid"))

        rows = []
        async with connect([binary, "{vault}"], root) as client:
            for index, query in enumerate(queries):
                folder = query.get("folder")
                relevant = {by_id[identifier].cluster for identifier in query["relevant"]}
                row = {"id": query["id"], "kind": query["kind"]}
                lexical = scoped_unique(
                    await lexical_search(client, query["text"], locations), folder,
                )
                row["lexical"] = await assess(client, lexical, relevant, folder)
                if embedding_model:
                    vector = query_vectors[index]
                    similarities = [
                        (sum(a * b for a, b in zip(vector, document)), passage)
                        for passage, document in zip(passages, document_vectors)
                    ]
                    dense = scoped_unique(
                        [passage for _, passage in sorted(
                            similarities, key=lambda entry: (-entry[0], entry[1].id),
                        )],
                        folder,
                    )
                    row["dense"] = await assess(client, dense, relevant, folder)
                    row["hybrid"] = await assess(client, fuse(lexical, dense), relevant, folder)
                rows.append(row)

            if original != manifest(root):
                raise RuntimeError("Retrieval altered the fixture")
            passage = next(iter(passages))
            note = root / passage.path
            note.write_bytes(original[note.relative_to(root)] + b"\r\nEdited externally.\r\n")
            stale = await call(client, "resolve_citation", passage.citation())
            if stale["status"] != "stale":
                raise RuntimeError("An external change did not invalidate its previous citation")

    return {
        "notes": len(fixture["notes"]), "passages": len(passages), "queries": len(rows),
        "embeddings": embedding_info, "stale_citation_check": "passed",
        "summary": {method: summarize(rows, method) for method in methods}, "per_query": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", help="Path to the pkm-mcp executable")
    parser.add_argument("--embedding-model", help="Use this OpenRouter model for dense and hybrid search")
    args = parser.parse_args()
    key = os.environ.get("OPENROUTER_API_KEY")
    if args.embedding_model and not key:
        parser.error("--embedding-model requires OPENROUTER_API_KEY")
    try:
        report = asyncio.run(evaluate(args.binary, args.embedding_model, key))
    except RuntimeError as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
