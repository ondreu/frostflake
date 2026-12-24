# English retrieval evaluation

There are two development sets for comparing and choosing configurations, and one sealed held-out set.

- [rag_english_dev.json](../scripts/fixtures/rag_english_dev.json) uses 18 synthetic Markdown notes, 32 passages, and 15 English queries. Thirteen queries have labeled evidence and two have no supporting passage. The cases cover exact wording, accent folding in English, inflection, paraphrase, folder constraints, duplicate passages, and a query with two relevant passages.
- [rag_english_dev2.json](../scripts/fixtures/rag_english_dev2.json) was the first held-out set. It was written and committed (`85f6a3d`) before any model ran on it, and it was used once for the held-out run below. It is tuning data now: 22 notes, 59 passages, and 45 queries, 10 of them without evidence.
- Held-out v2 was written by Iris independently and stays outside the repository until the frozen configuration has run on it once. It has 25 notes, 115 passages, and 60 queries, including 12 without evidence, 5 that need the note title or heading, and 5 dated conflicts. Its SHA-256 is `dded876265aee98d776033e0f19eba91cc045d6d5abf7d50498bad2556a18dac`.

Fixtures use schema 2: notes are raw Markdown with frontmatter, and labels name a path and the exact passage text, so a parser change cannot silently move a label. Every note has an `updated` date in its frontmatter. A note is archived if its frontmatter says `status: archived` or its path starts with `Archive/`. Passages are the non-blank lines outside the frontmatter that are not ATX headings. The title is the first H1, or the file name. The two development sets were converted from the earlier line lists; the conversion added frontmatter dates, kept every passage, and stopped counting heading lines as passages.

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
  --fixture scripts/fixtures/rag_english_dev2.json --local-model ...
```

`--chunk` selects the text indexed for each passage and can be repeated: `line` (the line alone), `title` (`Title > Heading > Subheading: line`), or `previous` (the previous line of the same section, then the line). `--fusion` selects hybrid fusions and can be repeated: `rrf`, `rrf:W`, `minmax:W`, or `zscore:W`, where W is the dense share. `--reranker ms-marco-MiniLM-L-6-v2` reranks the top 20 of every hybrid with a local cross-encoder. The frozen configuration in [rag_config.json](../scripts/rag_config.json) fixes all of these, and the runner refuses it when its constants differ.

```sh
python3 scripts/evaluate_rag.py target/debug/pkm-mcp \
  --config scripts/rag_config.json --fixture scripts/fixtures/rag_english_dev2.json
