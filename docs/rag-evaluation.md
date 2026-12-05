# English retrieval evaluation

The fixture uses 18 synthetic Markdown notes, 32 passages, and 15 English queries. Thirteen queries have labeled evidence and two have no supporting passage. The cases cover exact wording, accent folding in English, inflection, paraphrase, folder constraints, duplicate passages, and a query with two relevant passages. The fixture and its relevance labels live in [rag_english.json](../scripts/fixtures/rag_english.json).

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

The runner creates a temporary fixture vault and starts the MCP server in read-only mode. The OpenRouter run makes one embeddings request with the synthetic passage text and queries. The JSON report includes per-query results, aggregate metrics, model metadata, and the total duration of the embedding request.

## Method

- **Lexical** calls the current `search` MCP tool and follows its cursors. The runner retains the byte range and text actually returned by the tool.
- **Dense** embeds one line at a time and ranks by cosine similarity. Dense citations use the full line's byte range and revision.
- **Hybrid** combines the two rankings with reciprocal rank fusion at k=60. Only the first 20 in-scope, unique passages from each ranking participate.
- All methods apply the same folder constraint and collapse exact passage duplicates, ignoring whitespace and case. The runner applies the folder constraint to the exhaustive candidate lists before ranking fusion and scoring. The production search tool has no folder filter in this revision.
- Hit@3 counts answerable queries with a labeled excerpt in the first three unique results. MRR@3 measures the rank of the first match. Recall@3 and nDCG@3 also account for questions with multiple relevant passages. A duplicate group counts as one relevance unit.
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
