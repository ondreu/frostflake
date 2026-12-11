# Syntax checks

The harness is a standalone workspace. It holds synthetic note fixtures,
expected syntax from the legacy consumers, and the test interface for
parser candidates. The interface lives in [`src/lib.rs`](src/lib.rs).
[`src/comrak.rs`](src/comrak.rs) adapts the `pkm-syntax` projection.

Implement `Candidate` by returning your parser's tree, mapping it to a
`Snapshot`, and rendering that same tree to test HTML. The dialects are
`Note` for the PKM rules, `CommonMark` for the standard examples, and
`Gfm` for the GFM examples. Use UTF-8 byte offsets from the original
source. Supply leaves in traversal order and semantic nodes in source
preorder. The fixture labels describe observations, independent of the
production enum and JSON schema. The relevant nodes can stand in for
atomic syntax such as line endings, a BOM, and task markers.

- `fixtures::read_cases` loads a suite from `fixtures/` or `agreement/`.
  Call `fixtures::check(&candidate, &case)` on each case. An expectation
  can require an exact range, containment of an anchor, or absence of
  intersecting syntax. It can constrain the ancestor kind or decoded
  detail. By default it checks every occurrence of the anchor.
  Set `occurrence` to a zero-based index to select a single occurrence.
- `generated::blocks_cases` replays the original 3,000 block samples.
  `generated::merge_cases` replays 500 rounds with base, both edits, and
  the combined note, for 2,000 inputs. These test syntax invariants
  separately from legacy merge ordering and editor patch behavior.
- Read the pinned spec files and pass the contents to `spec::commonmark`
  and `spec::gfm`. Call `spec::run(&candidate, &examples)` and assert that
  `report.failed` is empty. The runner compares the test renderer's
  output with the examples' HTML and reports case IDs and diffs. The
  comrak adapter renders the same upstream AST used to build the lossless
  tree. The runner checks the projection's ranges independently. The 11
  GFM literal autolink examples are explicit exclusions. HTML tag
  filtering and the other GFM extension examples remain in the suite.
- Run `fuzz_input(&candidate, bytes)` from the cargo-fuzz target. It
  forwards valid UTF-8 to the candidate in all three dialects, propagates
  parser panics, and checks leaf tiling, UTF-8 endpoints, monotonic node
  starts, and parent containment. The
  [`fuzz/fuzz_targets/tiling.rs`](fuzz/fuzz_targets/tiling.rs) target also
  checks the production projection with reduced depth and node limits.

The harness self-tests use a synthetic character partitioner and fixed
mock trees to exercise failure reporting. The candidate tests run the
fixture matrix, legacy agreement cases, generated-input smoke, limit
checks, and pinned spec suites when `PKM_SPEC_DIR` is set. The catalog
sources point to Obsidian documentation or the legacy tests at `c042287`.
The generated CommonMark differential uses pulldown-cmark as a dev-only
oracle for block nesting and link and image destinations, with extensions
disabled and examples confined to closed fences and loose lists.

From this directory:

```sh
export CARGO_INCREMENTAL=0
bash fetch-specs.sh
PKM_SPEC_DIR="$PWD/specs" cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
python3 seed-corpus.py
cargo +nightly fuzz run tiling -- -max_total_time=30
```

Repository CI builds `pkm-web` in release mode for
`wasm32-unknown-unknown`, checks that the syntax ABI works without WASM
imports, compares native and WASM tree hashes, and reports raw and
Brotli quality-11 sizes. A2 sets the compressed size limit.

To measure parser cold and warm times from the workspace root, install
the Chromium Playwright driver, then run:

```sh
cargo build --locked --release -p pkm-syntax --example measure_syntax
cargo build --locked --release --target wasm32-unknown-unknown \
  -p pkm-syntax --example measure_syntax
python3 crates/pkm-syntax/harness/measure.py --chromium "$(command -v chromium)"
```

The timing probe reports input-buffer allocation and transfer separately
from parsing. It also reports browser module compilation and instance
creation, plus an empty parse and first full parse after it in a separate
process or instance. Empty-parse time is an initialization control.
