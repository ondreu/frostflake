# English retrieval evaluation

There are two fixtures. The development set is for comparing and choosing configurations. The held-out set was written and committed (`85f6a3d`) before any model ran on it. It has its own notes and is run once for each preregistered configuration.

The development set uses 18 synthetic Markdown notes, 32 passages, and 15 English queries. Thirteen queries have labeled evidence and two have no supporting passage. The cases cover exact wording, accent folding in English, inflection, paraphrase, folder constraints, duplicate passages, and a query with two relevant passages. The fixture and its relevance labels live in [rag_english.json](../scripts/fixtures/rag_english.json).

## Run the evaluation

From the repository root, build the MCP server and run the lexical baseline.

```sh
cargo build --locked -p pkm-mcp
python3 scripts/evaluate_rag.py target/debug/pkm-mcp
```

With `OPENROUTER_API_KEY` available in the local environment, run all three rankings.

```sh
python3 scripts/evaluate_rag.py target/debug/pkm-mcp \
  --embedding-model openai/text-embedding-3-small
```

Local models run on CPU through ONNX Runtime and need `numpy`, `onnxruntime`, and `tokenizers` (no PyTorch). [local_embeddings.py](../scripts/local_embeddings.py) pins each model to a Hugging Face revision and checks every file against its SHA-256. It caches the files in `PKM_MODEL_CACHE` (default `~/.cache/rust-pkm-models`), outside the repository. Each model runs in its own process so its peak memory is measured separately. `--threads` sets the ONNX Runtime threads (default 1).

```sh
python3 scripts/evaluate_rag.py target/debug/pkm-mcp \
  --local-model all-MiniLM-L6-v2 --local-model bge-small-en-v1.5 \
  --local-model snowflake-arctic-embed-xs --local-model nomic-embed-text-v1.5 \
  --local-model embeddinggemma-300m
python3 scripts/evaluate_rag.py target/debug/pkm-mcp \
  --fixture scripts/fixtures/rag_english_heldout.json --local-model ...
```

The runner creates a temporary fixture vault and starts the MCP server in read-only mode. The OpenRouter run makes one embeddings request with the synthetic passage text and queries. The JSON report includes per-query results, aggregate metrics, model metadata, and the total duration of the embedding request.

## Method

- **Lexical** calls the current `search` MCP tool and follows its cursors. The runner retains the byte range and text actually returned by the tool.
- **BM25** (k1 1.2, b 0.75) ranks the same one-line passages in the runner. It is a comparator, not product code. Terms are case- and accent-folded, a few stopwords are removed, and a light suffix stripper matches common English inflections. Tokens containing digits, such as `INC-20417`, `JA-25.50`, or dates, stay whole and are not stemmed.
- **Dense** embeds one line at a time and ranks by cosine similarity. Dense citations use the full line's byte range and revision. Local models use the retrieval prompts from their model cards.
- **Hybrid** combines two rankings with reciprocal rank fusion at k=60. Only the first 20 in-scope, unique passages from each ranking participate. The first run fused MCP search with dense. From the second run on, hybrid fuses BM25 with dense.
- All methods apply the same folder constraint and collapse exact passage duplicates, ignoring whitespace and case. The runner applies the folder constraint to the exhaustive candidate lists before ranking fusion and scoring. The production search tool has no folder filter in this revision.
- Hit@3 counts answerable queries with a labeled excerpt in the first three unique results. MRR@10 measures the rank of the first match within ten (the first run reported MRR@3). Recall@3 and nDCG@3 and @10 also account for questions with multiple relevant passages. A duplicate group counts as one relevance unit. Multi-passage queries also report whether every required passage is in the top three. Queries with labeled distractors, such as a superseded rule or a different ticket, report whether a distractor ranks above the first evidence. Hit@3 and MRR@10 carry 95% bootstrap intervals over queries (2,000 resamples, fixed seed). Per-category counts are reported, but the categories are too small for intervals.
- For questions without evidence, the runner reports a threshold-free AUC and a threshold sweep for the top dense cosine, the top-to-second cosine margin, and the top BM25 score. It applies no threshold to the rankings.
- The runner resolves every reported top-three citation through MCP and checks the exact excerpt. It checks that retrieval leaves the fixture bytes and file set intact, then makes one external edit and verifies the previous citation becomes stale.

