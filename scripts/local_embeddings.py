#!/usr/bin/env python3
"""Run small embedding models locally on CPU through ONNX Runtime.

The evaluation runner starts one process per model so each process reports
its own peak memory. Models download from Hugging Face at pinned revisions
into a cache outside the repository, and every file is checked against its
SHA-256 before use.

Requirements: numpy, onnxruntime, and tokenizers (no PyTorch).

Example:
  python3 scripts/local_embeddings.py fetch bge-small-en-v1.5
  echo '{"queries": ["q"], "documents": ["d"]}' | \
    python3 scripts/local_embeddings.py embed bge-small-en-v1.5
  echo '{"pairs": [["q", "d"]]}' | \
    python3 scripts/local_embeddings.py rerank ms-marco-MiniLM-L-6-v2
"""

import argparse
import hashlib
import json
import os
import resource
import sys
import time
from pathlib import Path
from statistics import median
from urllib.request import urlopen

BGE_QUERY = "Represent this sentence for searching relevant passages: "

# Each entry pins a repository revision, the files to fetch with their SHA-256,
# (tokenizers outside LFS were hashed from the pinned revision on first
# download), the pooling, and the prompts the model card prescribes for retrieval.
MODELS = {
    "all-MiniLM-L6-v2": {
        "repo": "Xenova/all-MiniLM-L6-v2",
        "revision": "751bff37182d3f1213fa05d7196b954e230abad9",
        "license": "Apache-2.0",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
            "tokenizer.json": "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
        },
        "pooling": "mean", "query_prefix": "", "document_prefix": "", "max_tokens": 256,
    },
    "bge-small-en-v1.5": {
        "repo": "Xenova/bge-small-en-v1.5",
        "revision": "ea104dacec62c0de699686887e3f920caeb4f3e3",
        "license": "MIT",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
            "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
        },
        "pooling": "cls", "query_prefix": BGE_QUERY, "document_prefix": "", "max_tokens": 512,
    },
    "snowflake-arctic-embed-xs": {
        "repo": "Snowflake/snowflake-arctic-embed-xs",
        "revision": "d8c86521100d3556476a063fc2342036d45c106f",
        "license": "Apache-2.0",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "e6aa5e656466a73d7c3111e9a3378bd13e5b93af30eaac2b3f13fd56692589a1",
            "tokenizer.json": "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854",
        },
        "pooling": "cls", "query_prefix": BGE_QUERY, "document_prefix": "", "max_tokens": 512,
    },
    "nomic-embed-text-v1.5": {
        "repo": "nomic-ai/nomic-embed-text-v1.5",
        "revision": "e9b6763023c676ca8431644204f50c2b100d9aab",
        "license": "Apache-2.0",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "b4342336debaea79de872370664b0aaeb67dea4605513d00ee236ea871a81f27",
            "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
        },
        "pooling": "mean", "query_prefix": "search_query: ", "document_prefix": "search_document: ",
        "max_tokens": 512,
    },
    "embeddinggemma-300m": {
        "repo": "onnx-community/embeddinggemma-300m-ONNX",
        "revision": "5090578d9565bb06545b4552f76e6bc2c93e4a66",
        "license": "Gemma Terms of Use",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "172efde319fe1542dc41f31be6154910b05b78f7a861c265c4600eec906bd6d8",
            "onnx/model_quantized.onnx_data": "705626e28e4c23c82ade34566b4197d97f534c12275fa406dfb71e9937d388c0",
            "tokenizer.json": "4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47",
        },
        "pooling": "sentence_embedding", "query_prefix": "task: search result | query: ",
        "document_prefix": "title: none | text: ", "max_tokens": 512,
    },
}

# Cross-encoders score a (query, passage) pair with one logit; higher is more relevant.
RERANKERS = {
    "ms-marco-MiniLM-L-6-v2": {
        "repo": "Xenova/ms-marco-MiniLM-L-6-v2",
        "revision": "a09144355adeed5f58c8ed011d209bf8ee5a1fec",
        "license": "Apache-2.0 (weights; trained on MS MARCO)",
        "onnx": "onnx/model_quantized.onnx",
        "files": {
            "onnx/model_quantized.onnx": "e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe",
            "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
        },
        "max_tokens": 512,
    },
}


def cache_root():
    return Path(os.environ.get("PKM_MODEL_CACHE", Path.home() / ".cache" / "rust-pkm-models"))


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(name):
    spec = MODELS.get(name) or RERANKERS[name]
    directory = cache_root() / spec["repo"].replace("/", "--") / spec["revision"]
    for relative, expected in spec["files"].items():
        target = directory / relative
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            url = f"https://huggingface.co/{spec['repo']}/resolve/{spec['revision']}/{relative}"
            partial = target.with_suffix(target.suffix + ".partial")
            with urlopen(url, timeout=120) as response, partial.open("wb") as file:
                while chunk := response.read(1 << 20):
                    file.write(chunk)
            partial.rename(target)
        actual = sha256(target)
        if actual != expected:
            target.unlink()
            raise RuntimeError(f"{name}: {relative} has SHA-256 {actual}, expected {expected}")
    return directory