```

The runner creates a temporary fixture vault and starts the MCP server in read-only mode. The OpenRouter run makes one embeddings request with the synthetic passage text and queries. The JSON report includes per-query results, aggregate metrics, model metadata, and the total duration of the embedding request.

## Method

- **Lexical** calls the current `search` MCP tool and follows its cursors. The runner retains the byte range and text actually returned by the tool.
- **BM25** (k1 1.2, b 0.75) ranks the same one-line passages in the runner. It is a comparator, not product code. Terms are case- and accent-folded, a few stopwords are removed, and a light suffix stripper matches common English inflections. Tokens containing digits, such as `INC-20417`, `JA-25.50`, or dates, stay whole and are not stemmed.
- **Dense** embeds one passage at a time in the selected chunk template and ranks by cosine similarity. Citations always use the source line's byte range and revision, whatever text was embedded. Local models use the retrieval prompts from their model cards. BM25 indexes the same chunk text.
- **Hybrid** fuses BM25 and dense built on the same chunk template. RRF (k=60) uses the first 20 in-scope, unique passages from each ranking, with optional weights. Min-max and z-score fusion normalize the BM25 score and the cosine over every in-scope passage, then add them with the dense share W. The first run fused MCP search with dense. From the second run on, hybrid fuses BM25 with dense.
- **Reranked** hybrids reorder the top 20 by the logit of a local cross-encoder over the query and the chunk text.
- All methods apply the same folder constraint and collapse exact passage duplicates, ignoring whitespace and case. The runner applies the folder constraint to the exhaustive candidate lists before ranking fusion and scoring. The production search tool has no folder filter in this revision.
- Hit@3 counts answerable queries with a labeled excerpt in the first three unique results. MRR@10 measures the rank of the first match within ten (the first run reported MRR@3). Recall@3 and nDCG@3 and @10 also account for questions with multiple relevant passages. A duplicate group counts as one relevance unit. Multi-passage queries also report whether every required passage is in the top three. Queries with labeled distractors, such as a superseded rule or a different ticket, report whether a distractor ranks above the first evidence. Hit@3 and MRR@10 carry 95% bootstrap intervals over queries (2,000 resamples, fixed seed). Per-category counts are reported, but the categories are too small for intervals.
- For questions without evidence, the runner reports a threshold-free AUC and a threshold sweep for the top dense cosine, the top-to-second cosine margin, the top BM25 score, and the top reranker logit. It applies no threshold to the rankings.
- The runner resolves every top-five citation through MCP and checks the exact excerpt. Reports list the top five passage IDs per query and method, and a `passages` table gives each passage's citation, text, title, heading path, `updated` date, and archive status for the answer step. It checks that retrieval leaves the fixture bytes and file set intact, then makes one external edit and verifies the previous citation becomes stale.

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


## Answer-level abstention on the held-out set

On December 5, Iris ran an answer step on the held-out set at `4c24aa2`, in her own scratch environment (not on the laptop). It used two retrievers, each returning its top five passages: BM25 from `scripts/evaluate_rag.py` and dense snowflake-arctic-embed-xs (ONNX Runtime 1.32.0, one thread). The `pkm-mcp` binary had SHA-256 `f4970506064cf089dda219c0d719d120ee68a77f94613d54cc6bdd2a3990fa70`. All 403 returned citations resolved through `resolve_citation` as `current` with the exact excerpt.

The answer model was `openai/gpt-4o-mini` at temperature 0 with at most 400 output tokens, one call per query and retriever (90 calls, no errors). The fixed prompt was:

```text
Answer the question using only the numbered passages below. Do not use outside knowledge.
Cite the passage number for every claim in square brackets, for example [1].
If the passages do not answer the question, respond exactly: Not in the notes.
If the passages conflict, explicitly mention the conflict and prefer the current or authoritative evidence over superseded, draft, or archived statements.
```

| Retriever | Answerable: correct and cited | Wrong | Abstained | No evidence: abstained | Distractors: current evidence cited | Conflict mentioned | Distractor cited | Tokens | Cost | p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25 | 31/35 | 2 | 2 | 10/10 | 11/12 | 2/12 | 3/12 | 10,422 | $0.0020 | 797 / 1366 ms |
| Dense snowflake-arctic-embed-xs | 33/35 | 1 | 1 | 10/10 | 11/12 | 1/12 | 1/12 | 11,728 | $0.0022 | 829 / 1182 ms |

- With the refusal instruction, the answer step abstained on all 10 questions without evidence for both retrievers, and no answer used an invalid citation number. A retrieval threshold could not do this (see above), so abstention belongs in the answer step.
- No answer was correct without a relevant citation. BM25 abstained on two paraphrases that dense answered correctly (`freezer-alarm`, `weekend-entry`). Dense abstained once on the identifier query `ticket-inc-20417` even though the evidence was ranked first.
- `heating-night` with BM25 was the only answer taken from a distractor: it gave 21:00 from the archived 2025 note instead of the current 22:00. When both dated statements were retrieved, the model mentioned the conflict only in some answers: BM25 did for `rm10-shipped` and `lone-working`, and dense only for `rm10-shipped`. Dense answered `lone-working` correctly without mentioning the archived rule. The answer step should show the conflict reliably, for example by passing note dates and archive status with each passage.
- `okafor-requests` was wrong for both retrievers. The answers cited the journal and reagents passages and missed the email preference, which supports the title-and-heading chunking test. `grant-finance` was counted correct but gave the role instead of the name. Dense `freezing-speed` added a non-gold citation.
- The scoring is Iris's manual reading of 90 answers on a set already used for ranking, from one model and one prompt. It shows that the answer step can refuse; it does not choose a model or prompt.
- The runner now also reports the top five IDs and citations per query (`top5`), as Iris proposed. The answer calls ran in standalone scripts, and the reports in [rag-results](rag-results/) predate this field.

## Tuning on the development sets

Iris agreed to this protocol on December 5. The used held-out set became the second development set. Chunk templates, fusion, and the reranker were compared on the two development sets only. The configuration was then frozen in [rag_config.json](../scripts/rag_config.json) before the sealed held-out v2 run, together with a decision rule for the default model. The development set still saturates (every dense ranking found evidence for all 13 answerable queries), so the comparison below comes from the second development set. Its numbers are tuning results and overstate what a new set would show. The frozen configuration's reports for both sets are in [rag-results](rag-results/).

| Ranking on dev2 | Hit@3 | MRR@10 | 95% CI | Multi-passage complete | Distractor above evidence |
| --- | ---: | ---: | --- | ---: | ---: |
| BM25, line | 32/35 | 0.845 | 0.74–0.94 | 2/3 | 3/12 |
| BM25, title | 34/35 | 0.905 | 0.83–0.97 | 3/3 | 2/12 |
| Dense bge-small-en-v1.5, line | 33/35 | 0.875 | 0.78–0.95 | 1/3 | 0/12 |
| Dense bge-small-en-v1.5, title | 35/35 | 0.957 | 0.90–1.00 | 3/3 | 1/12 |
| Hybrid bge-small-en-v1.5, line, z-score 0.7 | 33/35 | 0.906 | 0.82–0.98 | 2/3 | 0/12 |
| Hybrid bge-small-en-v1.5, title, RRF | 35/35 | 0.924 | 0.86–0.99 | 3/3 | 2/12 |
| Hybrid bge-small-en-v1.5, title, z-score 0.7 | 35/35 | 0.938 | 0.88–0.99 | 3/3 | 1/12 |
| Dense snowflake-arctic-embed-xs, line | 35/35 | 0.967 | 0.92–1.00 | 2/3 | 1/12 |
| Dense snowflake-arctic-embed-xs, title | 35/35 | 0.900 | 0.83–0.96 | 3/3 | 2/12 |
| Hybrid snowflake-arctic-embed-xs, line, z-score 0.7 | 35/35 | 0.929 | 0.86–0.99 | 2/3 | 1/12 |
| Hybrid snowflake-arctic-embed-xs, title, RRF | 35/35 | 0.895 | 0.82–0.96 | 3/3 | 3/12 |
| Hybrid snowflake-arctic-embed-xs, title, z-score 0.7 | 35/35 | 0.914 | 0.84–0.97 | 3/3 | 2/12 |
| Dense nomic-embed-text-v1.5, line | 35/35 | 0.962 | 0.91–1.00 | 2/3 | 1/12 |
| Dense nomic-embed-text-v1.5, title | 35/35 | 0.938 | 0.87–0.99 | 2/3 | 2/12 |
| Hybrid nomic-embed-text-v1.5, line, z-score 0.7 | 34/35 | 0.940 | 0.86–1.00 | 2/3 | 0/12 |
| Hybrid nomic-embed-text-v1.5, title, RRF | 35/35 | 0.895 | 0.82–0.96 | 2/3 | 3/12 |
| Hybrid nomic-embed-text-v1.5, title, z-score 0.7 | 35/35 | 0.938 | 0.88–0.99 | 3/3 | 1/12 |
| Dense embeddinggemma-300m, line | 35/35 | 0.981 | 0.94–1.00 | 2/3 | 0/12 |
| Dense embeddinggemma-300m, title | 35/35 | 0.986 | 0.96–1.00 | 2/3 | 0/12 |
| Hybrid embeddinggemma-300m, line, z-score 0.7 | 35/35 | 0.948 | 0.89–1.00 | 2/3 | 0/12 |
| Hybrid embeddinggemma-300m, title, RRF | 35/35 | 0.919 | 0.85–0.99 | 2/3 | 2/12 |
| Hybrid embeddinggemma-300m, title, z-score 0.7 | 35/35 | 0.971 | 0.93–1.00 | 2/3 | 0/12 |
| Reranked arctic-xs hybrid, line, z-score 0.7 | 34/35 | 0.943 | 0.87–1.00 | 2/3 | 1/12 |
| Reranked arctic-xs hybrid, title, z-score 0.7 | 35/35 | 0.938 | 0.88–0.99 | 3/3 | 2/12 |

- Converting the fixture changed the baselines slightly. Heading lines are no longer passages, so a few near-matches disappeared: BM25 on lines went from 31 to 32 of 35 and dense snowflake-arctic-embed-xs from 34 to 35.
- The `title` template fixed the Okafor question (“What does Dr. Okafor approve and how should I ask her?”) for BM25 and for the z-score hybrids of every model except EmbeddingGemma, and it raised BM25 to 34 of 35. It helped bge-small-en-v1.5 most (MRR from 0.875 to 0.957) and EmbeddingGemma slightly. It lowered dense MRR for snowflake-arctic-embed-xs, nomic-embed-text-v1.5, and all-MiniLM-L6-v2, and the intervals overlap everywhere.
- The `previous` template lowered MRR for every model and for BM25, and it was dropped. Min-max fusion was close to z-score fusion at the same weight, and only z-score was kept.
- Z-score fusion with dense share 0.7 beat plain RRF for every model and both templates and raised no distractor counts. The best dense rankings still had the highest MRR, within overlapping intervals.
- The cross-encoder reranked almost the same candidates whatever the base hybrid, so all reranked hybrids scored within 0.001 of each other: MRR 0.943 on lines and 0.938 with titles. That matched the better hybrids but did not beat the best dense rankings. It took 3.6 ms per pair at the median (about 70 ms for 20 candidates per query) with 23 MiB of files and 105 MiB of memory. Its weights are Apache-2.0 but were trained on MS MARCO, whose terms need a check before shipping it. Its top logit separated questions without evidence with an AUC of 0.77 to 0.80, no better than the cosine.
- The frozen configuration runs bge-small-en-v1.5, snowflake-arctic-embed-xs, nomic-embed-text-v1.5, and EmbeddingGemma on the `line` and `title` templates, with RRF as the baseline and z-score at 0.7, and reranks every hybrid. all-MiniLM-L6-v2 was dropped because snowflake-arctic-embed-xs has the same size and did at least as well.


## Held-out v2 run with the frozen configuration

On December 5, Iris ran the frozen configuration once on held-out v2 at `47a9517`, after checking the SHA-256 of the configuration, runner, model script, and dev2 fixture. The run used ONNX Runtime 1.32.0 with one thread on an Intel N100, and a `pkm-mcp` binary with SHA-256 `36ed780434244d65306a88ee97fc695e2bf3829eeb91275b35e2cc95b2e9b03c`. A first foreground attempt was killed by her terminal's 420-second limit before it wrote any output. The identical command then completed in the background, and no results were seen in between. Held-out v2 has 48 answerable queries and 12 without evidence. After the run, Iris sent the fixture, which matched the sealed SHA-256, and it is now in [rag_english_heldout_v2.json](../scripts/fixtures/rag_english_heldout_v2.json). The same frozen runner then regenerated the report in this container (ONNX Runtime 1.29.0, Intel Xeon). The table and [the committed report](rag-results/2026-12-05-heldout-v2.json) come from that reproduction, with every top-five citation resolved as current, the fixture left intact, and the stale-citation check passed. It matched Iris's run except for three nomic-embed-text-v1.5 and bge-small-en-v1.5 values within the intervals: Iris had 0.905 for the bge-small-en-v1.5 hybrid, 0.910 for dense nomic-embed-text-v1.5, and 48/48, 0.924, and 4/4 multi-passage for the nomic-embed-text-v1.5 hybrid. These are probably near-ties that ordered differently under another ONNX Runtime version and CPU. The decision is the same in both runs.

| Ranking on held-out v2 | Hit@3 | MRR@10 | 95% CI | Multi-passage complete | Distractor above evidence | Heading context Hit@3 | Dated conflict Hit@3 |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| MCP search | 7/48 | 0.146 | 0.06–0.25 | 0/4 | 0/20 | 0/5 | 0/5 |
| BM25, line | 41/48 | 0.737 | 0.63–0.83 | 2/4 | 6/20 | 1/5 | 5/5 |
| BM25, title | 46/48 | 0.838 | 0.75–0.91 | 2/4 | 2/20 | 4/5 | 5/5 |
| Dense snowflake-arctic-embed-xs, line | 42/48 | 0.788 | 0.69–0.87 | 2/4 | 4/20 | 1/5 | 5/5 |
| Hybrid snowflake-arctic-embed-xs, line, z-score 0.7 | 43/48 | 0.770 | 0.68–0.85 | 1/4 | 5/20 | 2/5 | 5/5 |
| Hybrid snowflake-arctic-embed-xs, title, RRF | 47/48 | 0.872 | 0.80–0.93 | 2/4 | 3/20 | 5/5 | 5/5 |
| Dense bge-small-en-v1.5, title | 46/48 | 0.910 | 0.84–0.96 | 3/4 | 1/20 | 3/5 | 5/5 |
| Hybrid bge-small-en-v1.5, title, z-score 0.7 | 47/48 | 0.915 | 0.85–0.97 | 3/4 | 0/20 | 4/5 | 5/5 |
| Dense snowflake-arctic-embed-xs, title | 48/48 | 0.910 | 0.85–0.96 | 3/4 | 1/20 | 5/5 | 5/5 |
| **Hybrid snowflake-arctic-embed-xs, title, z-score 0.7** | **47/48** | **0.925** | **0.86–0.98** | 2/4 | 0/20 | 5/5 | 5/5 |
| Dense nomic-embed-text-v1.5, title | 48/48 | 0.920 | 0.86–0.97 | 4/4 | 1/20 | 5/5 | 5/5 |
| Hybrid nomic-embed-text-v1.5, title, z-score 0.7 | 47/48 | 0.922 | 0.86–0.97 | 3/4 | 1/20 | 5/5 | 5/5 |
| Dense embeddinggemma-300m, title | 48/48 | 0.948 | 0.90–0.99 | 3/4 | 1/20 | 5/5 | 5/5 |
| Hybrid embeddinggemma-300m, title, z-score 0.7 | 47/48 | 0.953 | 0.90–0.99 | 4/4 | 0/20 | 5/5 | 5/5 |
| Reranked snowflake-arctic-embed-xs hybrid, title, z-score 0.7 | 48/48 | 0.910 | 0.84–0.96 | 3/4 | 3/20 | 5/5 | 5/5 |

- **Decision.** The decision rule selects the z-score hybrid of snowflake-arctic-embed-xs with the `title` template as the default (Apache-2.0, 23 MiB). It had the higher MRR of the two permissive hybrids (0.925 against 0.915 for bge-small-en-v1.5, 0.905 in Iris's run). Dense alone, nomic-embed-text-v1.5, EmbeddingGemma, and the reranker all had overlapping intervals, so none replaces the default. EmbeddingGemma stays the optional quality ceiling, and the reranker stays optional.
- The `title` template held up and mattered more than on dev2. It raised BM25 from 41 to 46 of 48 and the snowflake-arctic-embed-xs hybrid from MRR 0.770 to 0.925, and heading-context queries from 1–2 to 4–5 of 5. Every dense and hybrid title ranking found the evidence for at least 46 of 48. With titles, z-score fusion beat plain RRF (0.925 against 0.872) and lowered distractor rankings from 3 to 0. The current MCP search found 7 of 48.
- Fusion kept distractors down: the default hybrid placed no distractor above the evidence in 20 cases, against 6 for BM25 on lines. Every BM25, dense, and hybrid ranking found the current statement for all five dated conflicts.
- The reranker did not help on held-out v2: it lowered MRR from 0.925 to 0.910 and raised distractor rankings from 0 to 3. Its top logit was the best confidence signal for questions without evidence (AUC 0.85 on lines, 0.89 with titles), ahead of the top cosine (0.77 to 0.90, best for EmbeddingGemma) and BM25 (0.71). The runner still applies no retrieval threshold.
- The intervals are wide with 48 answerable queries, so these numbers support a default, not a ranking of the leading models.

## Answer step with passage metadata

Iris reran the answer step on dev2 with the same model and prompt as before. The only change was a passage header with the note's `updated` date, archive status, and heading path: `[n] path (updated: date; archived: yes/no) heading path: text`. The passages were the top five of three rankings from the frozen dev2 report.

| Retriever | Answerable: correct and cited | Wrong | Abstained | No evidence: abstained | Distractors: current evidence cited | Conflict mentioned | Distractor cited | Distractor used as answer | Cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BM25, line | 32/35 | 1 | 2 | 10/10 | 12/12 | 1/12 | 1/12 | 0/12 | $0.0025 |
| Dense snowflake-arctic-embed-xs, line | 34/35 | 0 | 1 | 10/10 | 11/12 | 0/12 | 0/12 | 0/12 | $0.0028 |
| Hybrid snowflake-arctic-embed-xs, title, z-score 0.7 | 34/35 | 0 | 1 | 10/10 | 11/12 | 1/12 | 1/12 | 0/12 | $0.0028 |

- With dates and archive status, no answer used a distractor. Before, BM25 answered `heating-night` from the archived 2025 note; now it cited that note but gave the current time. All 135 calls succeeded with valid citation numbers, at a median of 0.88 s.
- The header did not make the model mention conflicts more often: 1, 0, and 1 of 12, against 2 and 1 of 12 before. Reporting a conflict reliably needs an explicit step, for example a rule in the answer prompt or a check in the product that shows both dated passages when they disagree.
- `okafor-requests` was still wrong with BM25 on lines. The dense and hybrid answers abstained on `ticket-inc-20417` even with the evidence ranked first.

## Distractor diagnostic on dev2

On December 6, Iris checked whether the conflict problem lies in ranking or in the answer step. She ran the default hybrid and BM25 (title template) on the 12 dev2 queries with distractors at `9d952fe` and recorded the ranks of the evidence and of the distractor in the top five. All top-five citations resolved (225 hybrid, 181 BM25).

| Query | Class | BM25 evidence / distractor | Hybrid evidence / distractor |
| --- | --- | --- | --- |
| ticket-inc-20417 | decoy | 1 / – | 1 / 2 |
| frz-0091-contents | decoy | 1 / – | 1 / 5 |
| heating-night | conflict | 2 / 1 | 1 / 2 |
| plasmid-temperature | decoy | 1 / 2 | 1 / 2 |
| interim-due | decoy | 1 / 3 | 1 / 2 |
| noisy-pump-ticket | decoy | 1 / 2 | 1 / 2 |
| rm10-shipped | conflict | 2 / 1 | 2 / 1 |
| lone-working | conflict | 1 / 2 | 2 / 1 |
| ethanol-cold-room | decoy | 1 / 4 | 1 / 3 |
| backup-antibodies | decoy | 1 / 2 | 1 / 2 |
| lab-spills | conflict, distractor outside the folder | 1 / – | 1 / – |
| journal-centrifuge | decoy, distractor outside the folder | 1 / – | 1 / – |

- Only four of the twelve are same-fact conflicts, and three are in scope. The other eight are decoys: transposed ticket numbers, a different freezer, interim and final dates, and compatible statements. The earlier “conflict mentioned 0–1 of 12” therefore had a ceiling of 3, and the rate was 1–2 of 3. Future answer-step reports score conflicts on the three in-scope cases and decoy handling separately.
- Ranking is not the blocker: both sides of every in-scope conflict were in the top five for both methods. The superseded side ranked first in two of three (BM25: heating-night and rm10-shipped; hybrid: rm10-shipped and lone-working). Note-level dates and archive status in search results, plus an explicit conflict rule in the tool description, address this. An archive or draft penalty would be a ranking change and must go through a frozen configuration and a sealed set.
- Iris's BM25 top five matched the frozen dev2 report on all 45 queries. The hybrid differed on 4 queries by adjacent swaps at ranks 2–5 (ONNX Runtime 1.28 there, 1.32 for the report), none among the distractor queries.

## Retrieval in Rust

The product ranks with `crates/pkm-retrieval`, which has no I/O and mirrors the evaluation: the same passages, `Title > Heading > ...: line` chunks, tokenizer, BM25 (k1 1.2, b 0.75, statistics over the whole vault), z-score fusion over every in-scope passage with BM25 0 for passages without a query term and population standard deviation, ties broken by `path:line`, and duplicate passages removed. `scripts/rag_golden.py` writes [rag_golden_scores.json](../scripts/fixtures/rag_golden_scores.json) from the Python code: passages, positive BM25 scores, the cosine of every in-scope passage, and the BM25 and hybrid rankings for both development sets. `cargo test -p pkm-retrieval` matches the passages and BM25 scores (to 1e-9) and reproduces both rankings for all 60 queries by feeding the recorded cosines into the Rust fusion, so the check needs no model.

`crates/pkm-embed` runs the pinned snowflake-arctic-embed-xs ONNX file with [tract](https://github.com/sonos/tract), a pure-Rust runtime, after checking each file's SHA-256. Inference parity was compared on all 91 dev passages and 60 queries (title template):

| Runtime | Min cosine to Python | Same dense top-1 | Median per text | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| tract 0.23.11 | 0.9985 | 60/60 | 12.9 ms | 68 MiB |
| ort 2.0.0-rc.14 (ONNX Runtime 1.31, static) | 0.9985 | 60/60 | 1.6 ms | 73 MiB |
| Python ONNX Runtime 1.29, basic instead of all graph optimizations | 0.9985 | 60/60 | | |

The Python reference used `ORT_ENABLE_ALL`, whose extended fusions round the dynamically quantized activations differently. Python with basic optimizations differs from it by the same amount as both Rust runtimes, so a minimum cosine near 0.9985 is the noise floor of this 8-bit model, and exact dense top-10 order is too strict a gate. At retrieval level, `cargo run --release -p pkm-embed --example golden_check -- <model cache>` replaces the recorded cosines with tract's: the hybrid top-three set matched for all 60 queries, Hit@3 matched (13/13 dev, 35/35 dev2), and MRR@10 matched (0.962 dev, 0.914 dev2). Only the deep tail of the top 20 differed, on near ties. tract is the default because it needs no native library or build-time download and can run on Android, iOS, and WASM; ORT is about eight times faster per text and can sit behind the same `PassageEmbedder` interface if indexing speed matters.

The MCP `search` tool now uses this code: the hybrid when the model is in `PKM_MODEL_CACHE` (default `~/.cache/rust-pkm-models`, filled by `scripts/fetch_model.sh`), otherwise BM25, with the ranking named in every response. `evaluate_rag.py --mcp-search bm25|hybrid` scores the MCP column end to end and passes each query's folder to the tool. On December 6, through MCP and with every top-five citation resolved, Rust BM25 matched Python `bm25@title` (Hit@3 12/13 on dev and 34/35 on dev2, MRR@10 0.846 and 0.905), and the Rust hybrid matched the Python hybrid (13/13 and 35/35, MRR@10 0.962 and 0.914).

## Persistent vectors and latency

Passage vectors persist outside the vault in `PKM_INDEX_CACHE`, `$XDG_CACHE_HOME/frostflake/index`, or `~/.cache/frostflake/index`, in a folder named by the SHA-256 of the canonical vault path, with one append-only file per model version (`PKM_INDEX_CACHE=off` keeps vectors in memory). Records are keyed by the SHA-256 of the chunk text, so a restart, a rename, or an edit embeds only passages whose chunk changed. A torn record, a foreign header, or a damaged file only costs re-embedding. The file is compacted when it holds more than twice the live passages.

On December 6, `scripts/search_latency.py` measured the release `pkm-mcp` in the 4-CPU cloud container on a generated English vault, with tract on one thread and 20 queries per start:

| Vault | Passages | Cold warm-up | Warm start | Query p50 / max | Peak RSS cold / warm | Vector file |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 200 notes | 1,821 | 31.7 s | 0.45 s | 38 / 49 ms | 87 / 77 MiB | 2.9 MB |
| 2,000 notes | 18,189 | 307 s | 0.48 s | 284 / 344 ms (cold), 270 / 341 ms (warm) | 176 / 157 MiB | 29.1 MB |

The first embedding costs about 17 ms per passage, so a large vault needs minutes once; after that, starts take under half a second. Instrumentation showed that building BM25 took about 150–190 ms of a 2,000-note query and reading the vault about 25 ms. The core now caches each chunk's BM25 terms by chunk hash (`TermCounts`, same scores; the golden test still matches Python), which cut the hybrid query to a p50 of 117 ms cold and 127 ms warm (maximum 241 and 313 ms) with the same peak RSS. A faster first pass could batch passages or use `ort` behind the same interface.

After Iris's review on December 6 the file format moved to major version 2, with the codec in `pkm_retrieval::vector_codec` (no I/O) so mobile and web hosts share it: a header with magic, major and minor version, element type, dimension, the full model identity (repository, full revision, file SHA-256s, pooling, prefixes, token limit), and a header CRC-32; records carry a CRC-32, so a damaged record is skipped instead of yielding a wrong vector, and an unknown major version is rejected. Appends and compaction take a separate lock file with a short non-blocking retry; when another process holds it, the vectors stay in memory and a later call writes them. The cache directory is 0700 and its files 0600. Agent services such as Hermes should set `PKM_INDEX_CACHE` to persistent local storage, not to the vault's share; otherwise every restart embeds the vault again. Per-path folder names can duplicate a vault seen through different mounts, which costs space, not correctness. A rename re-embeds a note's passages only when its title comes from the file name.

Write results from `edit_note` and `apply_batch` now carry `search_index`: the ranking, `dense` (`unavailable` without a model, `pending` when passages of the written notes have no vector yet, `current` otherwise), and `pending_passages`. Lexical search has no index to report because every query reads the saved Markdown. After a write MCP embeds the pending passages in the background; a hybrid search that runs first embeds them itself, so results always reflect the saved text.

## The model since December 24: Bekko

`MODEL` in `crates/pkm-embed` is now [bekko-embedding-v1-a8m](https://huggingface.co/hotchpotch/bekko-embedding-v1-a8m) (MIT), pinned by revision and SHA-256 as before. It replaces snowflake-arctic-embed-xs, an English model. The sections above describe the old one; the golden scores and `golden_check` still use it, as they test the Rust fusion against Python.

Measured with tract on one thread, on 115 passages and 78 questions; the Czech ones are few and were written for this comparison:

| | Arctic XS | Bekko a8m | Granite 97m | e5-small |
| --- | ---: | ---: | ---: | ---: |
| One passage | 20 ms | 3.8 ms | 51 ms | 56 ms |
| English, answer in the top 3 | 48/48 | 47/48 | 48/48 | 47/48 |
| Czech, answer in the top 3 | 4/24 | 13/24 | 22/24 | 18/24 |
| Download | 24 MB | 164 MB | 123 MB | 135 MB |
| Memory while opening | 97 MB | 574 MB | about 490 MB | 667 MB |

In the browser Bekko takes 631 MB. Memory is its price, so the app says it before the download, and the browser opens one model, not two. On desktop Linux the memory only needed while opening is given back.

Search by meaning keeps a passage above a cosine of 0.20 and no further than 0.25 behind the best one (`cargo run --release -p pkm-embed --example meaning_floor`).

Similar notes in Flake use the model too, once it has read every note: a note's passages are averaged, and `unrelated` (0.45 for Bekko) is the cosine from which two notes count as similar. Two texts about tides that share no telling word were pair 371 of 2,145 with Arctic and pair 4 with Bekko. Without the model, shared words decide as before.