The two queries without supporting evidence report whether each ranking returns candidates. This measures retrieval behavior. Answer generation and abstention require a separate evaluation. The fixture stresses known lexical limitations and is too small to estimate production performance or choose an embedding provider.

## First run

On December 5, Iris built `pkm-mcp` from `d5feeb4` and verified the script and fixture against their supplied SHA-256 checksums. OpenRouter returned `text-embedding-3-small` with 1,536 dimensions. The single request covered 47 inputs and 477 prompt tokens. It took 1.3 seconds and reported a cost of $0.00000954. This duration covers the combined corpus and query request.

| Ranking | Hit@3 | MRR@3 | Recall@3 | nDCG@3 | No-evidence queries with candidates | Verified citations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Lexical | 5/13 | 0.385 | 0.385 | 0.385 | 0/2 | 5 |
| Dense | 13/13 | 1.000 | 1.000 | 1.000 | 2/2 | 45 |
| Hybrid | 13/13 | 1.000 | 1.000 | 1.000 | 2/2 | 45 |

Dense and hybrid returned identical ordered top three results for all 15 queries. Both found the passage about an emergency replacement for “Who can authorize an urgent swap at night?” and recovered both labeled gateway passages for the multi-passage query. Lexical search returned no hits for either question because it requires every normalized query word on the same line. The scoped results stayed inside their requested folders, duplicate passages occupied one result position, all 95 returned citations resolved to their exact excerpts, and the previous citation became stale after the external edit.

The next ranking comparison should use a held-out English set with ambiguous queries, exact identifiers, stronger lexical ranking, and harder distractors. Both embedding rankings returned candidates for both questions without evidence, so the answer evaluation should explicitly score abstention as well as cited answers.

## Held-out run with local models

On December 5, the runner evaluated five local models on CPU (Intel Xeon at 2.10 GHz, ONNX Runtime 1.29.0, one intra-op thread, 8-bit quantized ONNX files). The models were all-MiniLM-L6-v2, bge-small-en-v1.5, snowflake-arctic-embed-xs, nomic-embed-text-v1.5, and EmbeddingGemma 300M. Iris proposed the arctic and nomic models, the bootstrap intervals, the distractor counts, and the AUC view of abstention. The configurations were fixed before the held-out set was used. On the development set, every dense and hybrid ranking found evidence for all 13 answerable queries and BM25 found 11, so the set could not separate the models. The held-out set has 22 notes, 81 passages, and 45 queries: 35 answerable and 10 without evidence. Its SHA-256 is `ab3fe4907de6f4e6cd0f1acc240c77bd20f308960da3b3af5d6dc2600a60f7f4`. Full reports, including revisions, prompts, and per-query results, are in [rag-results](rag-results/).

| Ranking | Hit@3 | 95% CI | MRR@10 | nDCG@10 | Multi-passage complete | Distractor above evidence |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| MCP search | 6/35 | 0.06–0.31 | 0.171 | 0.171 | 0/3 | 0/12 |
| BM25 | 31/35 | 0.77–0.97 | 0.812 | 0.844 | 2/3 | 3/12 |
| Dense all-MiniLM-L6-v2 | 34/35 | 0.91–1.00 | 0.917 | 0.931 | 2/3 | 2/12 |
| Hybrid all-MiniLM-L6-v2 | 32/35 | 0.80–1.00 | 0.842 | 0.876 | 2/3 | 2/12 |
| Dense bge-small-en-v1.5 | 31/35 | 0.77–0.97 | 0.864 | 0.888 | 1/3 | 0/12 |
| Hybrid bge-small-en-v1.5 | 32/35 | 0.80–1.00 | 0.811 | 0.856 | 2/3 | 2/12 |
| Dense snowflake-arctic-embed-xs | 34/35 | 0.91–1.00 | 0.936 | 0.949 | 2/3 | 1/12 |
| Hybrid snowflake-arctic-embed-xs | 32/35 | 0.80–1.00 | 0.827 | 0.875 | 2/3 | 2/12 |
| Dense nomic-embed-text-v1.5 | 34/35 | 0.91–1.00 | 0.960 | 0.970 | 2/3 | 1/12 |
| Hybrid nomic-embed-text-v1.5 | 32/35 | 0.80–1.00 | 0.863 | 0.903 | 2/3 | 2/12 |
| Dense embeddinggemma-300m | 34/35 | 0.91–1.00 | 0.950 | 0.965 | 2/3 | 0/12 |
| Hybrid embeddinggemma-300m | 32/35 | 0.80–1.00 | 0.827 | 0.876 | 2/3 | 2/12 |

