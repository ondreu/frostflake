#!/usr/bin/env python3
"""Compare Frostflake search with BM25 and experimental embeddings on a synthetic English vault.

Rankings: the current MCP `search` tool, a BM25 comparator, and for each embedding
source a dense ranking plus hybrids that fuse BM25 and dense. Embeddings come from
OpenRouter (`--embedding-model`) or from small local ONNX models (`--local-model`,
see local_embeddings.py). BM25 and dense index each passage in one or more chunk
templates (`--chunk`); citations always point at the source line.

Fixtures use schema 2: raw Markdown notes and labels by path and exact passage text.
A frozen configuration (`--config`) fixes models, chunk templates, and fusion.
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

FIXTURE = Path(__file__).with_name("fixtures") / "rag_english_dev.json"
LOCAL_EMBEDDINGS = Path(__file__).with_name("local_embeddings.py")
TOP_K = 3
DEEP_K = 10
RANK_DEPTH = 20
RRF_K = 60
RERANK_DEPTH = 20
CITED_K = 5
CHUNKS = ("line", "title", "previous")
FUSIONS = ("rrf", "minmax", "zscore")
HEADING = re.compile(r"^(#{1,6}) +(.*?)[ #]*$")
FRONTMATTER_KEY = re.compile(r"^([A-Za-z_][\w-]*): *(.*)$")


@dataclass(frozen=True)
class Passage:
    id: str
    path: str
    revision: str
    start: int
    end: int
    text: str
    cluster: str
    title: str = ""
    headings: tuple = ()
    previous: str = ""
    updated: str = ""
    archived: bool = False

    def citation(self):
        return {
            "path": self.path, "revision": self.revision,
            "start_byte": self.start, "end_byte": self.end,
        }


def parse_note(path, text):
    """Splits a schema-2 note into passages: every non-blank line outside the frontmatter
    that is not an ATX heading. Headings give the title and heading path."""
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    meta, first = {}, 0
    if lines and lines[0] == "---":
        close = lines.index("---", 1)
        for line in lines[1:close]:
            match = FRONTMATTER_KEY.match(line)
            if not match:
                raise ValueError(f"{path}: unsupported frontmatter line {line!r}")
            meta[match[1]] = match[2].strip()
        first = close + 1
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", meta.get("updated", "")):
        raise ValueError(f"{path}: frontmatter needs updated: YYYY-MM-DD")
    title = next((HEADING.match(line)[2] for line in lines[first:]
                  if HEADING.match(line) and HEADING.match(line)[1] == "#"), Path(path).stem)
    archived = meta.get("status") == "archived" or path.startswith("Archive/")
    offset = sum(len(line.encode()) + 1 for line in lines[:first])
    stack, previous, entries = [], "", []
    for number, line in enumerate(lines[first:], start=first + 1):
        start = offset
        offset += len(line.encode()) + 1
        heading = HEADING.match(line)
        if heading:
            level = len(heading[1])
            stack = [(depth, name) for depth, name in stack if depth < level]
            if not (level == 1 and heading[2] == title):
                stack.append((level, heading[2]))
            previous = ""
            continue
        if not line.strip():
            continue
        if line.startswith("```") or "\r" in line or len(line) > 240:
            raise ValueError(f"{path}:{number} must be one plain line of at most 240 characters")
        entries.append(dict(number=number, start=start, end=start + len(line.encode()), text=line,
                            title=title, headings=tuple(name for _, name in stack), previous=previous,
                            updated=meta["updated"], archived=archived))
        previous = line
    return entries


def make_vault(root, notes):
    passages = []
    for path, text in notes.items():
        note = root / path
        note.parent.mkdir(parents=True, exist_ok=True)
        source = text.encode()
        note.write_bytes(source)
        revision = hashlib.sha256(source).hexdigest()
        for entry in parse_note(path, text):
            number = entry.pop("number")
            cluster = " ".join(entry["text"].casefold().split())
            passages.append(Passage(f"{path}:{number}", path, revision, cluster=cluster, **entry))
    return passages


def chunk_text(passage, chunk):
    """The text indexed for a passage. The citation always stays the source line."""
    if chunk == "line":
        return passage.text
    if chunk == "title":
        return " > ".join((passage.title, *passage.headings)) + ": " + passage.text
    if chunk == "previous":
        return f"{passage.previous}\n{passage.text}" if passage.previous else passage.text
    raise ValueError(chunk)


def resolve_labels(labels, passages, query_id):
    clusters = set()
    for label in labels:
        found = [p for p in passages if p.path == label["path"] and p.text == label["text"]]
        if len(found) != 1:
            raise ValueError(f"{query_id}: label must match exactly one passage: {label}")
        clusters.add(found[0].cluster)
    return clusters


def manifest(root):
    return {path.relative_to(root): path.read_bytes() for path in root.rglob("*") if path.is_file()}


async def call(client, name, arguments):
    result = await client.tool(name, arguments)
    if result.get("isError"):
        raise RuntimeError(f"{name} failed: {result.get('structuredContent')}")
    return result["structuredContent"]


async def lexical_search(client, query, passages, folder=None):
    hits = []
    arguments = {"query": query, "limit": 5}
    if folder:
        arguments["folder"] = folder
    while True:
        page = await call(client, "search", arguments)
        for hit in page["hits"]:
            location = hit["citation"]
            start, end = location["start_byte"], location["end_byte"]
            passage = next((p for p in passages[location["path"]] if p.start <= start < end <= p.end), None)
            if passage is None:
                # Headings and frontmatter are not passages; the comparison skips them.
                continue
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
    def __init__(self, passages, texts, k1=1.2, b=0.75):
        self.passages = passages
        self.documents = [bm25_tokens(text) for text in texts]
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


def in_scope(passage, folder):
    return not folder or passage.path.startswith(folder + "/")


def local_rerank(model, pairs, threads):
    process = subprocess.run(
        [sys.executable, str(LOCAL_EMBEDDINGS), "rerank", model, "--threads", str(threads)],
        input=json.dumps({"pairs": pairs}), capture_output=True, text=True, check=False,
    )
    if process.returncode != 0:
        raise RuntimeError(f"Local reranking failed for {model}: {process.stderr.strip()}")
    result = json.loads(process.stdout)
    return result.pop("scores"), result


def scoped_unique(ranking, folder):
    seen = set()
    result = []
    for passage in ranking:
        if not in_scope(passage, folder):
            continue
        if passage.cluster not in seen:
            seen.add(passage.cluster)
            result.append(passage)
    return result[:RANK_DEPTH]


def parse_fusion(spec):
    """'rrf', 'rrf:0.7', 'minmax:0.5', or 'zscore:0.5'; the number is the dense weight."""
    method, _, weight = spec.partition(":")
    weight = float(weight) if weight else 0.5
    if method not in FUSIONS or not 0 <= weight <= 1:
        raise ValueError(f"Unknown fusion {spec!r}")
    return method, weight


def fuse(spec, keyword, dense):
    """Fuses two rankings of in-scope passages. `keyword` maps every passage with a positive
    BM25 score to that score; `dense` lists (cosine, passage) for every in-scope passage."""
    method, weight = parse_fusion(spec)
    if method == "rrf":
        keyword_order = sorted(keyword.items(), key=lambda entry: (-entry[1], entry[0].id))
        combined, representative = defaultdict(float), {}
        for share, ranking in ((1 - weight, [p for p, _ in keyword_order]), (weight, [p for _, p in dense])):
            for rank, passage in enumerate(scoped_unique(ranking, None), start=1):
                representative.setdefault(passage.cluster, passage)
                combined[passage.cluster] += 2 * share / (RRF_K + rank)
        return sorted(representative.values(), key=lambda passage: (-combined[passage.cluster], passage.id))
    passages = [passage for _, passage in dense]
    totals = [0.0] * len(passages)
    for share, values in ((1 - weight, [keyword.get(p, 0.0) for p in passages]), (weight, [s for s, _ in dense])):
        if method == "minmax":
            low, high = min(values), max(values)
            normalized = [(v - low) / (high - low) if high > low else 0.0 for v in values]
        else:
            center = mean(values)
            spread = math.sqrt(mean((v - center) ** 2 for v in values))
            normalized = [(v - center) / spread if spread else 0.0 for v in values]
        totals = [total + share * value for total, value in zip(totals, normalized)]
    ordered = sorted(zip(totals, passages), key=lambda entry: (-entry[0], entry[1].id))
    return [passage for _, passage in ordered]


async def assess(client, ranking, relevant, folder, distractors=frozenset()):
    """Scores one ranking. Every returned top-5 citation is resolved through MCP."""
    for passage in ranking:
        if folder and not passage.path.startswith(folder + "/"):
            raise RuntimeError(f"Result outside {folder}: {passage.id}")
    hits = ranking[:TOP_K]
    for passage in ranking[:CITED_K]:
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
        "top5": [passage.id for passage in ranking[:CITED_K]],
        "hit": bool(first and first <= TOP_K) if relevant else None,
        "reciprocal_rank_10": (1 / first if first else 0) if relevant else None,
        "ndcg_3": ndcg(TOP_K) if relevant else None,
        "ndcg_10": ndcg(DEEP_K) if relevant else None,
        "recall_3": len(found_at_3) / len(relevant) if relevant else None,
        "complete_at_3": found_at_3 == relevant if relevant else None,
        "distractor_above_evidence": bool(distractor_ranks) and (first is None or distractor_ranks[0] < first)
        if distractors else None,
        "verified_citations": len(ranking[:CITED_K]),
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


async def evaluate(binary, fixture_path, settings, key):
    fixture_bytes = Path(fixture_path).read_bytes()
    fixture = json.loads(fixture_bytes)
    if fixture.get("schema") != 2:
        raise RuntimeError("The fixture must use schema 2 (raw Markdown notes, labels by path and text)")
    queries = fixture["queries"]
    chunks, fusions = settings["chunks"], settings["fusions"]
    methods = ["lexical"] + [f"bm25@{chunk}" for chunk in chunks]
    embeddings = {}
    signals = {}
    with TemporaryDirectory(prefix="pkm-rag-") as directory:
        root = Path(directory)
        passages = make_vault(root, fixture["notes"])
        original = manifest(root)
        locations = defaultdict(list)
        for passage in passages:
            locations[passage.path].append(passage)
        texts = [query["text"] for query in queries]
        labels = {query["id"]: (resolve_labels(query["relevant"], passages, query["id"]),
                                resolve_labels(query.get("distractors", []), passages, query["id"]))
                  for query in queries}
        bm25 = {chunk: Bm25(passages, [chunk_text(p, chunk) for p in passages]) for chunk in chunks}

        dense_sources = {}
        for chunk in chunks:
            documents = [chunk_text(p, chunk) for p in passages]
            if settings.get("embedding_model"):
                model = settings["embedding_model"]
                started = time.monotonic()
                vectors, info = openrouter_embeddings(model, documents + texts, key)
                info["request_seconds"] = round(time.monotonic() - started, 2)
                dense_sources[f"openrouter:{model}@{chunk}"] = (vectors[:len(passages)], vectors[len(passages):], info)
            for model in settings["local_models"]:
                document_vectors, query_vectors, info = local_embeddings(model, documents, texts, settings["threads"])
                dense_sources[f"{model}@{chunk}"] = (document_vectors, query_vectors, info)
        for name, (_, _, info) in dense_sources.items():
            embeddings[name] = info
            methods.append(f"dense:{name}")
            methods.extend(f"hybrid:{name}:{fusion}" for fusion in fusions)
            signals[f"dense:{name}:top_cosine"] = {}
            signals[f"dense:{name}:top_margin"] = {}
        for chunk in chunks:
            signals[f"bm25@{chunk}:top_score"] = {}

        # Rank every query first, so a reranker can score all its pairs in one process.
        rankings = []
        for index, query in enumerate(queries):
            folder = query.get("folder")
            ranked = {}
            keyword_scores = {}
            for chunk in chunks:
                scored = [entry for entry in bm25[chunk].rank(query["text"]) if in_scope(entry[1], folder)]
                keyword_scores[chunk] = {passage: score for score, passage in scored}
                signals[f"bm25@{chunk}:top_score"][query["id"]] = scored[0][0] if scored else 0.0
                ranked[f"bm25@{chunk}"] = scoped_unique([passage for _, passage in scored], folder)
            for name, (document_vectors, query_vectors, _) in dense_sources.items():
                chunk = name.rsplit("@", 1)[1]
                vector = query_vectors[index]
                similarities = sorted(
                    ((sum(a * b for a, b in zip(vector, document)), passage)
                     for passage, document in zip(passages, document_vectors) if in_scope(passage, folder)),
                    key=lambda entry: (-entry[0], entry[1].id),
                )
                top = [score for score, _ in similarities[:2]] + [0.0, 0.0]
                signals[f"dense:{name}:top_cosine"][query["id"]] = top[0]
                signals[f"dense:{name}:top_margin"][query["id"]] = top[0] - top[1]
                ranked[f"dense:{name}"] = scoped_unique([passage for _, passage in similarities], folder)
                for fusion in fusions:
                    ranked[f"hybrid:{name}:{fusion}"] = scoped_unique(
                        fuse(fusion, keyword_scores[chunk], similarities), folder)
            rankings.append(ranked)

        reranker = settings.get("reranker")
        if reranker:
            hybrids = [method for method in methods if method.startswith("hybrid:")]
            pairs = {}
            for index, ranked in enumerate(rankings):
                for method in hybrids:
                    chunk = method.split(":")[1].rsplit("@", 1)[1]
                    for passage in ranked[method][:RERANK_DEPTH]:
                        pairs.setdefault((index, chunk, passage.id), (texts[index], chunk_text(passage, chunk)))
            keys = list(pairs)
            scores, info = local_rerank(reranker, [pairs[key] for key in keys], settings["threads"])
            embeddings[f"reranker:{reranker}"] = info
            logit = dict(zip(keys, scores))
            for method in hybrids:
                name = f"rerank:{reranker}:{method.removeprefix('hybrid:')}"
                methods.append(name)
                signals[f"{name}:top_logit"] = {}
                chunk = method.split(":")[1].rsplit("@", 1)[1]
                for index, ranked in enumerate(rankings):
                    head = sorted(ranked[method][:RERANK_DEPTH],
                                  key=lambda passage: (-logit[(index, chunk, passage.id)], passage.id))
                    ranked[name] = head + ranked[method][RERANK_DEPTH:]
                    signals[f"{name}:top_logit"][queries[index]["id"]] = (
                        logit[(index, chunk, head[0].id)] if head else -100.0)

        rows = []
        async with connect([binary, "{vault}"], root, search=settings.get("mcp_search")) as client:
            for query, ranked in zip(queries, rankings):
                folder = query.get("folder")
                relevant, distractors = labels[query["id"]]
                row = {"id": query["id"], "kind": query["kind"]}
                lexical = scoped_unique(await lexical_search(client, query["text"], locations, folder), folder)
                row["lexical"] = await assess(client, lexical, relevant, folder, distractors)
                for method in methods[1:]:
                    row[method] = await assess(client, ranked[method], relevant, folder, distractors)
                rows.append(row)

            if original != manifest(root):
                raise RuntimeError("Retrieval altered the fixture")
            passage = next(iter(passages))
            note = root / passage.path
            note.write_bytes(original[note.relative_to(root)] + b"Edited externally.\n")
            stale = await call(client, "resolve_citation", passage.citation())
            if stale["status"] != "stale":
                raise RuntimeError("An external change did not invalidate its previous citation")

    return {
        "fixture": Path(fixture_path).name,
        "fixture_sha256": hashlib.sha256(fixture_bytes).hexdigest(),
        "settings": settings,
        "notes": len(fixture["notes"]), "passages": len(passages), "queries": len(rows),
        "embeddings": embeddings, "stale_citation_check": "passed",
        # Citations and answer-step metadata for every passage id in the per-query results.
        "passages": {p.id: {
            "citation": p.citation(), "text": p.text, "title": p.title, "headings": list(p.headings),
            "updated": p.updated, "archived": p.archived,
        } for p in passages},
        "summary": {method: summarize(rows, method) for method in methods},
        "abstention": abstention(rows, signals),
        "per_query": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("binary", help="Path to the pkm-mcp executable")
    parser.add_argument("--fixture", default=FIXTURE, help="Fixture JSON (default: the first development set)")
    parser.add_argument("--config", help="Frozen configuration JSON; replaces the options below")
    parser.add_argument("--embedding-model", help="Use this OpenRouter model for dense and hybrid search")
    parser.add_argument("--local-model", action="append", default=[],
                        help="Run a local ONNX model from local_embeddings.py; repeat for several")
    parser.add_argument("--chunk", action="append", choices=CHUNKS,
                        help="Chunk template to index: line, title, or previous; repeat for several (default line)")
    parser.add_argument("--fusion", action="append",
                        help="Hybrid fusion: rrf, rrf:W, minmax:W, or zscore:W with dense weight W; repeat (default rrf)")
    parser.add_argument("--reranker", help="Rerank the top 20 of every hybrid with this local cross-encoder")
    parser.add_argument("--threads", type=int, default=1, help="ONNX Runtime threads for local models")
    parser.add_argument("--mcp-search", choices=("bm25", "hybrid"), default="bm25",
                        help="Ranking of the MCP search column: Rust BM25, or the Rust hybrid "
                             "(needs the model from fetch_model.sh)")
    args = parser.parse_args()
    if args.config:
        if args.embedding_model or args.local_model or args.chunk or args.fusion or args.reranker:
            parser.error("--config replaces --embedding-model, --local-model, --chunk, --fusion, and --reranker")
        config_bytes = Path(args.config).read_bytes()
        config = json.loads(config_bytes)
        expected = {"bm25_k1": 1.2, "bm25_b": 0.75, "rrf_k": RRF_K, "rank_depth": RANK_DEPTH,
                    "rerank_depth": RERANK_DEPTH, "top_k": TOP_K, "deep_k": DEEP_K, "cited_k": CITED_K}
        drift = {k: v for k, v in expected.items() if config.get("constants", {}).get(k) != v}
        if drift:
            parser.error(f"The runner's constants differ from the frozen configuration: {drift}")
        settings = {
            "config": Path(args.config).name, "config_sha256": hashlib.sha256(config_bytes).hexdigest(),
            "embedding_model": None, "local_models": config["local_models"], "chunks": config["chunks"],
            "fusions": config["fusions"], "reranker": config.get("reranker"),
            "threads": config.get("threads", args.threads), "mcp_search": args.mcp_search,
        }
    else:
        settings = {
            "embedding_model": args.embedding_model, "local_models": args.local_model,
            "chunks": args.chunk or ["line"], "fusions": args.fusion or ["rrf"], "reranker": args.reranker,
            "threads": args.threads, "mcp_search": args.mcp_search,
        }
    try:
        for chunk in settings["chunks"]:
            if chunk not in CHUNKS:
                raise ValueError(f"Unknown chunk template {chunk!r}")
        for fusion in settings["fusions"]:
            parse_fusion(fusion)
    except ValueError as error:
        parser.error(str(error))
    key = os.environ.get("OPENROUTER_API_KEY")
    if settings["embedding_model"] and not key:
        parser.error("--embedding-model requires OPENROUTER_API_KEY")
    try:
        report = asyncio.run(evaluate(args.binary, args.fixture, settings, key))
    except (RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    rows = report.pop("per_query")
    text = json.dumps(report, indent=2)
    # One line per query keeps reports with many methods small and diffable.
    lines = ",\n".join("    " + json.dumps(row, separators=(",", ":")) for row in rows)
    print(text[:-2] + ',\n  "per_query": [\n' + lines + "\n  ]\n}")


if __name__ == "__main__":
    main()
