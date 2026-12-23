# PKM patches to comrak 1.3.0

Base is the crates.io 1.3.0 archive, upstream commit
`260064738cd587d8525377b61edc3330ec55c8a5`. The upstream licenses are
in [COPYING](COPYING). PKM depends on this checkout with Cargo default
features disabled. The comment changes are gated by `extension.ofm_comments`.

| Upstream location | Local change | Reason |
| --- | --- | --- |
| `src/nodes.rs:1015–1024,1469` | Add closure status to inline comments and track validated opener offsets in paragraph input. | Represent an unclosed comment at EOF and pass opaque boundaries into the inline pass. |
| `src/parser/mod.rs:348,433,555,657` | Track an open paragraph comment. Keep its paragraph open and consume body lines before dispatching ordinary blocks. Check a closing line's suffix for another opener. | Preserve source order and prevent blank lines, fences, headings, and other block syntax inside comments from changing the surrounding structure. |
| `src/parser/mod.rs:2485–2498,2574–2597,2851–2886` | Discover eligible openers in paragraph text, preserve their offsets when consuming reference definitions, and pass them to inline parsing and block-ID handling. | Prevent reference definitions and block IDs from crossing or consuming a comment boundary. |
| `src/parser/inlines.rs:38,128,185,260,409,450` | Reuse inline scanning when identifying an eligible opener. Emit multiline comments with original line and byte column positions, including within a paragraph promoted to a setext heading. Stop the same-line scan at its first closer or line break. | Respect inline escapes and completed constructs and keep the original physical line breaks available to the link scanner. |
| `src/parser/inlines.rs:511,749,1002,1343,1379,1895,1915` | Stop code, HTML, wiki, math, and link scans from crossing an opener already accepted by the block pass. | Preserve the block pass's opaque comment decision during the inline pass. |
| `src/parser/table.rs:67,352–386` | Decline table promotion when the header intersects a comment. Preserve comment offsets in any paragraph before a separate header. | Prevent pipe syntax on a comment closing line from changing the outside block structure. |
| `src/parser/options.rs`, `src/parser/mod.rs` (`process_tasklist`) | Add `parse.tasklist_status_only`, off by default. | `[1]`, `[^]` and `[é]` in a list item are text, not a task, by the same rule as `pkm_core::blocks::is_status_mark`. |

To update, compare against this exact archive, port these changes to the
new release, and run the pinned spec suites, comment fixture matrix, fuzz
smoke, and native/WASM parity before switching the base. Standalone math
blocks passed the opacity and reference tests without a math-block patch.
The source patch adds 241 lines and removes 54 across four Rust files.
The upstream submission draft is in [docs/comrak-upstream.md](../../docs/comrak-upstream.md).