| Model | License | Files | Load | Peak RSS | Passage p50 / p95 | Query p50 / p95 | Top-cosine AUC |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| all-MiniLM-L6-v2 | Apache-2.0 | 23 MiB | 0.09 s | 105 MiB | 2.3 / 3.6 ms | 1.6 / 2.2 ms | 0.73 |
| bge-small-en-v1.5 | MIT | 33 MiB | 0.16 s | 128 MiB | 4.5 / 8.0 ms | 4.5 / 5.4 ms | 0.81 |
| snowflake-arctic-embed-xs | Apache-2.0 | 23 MiB | 0.09 s | 106 MiB | 2.2 / 3.5 ms | 2.4 / 2.8 ms | 0.77 |
| nomic-embed-text-v1.5 | Apache-2.0 | 132 MiB | 0.39 s | 258 MiB | 18.7 / 27.3 ms | 14.2 / 28.0 ms | 0.71 |
| embeddinggemma-300m | Gemma Terms of Use | 315 MiB | 1.37 s | 1505 MiB | 260.0 / 288.0 ms | 243.3 / 285.4 ms | 0.76 |

- The current MCP search found evidence for 6 of 35 queries because it requires every query word on one line. BM25 found 31. It found evidence for every identifier, negation, filter, and distractor question, and missed three paraphrases and the Okafor question described below.
- Four dense models found evidence for 34 of 35 queries, and bge-small-en-v1.5 for 31. The intervals overlap, so this set cannot rank the four leading models. nomic-embed-text-v1.5 and EmbeddingGemma had the best MRR. snowflake-arctic-embed-xs came close at about one eighth of nomic's latency and one fourteenth of EmbeddingGemma's memory.
- Hybrid fusion with BM25 lowered MRR for every model. It raised Hit@3 only for bge-small-en-v1.5, from 31 to 32. BM25 pushed word-overlap passages into the paraphrase results (“How do I get into the building on Saturday?” and the beeping freezer). Simple RRF should not be the default before score-aware fusion or reranking has been tested.
- A superseded rule and a draft date outranked the current passage for BM25 and every hybrid (`lone-working`, `rm10-shipped`). Dense bge-small-en-v1.5 and EmbeddingGemma kept evidence ahead of all 12 distractors. Ranking alone cannot settle which of two dated statements is current; the answer step must show both citations.
- Every method missed the complete pair for “What does Dr. Okafor approve and how should I ask her?”. The line “Prefers requests by email, not chat…” does not mention its note's subject, Dr. Okafor. One-line passages lose the note title and heading. The next chunking test should embed passages with their note title and heading path.
- No ranking abstained, because none applies a threshold. The top cosine separated questions without evidence from answerable ones with an AUC between 0.71 and 0.81. At any threshold that dropped no answerable query, bge-small-en-v1.5 abstained on 1 of 10 such questions, EmbeddingGemma on 3, and the other models on none. A retrieval threshold is not a usable refusal signal. Abstention must be measured on generated answers with citations.
- Every reported top-three citation resolved to its exact excerpt through MCP. Retrieval left the fixture intact, and an external edit made the previous citation stale.
- Iris advised selecting configurations only on the development set. The held-out set has now been used once for these configurations. Tuning prompts, fusion, or thresholds against it would overfit, so a final model choice needs a new held-out set.

