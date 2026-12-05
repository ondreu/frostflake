#!/usr/bin/env python3
"""Compare Rust PKM search with BM25 and experimental embeddings on a synthetic English vault.

Rankings: the current MCP `search` tool, a BM25 comparator, and for each embedding
source a dense ranking plus a hybrid that fuses BM25 and dense with reciprocal
rank fusion. Embeddings come from OpenRouter (`--embedding-model`) or from small
local ONNX models (`--local-model`, see local_embeddings.py).
"""

import argparse
import asyncio
import hashlib
import json
import math
import os
import random
import re
import subprocess
import sys
import time
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, replace
from pathlib import Path
from statistics import mean
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from smoke_mcp import connect

FIXTURE = Path(__file__).with_name("fixtures") / "rag_english.json"
LOCAL_EMBEDDINGS = Path(__file__).with_name("local_embeddings.py")
TOP_K = 3
DEEP_K = 10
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


STOPWORDS = set("""
a an and are as at be by can do does for from how i if in is it of on or should the to
was what when where which who why with
""".split())
TOKEN = re.compile(r"\w+(?:[-.]\w+)*")


def fold(text):
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(character for character in decomposed if not unicodedata.combining(character))


def stem(word):
    """A light English suffix stripper; enough to match common inflections."""
    if word.endswith("ies") and len(word) > 4:
        word = word[:-3] + "y"
    elif word.endswith(("sses", "shes", "ches", "xes", "zes")):
        word = word[:-2]
    elif word.endswith("s") and not word.endswith("ss") and len(word) > 3:
        word = word[:-1]
    for suffix in ("ing", "ed"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 3:
            word = word[: -len(suffix)]
            break
    if word.endswith("e") and len(word) > 4:
        word = word[:-1]
    return word


def bm25_tokens(text):
    """Case- and accent-folded terms. Tokens with digits stay whole so identifiers match exactly."""
    terms = []
    for token in TOKEN.findall(fold(text)):
        if any(character.isdigit() for character in token):
            terms.append(token)
            continue
        for word in re.split(r"[-.]", token):
            if word and word not in STOPWORDS:
                terms.append(stem(word))
    return terms


class Bm25:
    def __init__(self, passages, k1=1.2, b=0.75):
        self.passages = passages
        self.documents = [bm25_tokens(passage.text) for passage in passages]
        self.average = mean(len(document) for document in self.documents)
        frequency = defaultdict(int)
        for document in self.documents:
            for term in set(document):
                frequency[term] += 1
        count = len(self.documents)
        self.idf = {term: math.log(1 + (count - n + 0.5) / (n + 0.5)) for term, n in frequency.items()}
        self.k1, self.b = k1, b

    def rank(self, query):
        terms = bm25_tokens(query)
        scored = []
        for passage, document in zip(self.passages, self.documents):
            score = 0.0
            for term in set(terms):
                tf = document.count(term)
                if tf:
                    norm = self.k1 * (1 - self.b + self.b * len(document) / self.average)
                    score += self.idf[term] * tf * (self.k1 + 1) / (tf + norm)
            if score > 0:
                scored.append((score, passage))
        scored.sort(key=lambda entry: (-entry[0], entry[1].id))
        return scored


def local_embeddings(model, documents, queries, threads):
    process = subprocess.run(
        [sys.executable, str(LOCAL_EMBEDDINGS), "embed", model, "--threads", str(threads)],
        input=json.dumps({"documents": documents, "queries": queries}),
        capture_output=True, text=True, check=False,
    )
    if process.returncode != 0:
        raise RuntimeError(f"Local embeddings failed for {model}: {process.stderr.strip()}")
    result = json.loads(process.stdout)
    return result.pop("documents"), result.pop("queries"), result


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


async def assess(client, ranking, relevant, folder, distractors=frozenset()):
    """Scores one ranking. Every returned top-3 citation is resolved through MCP."""
    for passage in ranking:
        if folder and not passage.path.startswith(folder + "/"):
            raise RuntimeError(f"Result outside {folder}: {passage.id}")
    hits = ranking[:TOP_K]
    for passage in hits:
        resolution = await call(client, "resolve_citation", passage.citation())
        if resolution != {"status": "current", "excerpt": passage.text}:
            raise RuntimeError(f"Citation failed for {passage.id}: {resolution}")
    deep = ranking[:DEEP_K]
    matches = [rank for rank, passage in enumerate(deep, start=1) if passage.cluster in relevant]
    first = matches[0] if matches else None

    def ndcg(depth):
        gains = sum(1 / math.log2(rank + 1) for rank in matches if rank <= depth)
        ideal = sum(1 / math.log2(rank + 1) for rank in range(1, min(len(relevant), depth) + 1))
        return gains / ideal

    distractor_ranks = [rank for rank, passage in enumerate(deep, start=1) if passage.cluster in distractors]
    found_at_3 = {passage.cluster for passage in hits} & relevant
    return {
        "top": [passage.id for passage in hits],
        "top5": [{"id": passage.id, "citation": passage.citation()} for passage in ranking[:5]],
        "hit": bool(first and first <= TOP_K) if relevant else None,
        "reciprocal_rank_10": (1 / first if first else 0) if relevant else None,
        "ndcg_3": ndcg(TOP_K) if relevant else None,
        "ndcg_10": ndcg(DEEP_K) if relevant else None,
        "recall_3": len(found_at_3) / len(relevant) if relevant else None,
        "complete_at_3": found_at_3 == relevant if relevant else None,
        "distractor_above_evidence": bool(distractor_ranks) and (first is None or distractor_ranks[0] < first)
        if distractors else None,
        "verified_citations": len(hits),
    }


def bootstrap(values, statistic=mean, resamples=2000, seed=0):
    generator = random.Random(seed)
    estimates = sorted(
        statistic([generator.choice(values) for _ in values]) for _ in range(resamples)
    )
    return [round(estimates[int(0.025 * resamples)], 3), round(estimates[int(0.975 * resamples) - 1], 3)]


def summarize(rows, method):
    positive = [row[method] for row in rows if row["kind"] != "no_answer"]
    negative = [row[method] for row in rows if row["kind"] == "no_answer"]
    multi = [row[method] for row in rows if row["kind"] == "multi_passage"]
    with_distractors = [row[method] for row in rows if row[method]["distractor_above_evidence"] is not None]
    hits = [float(result["hit"]) for result in positive]
    reciprocal = [result["reciprocal_rank_10"] for result in positive]
    categories = defaultdict(list)
    for row in rows:
        if row["kind"] != "no_answer":
            categories[row["kind"]].append(row[method]["hit"])
    return {
        "hit_at_3": int(sum(hits)),
        "answerable_queries": len(positive),
        "hit_at_3_rate": round(mean(hits), 3),
        "hit_at_3_ci95": bootstrap(hits),
        "mrr_at_10": round(mean(reciprocal), 3),
        "mrr_at_10_ci95": bootstrap(reciprocal),
        "ndcg_at_3": round(mean(result["ndcg_3"] for result in positive), 3),
        "ndcg_at_10": round(mean(result["ndcg_10"] for result in positive), 3),
        "recall_at_3": round(mean(result["recall_3"] for result in positive), 3),
        "multi_passage_complete_at_3": f"{sum(result['complete_at_3'] for result in multi)}/{len(multi)}",
        "distractor_above_evidence": f"{sum(result['distractor_above_evidence'] for result in with_distractors)}"
        f"/{len(with_distractors)}",
        "no_answer_queries_with_candidates": sum(bool(result["top"]) for result in negative),
        "no_answer_queries": len(negative),
        "hit_at_3_by_category": {kind: f"{sum(values)}/{len(values)}" for kind, values in sorted(categories.items())},
        "verified_citations": sum(row[method]["verified_citations"] for row in rows),
    }


def auc(negative, positive):
    """Probability that an answerable query scores higher than a query without evidence."""
    pairs = [(n, p) for n in negative for p in positive]
    return round(sum(1.0 if p > n else 0.5 if p == n else 0.0 for n, p in pairs) / len(pairs), 3)


def abstention(rows, signals):
    """Threshold-free and swept views of a top-score confidence signal."""
    report = {}
    for name, values in signals.items():
        negative = [values[row["id"]] for row in rows if row["kind"] == "no_answer"]
        positive = [values[row["id"]] for row in rows if row["kind"] != "no_answer"]
        if not negative or not positive:
            continue
        sweep = []
        for threshold in sorted(set(negative)):
            sweep.append({
                "threshold": round(threshold, 4),
                "no_answer_abstained": sum(value <= threshold for value in negative),
                "answerable_dropped": sum(value <= threshold for value in positive),
            })
        report[name] = {"auc": auc(negative, positive), "sweep": sweep}
    return report


async def evaluate(binary, fixture_path, embedding_model, key, local_models, threads):
    fixture_bytes = Path(fixture_path).read_bytes()
    fixture = json.loads(fixture_bytes)
    queries = fixture["queries"]
    methods = ["lexical", "bm25"]
    embeddings = {}
    signals = {}
    with TemporaryDirectory(prefix="pkm-rag-") as directory:
        root = Path(directory)
        passages = make_vault(root, fixture["notes"])
        original = manifest(root)
        locations = defaultdict(list)
        for passage in passages:
            locations[passage.path].append(passage)
        by_id = {p.id: p for p in passages}
        bm25 = Bm25(passages)
        documents = [p.text.removeprefix("\ufeff") for p in passages]
        texts = [query["text"] for query in queries]

        dense_sources = {}
        if embedding_model:
            started = time.monotonic()
            vectors, info = openrouter_embeddings(embedding_model, documents + texts, key)
            info["request_seconds"] = round(time.monotonic() - started, 2)
            dense_sources[f"openrouter:{embedding_model}"] = (vectors[:len(passages)], vectors[len(passages):], info)
        for model in local_models:
            document_vectors, query_vectors, info = local_embeddings(model, documents, texts, threads)
            dense_sources[model] = (document_vectors, query_vectors, info)
        for name, (_, _, info) in dense_sources.items():
            embeddings[name] = info
            methods.extend((f"dense:{name}", f"hybrid:{name}"))
            signals[f"dense:{name}:top_cosine"] = {}
            signals[f"dense:{name}:top_margin"] = {}
        signals["bm25:top_score"] = {}

        rows = []
        async with connect([binary, "{vault}"], root) as client:
            for index, query in enumerate(queries):
                folder = query.get("folder")
                relevant = {by_id[identifier].cluster for identifier in query["relevant"]}
                distractors = {by_id[identifier].cluster for identifier in query.get("distractors", [])}
                row = {"id": query["id"], "kind": query["kind"]}
                lexical = scoped_unique(await lexical_search(client, query["text"], locations), folder)
                row["lexical"] = await assess(client, lexical, relevant, folder, distractors)
                scored = [entry for entry in bm25.rank(query["text"])
                          if not folder or entry[1].path.startswith(folder + "/")]
                signals["bm25:top_score"][query["id"]] = scored[0][0] if scored else 0.0
                keyword = scoped_unique([passage for _, passage in scored], folder)
                row["bm25"] = await assess(client, keyword, relevant, folder, distractors)
                for name, (document_vectors, query_vectors, _) in dense_sources.items():
                    vector = query_vectors[index]
                    similarities = sorted(
                        ((sum(a * b for a, b in zip(vector, document)), passage)
                         for passage, document in zip(passages, document_vectors)
                         if not folder or passage.path.startswith(folder + "/")),
                        key=lambda entry: (-entry[0], entry[1].id),
                    )
                    top = [score for score, _ in similarities[:2]] + [0.0, 0.0]
                    signals[f"dense:{name}:top_cosine"][query["id"]] = top[0]
                    signals[f"dense:{name}:top_margin"][query["id"]] = top[0] - top[1]
                    dense = scoped_unique([passage for _, passage in similarities], folder)
                    row[f"dense:{name}"] = await assess(client, dense, relevant, folder, distractors)
                    row[f"hybrid:{name}"] = await assess(
                        client, scoped_unique(fuse(keyword, dense), folder), relevant, folder, distractors,
                    )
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
        "fixture": Path(fixture_path).name,
        "fixture_sha256": hashlib.sha256(fixture_bytes).hexdigest(),
        "notes": len(fixture["notes"]), "passages": len(passages), "queries": len(rows),
        "embeddings": embeddings, "stale_citation_check": "passed",
        "summary": {method: summarize(rows, method) for method in methods},
        "abstention": abstention(rows, signals),
        "per_query": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("binary", help="Path to the pkm-mcp executable")
    parser.add_argument("--fixture", default=FIXTURE, help="Fixture JSON (default: the development set)")
    parser.add_argument("--embedding-model", help="Use this OpenRouter model for dense and hybrid search")
    parser.add_argument("--local-model", action="append", default=[],
                        help="Run a local ONNX model from local_embeddings.py; repeat for several")
    parser.add_argument("--threads", type=int, default=1, help="ONNX Runtime threads for local models")
    args = parser.parse_args()
    key = os.environ.get("OPENROUTER_API_KEY")
    if args.embedding_model and not key:
        parser.error("--embedding-model requires OPENROUTER_API_KEY")
    try:
        report = asyncio.run(evaluate(
            args.binary, args.fixture, args.embedding_model, key, args.local_model, args.threads,
        ))
    except RuntimeError as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
