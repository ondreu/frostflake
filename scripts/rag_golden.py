#!/usr/bin/env python3
"""Write golden retrieval scores from the Python evaluation code for Rust parity tests.

For each development fixture this records every passage (id, byte range, title,
heading path, chunk text), and for every query the positive BM25 scores of the
title template, the cosine of every in-scope passage from the default local
model, and the z-score hybrid ranking with its scores. Rust tests compare their
passages and BM25 scores exactly and feed the recorded cosines into their own
fusion, so the check needs no model. A separate check compares Rust embeddings.

Example:
  python3 scripts/rag_golden.py > scripts/fixtures/rag_golden_scores.json
"""

import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).parent))
from evaluate_rag import (Bm25, chunk_text, fuse, in_scope, local_embeddings,  # noqa: E402
                          make_vault, scoped_unique)

MODEL = "snowflake-arctic-embed-xs"
FIXTURES = ("rag_english_dev.json", "rag_english_dev2.json")


def golden(name):
    fixture = json.loads((Path(__file__).parent / "fixtures" / name).read_text())
    with TemporaryDirectory() as root:
        passages = make_vault(Path(root), fixture["notes"])
    texts = [chunk_text(p, "title") for p in passages]
    bm25 = Bm25(passages, texts)
    queries = [q["text"] for q in fixture["queries"]]
    documents, vectors, info = local_embeddings(MODEL, texts, queries, 1)
    result = {
        "fixture": name,
        "model": f"{MODEL}@{info['revision']}",
        "passages": [
            {"id": p.id, "path": p.path, "start": p.start, "end": p.end, "title": p.title,
             "headings": list(p.headings), "chunk": text}
            for p, text in zip(passages, texts)
        ],
        "queries": [],
    }
    for query, vector in zip(fixture["queries"], vectors):
        folder = query.get("folder")
        scored = [(s, p) for s, p in bm25.rank(query["text"]) if in_scope(p, folder)]
        keyword = {p: s for s, p in scored}
        similarities = sorted(
            ((sum(a * b for a, b in zip(vector, d)), p)
             for p, d in zip(passages, documents) if in_scope(p, folder)),
            key=lambda entry: (-entry[0], entry[1].id))
        hybrid = scoped_unique(fuse("zscore:0.7", keyword, similarities), folder)
        result["queries"].append({
            "id": query["id"], "text": query["text"], "folder": folder,
            "bm25": {p.id: s for s, p in scored},
            "cosine": {p.id: c for c, p in similarities},
            "bm25_ranking": [p.id for p in scoped_unique([p for _, p in scored], folder)],
            "hybrid_ranking": [p.id for p in hybrid],
        })
    return result


if __name__ == "__main__":
    json.dump({"schema": 1, "description": __doc__.strip().splitlines()[0],
               "fixtures": [golden(name) for name in FIXTURES]}, sys.stdout)
    sys.stdout.write("\n")