def embed(name, queries, documents, threads):
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    spec = MODELS[name]
    directory = fetch(name)
    disk = sum((directory / relative).stat().st_size for relative in spec["files"])

    started = time.perf_counter()
    session = session_for(spec, directory, threads)
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(spec["max_tokens"])
    # Some exported tokenizers pad to a fixed length; texts are encoded one at a time.
    tokenizer.no_padding()
    load_seconds = time.perf_counter() - started
    input_names = {node.name for node in session.get_inputs()}

    def one(text):
        encoding = tokenizer.encode(text)
        ids = np.array([encoding.ids], dtype=np.int64)
        mask = np.array([encoding.attention_mask], dtype=np.int64)
        feeds = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in input_names:
            feeds["token_type_ids"] = np.zeros_like(ids)
        if spec["pooling"] == "sentence_embedding":
            vector = session.run(["sentence_embedding"], feeds)[0][0]
        else:
            hidden = session.run(None, feeds)[0][0]
            vector = hidden[0] if spec["pooling"] == "cls" else (hidden * mask[0][:, None]).sum(0) / mask.sum()
        vector = vector.astype(np.float64)
        return (vector / np.linalg.norm(vector)).tolist(), len(encoding.ids)

    def run(texts, prefix):
        vectors, seconds, tokens = [], [], []
        for text in texts:
            begin = time.perf_counter()
            vector, count = one(prefix + text)
            seconds.append(time.perf_counter() - begin)
            vectors.append(vector)
            tokens.append(count)
        ordered = sorted(seconds)
        return vectors, {
            "count": len(texts),
            "p50_ms": round(median(ordered) * 1000, 2),
            "p95_ms": round(ordered[min(len(ordered) - 1, int(0.95 * len(ordered)))] * 1000, 2),
            "max_tokens_seen": max(tokens),
        }

    # Warm up once so the first measured call does not include lazy initialization.
    one(spec["document_prefix"] + "warm up")
    document_vectors, document_latency = run(documents, spec["document_prefix"])
    query_vectors, query_latency = run(queries, spec["query_prefix"])
    return {
        "model": name,
        "repo": spec["repo"],
        "revision": spec["revision"],
        "license": spec["license"],
        "onnx_file": spec["onnx"],
        "pooling": spec["pooling"],
        "query_prefix": spec["query_prefix"],
        "document_prefix": spec["document_prefix"],
        "dimension": len(document_vectors[0]),
        "files_bytes": disk,
        "threads": threads,
        "onnxruntime": ort.__version__,
        "load_seconds": round(load_seconds, 3),
        "document_latency": document_latency,
        "query_latency": query_latency,
        "peak_rss_mib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
        "documents": document_vectors,
        "queries": query_vectors,
    }


def session_for(spec, directory, threads):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(directory / spec["onnx"]), options, providers=["CPUExecutionProvider"])


def rerank(name, pairs, threads):
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    spec = RERANKERS[name]
    directory = fetch(name)
    started = time.perf_counter()
    session = session_for(spec, directory, threads)
    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(spec["max_tokens"])
    tokenizer.no_padding()
    load_seconds = time.perf_counter() - started
    input_names = {node.name for node in session.get_inputs()}

    def one(query, passage):
        encoding = tokenizer.encode(query, passage)
        feeds = {"input_ids": np.array([encoding.ids], dtype=np.int64),
                 "attention_mask": np.array([encoding.attention_mask], dtype=np.int64)}
        if "token_type_ids" in input_names:
            feeds["token_type_ids"] = np.array([encoding.type_ids], dtype=np.int64)
        return float(session.run(None, feeds)[0][0][0])

    one("warm up", "warm up")
    scores, seconds = [], []
    for query, passage in pairs:
        begin = time.perf_counter()
        scores.append(one(query, passage))
        seconds.append(time.perf_counter() - begin)
    ordered = sorted(seconds) or [0.0]
    return {
        "model": name, "repo": spec["repo"], "revision": spec["revision"], "license": spec["license"],
        "onnx_file": spec["onnx"], "threads": threads, "onnxruntime": ort.__version__,
        "files_bytes": sum((directory / relative).stat().st_size for relative in spec["files"]),
        "load_seconds": round(load_seconds, 3),
        "pair_latency": {"count": len(pairs), "p50_ms": round(median(ordered) * 1000, 2),
                         "p95_ms": round(ordered[min(len(ordered) - 1, int(0.95 * len(ordered)))] * 1000, 2)},
        "peak_rss_mib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
        "scores": scores,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["fetch", "embed", "rerank"])
    parser.add_argument("model", choices=sorted(MODELS) + sorted(RERANKERS))
    parser.add_argument("--threads", type=int, default=1, help="ONNX Runtime intra-op threads (default 1)")
    args = parser.parse_args()
    if args.command == "fetch":
        print(fetch(args.model))
        return
    request = json.load(sys.stdin)
    if args.command == "rerank":
        json.dump(rerank(args.model, request["pairs"], args.threads), sys.stdout)
        return
    json.dump(embed(args.model, request["queries"], request["documents"], args.threads), sys.stdout)


if __name__ == "__main__":
    main()
