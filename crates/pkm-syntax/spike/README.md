# A0 offset probe

This standalone crate contains synthetic English notes and experimental
tooling. The workspace builds no syntax-tree crate from it. The probe traces
pulldown-cmark events and projects event ranges onto an ordered sequence of
opening, closing, and leaf records. Semantic nodes such as link targets and
table delimiter rows are outside this projection. See the [A0 decision
record](../../../docs/syntax-tree.md#december-7-a0-decision) for the outcome.

Use Linux, Rust with the `wasm32-unknown-unknown` target, Python 3, Node, and
Chromium. From this directory:

```sh
export CARGO_INCREMENTAL=0
cargo test --locked
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo build --locked --release
cargo build --locked --release --lib --target wasm32-unknown-unknown
target/release/pkm-syntax-spike < corpus/comment-fence.md
target/release/pkm-syntax-spike < corpus/math-block.md
```

The timing tool measures the first call in a fresh process or WASM
instance, followed by the median of ten calls on each large input. Input
copying, process startup, and WASM compilation are outside the timed
interval. It reports native peak RSS and the WASM linear-memory high-water
size. The input corpus includes BOM, mixed line endings, Unicode, and tabs.
The four large stress inputs and one small depth-limit input are generated
by the tool. Install Playwright Core into a scratch directory and run:

```sh
browser_deps=$(mktemp -d)
npm install --prefix "$browser_deps" --no-audit --no-fund playwright-core@1.58.2
NODE_PATH="$browser_deps/node_modules" python3 measure.py
```

Pass `--chromium /path/to/chromium` to choose another executable. The tool
requires equal fingerprints for every source and zero WASM imports.

The optional HTML example builds pulldown's own renderer for the upstream
conformance baseline. The script compares the supplied CommonMark JSON suite
and the five extension sections of the GFM text suite.

```sh
cargo build --locked --release --example render --features html-probe
spec_dir=$(mktemp -d)
curl -fsSL https://spec.commonmark.org/0.31.2/spec.json -o "$spec_dir/commonmark.json"
curl -fsSL https://raw.githubusercontent.com/github/cmark-gfm/0.29.0.gfm.13/test/spec.txt \
  -o "$spec_dir/gfm.txt"
python3 conformance.py "$spec_dir/commonmark.json" "$spec_dir/gfm.txt"
```

For the raw module size comparison, build `pkm-web` at the same revision in
a scratch copy, with `cargo build --release --locked --target
wasm32-unknown-unknown -p pkm-web`. Save the baseline
`target/wasm32-unknown-unknown/release/pkm_web.wasm`. In the scratch copy,
add pulldown-cmark at the exact spike version with default features disabled
as a WASM-only pkm-web dependency. Include the probe's `src/lib.rs` in a
WASM-only submodule of pkm-web. Repeat the release build with the scratch
lockfile update and use `wc -c` on both modules. The additional exported
symbols should be `spike_alloc`, `spike_fingerprint`, and `spike_free`.
