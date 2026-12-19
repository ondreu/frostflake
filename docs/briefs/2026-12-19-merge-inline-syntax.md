# Brief for Codex: merge disjoint word edits on lines that carry inline syntax (KL-MERGE)

/goal Let `pkm_core::merge::merge3` merge two non-overlapping word edits on one prose line when either edit sits in or next to inline Markdown syntax (links, inline code, emphasis, wikilinks), proven safe by a structural check, without turning any true overlap into a silent merge; branch `codex/merge-inline-1219`.

Absolute limits (verbatim from AGENTS.md):

- Never delete the user's data. Never damage the machines.
- Never suspend, reboot or power off the user's machines; no Wake-on-LAN; never cut the network or Wi-Fi; no firewall, router, DNS or VPN changes. If a machine does not answer: stop, push, report.
- Never touch real disks; loop files only. Synthetic vaults only in tests.
- Tokens, keys, setup codes, recovery words and passphrases never appear in status, errors, logs, screenshots, UI or argv.
- No sudo without the user's approval. No paid model calls without the user's approval.
- If a command is refused by an approval gate or a deletion is blocked: do not retry or work around it; list it in the report.
- Stop or delete only processes and files your own task created.
- Heavy jobs only through `scripts/run_heavy.sh` with the shared slots (see Hardware). Never a private lock directory or another way around the slots.
- On the NAS and the build desktop, never touch the services, folders and ports the local operations file lists as the user's or Hermes's.

## Why

Concurrent edits from two devices that both touch one line become a pending-conflict prompt when the line carries any inline syntax, even when the two edits are far apart. In `crates/pkm-core/tests/merge_corpus.rs`, 10 of 36 cases still prompt. Seven of them are true overlaps or deliberately conservative and must keep prompting. Three are false conflicts that the user would expect to merge:

| Case | Base | Ours | Theirs | Required result |
| --- | --- | --- | --- | --- |
| `link-target-and-word` | `See [the docs](https://example.com/a) today.` | target `…/b` | `today` → `tomorrow` | `See [the docs](https://example.com/b) tomorrow.\n` |
| `link-text-and-word` | same | `docs` → `guide` | `today` → `tomorrow` | `See [the guide](https://example.com/a) tomorrow.\n` |
| `inline-code-and-plain-words` | ``Run the `pump check` now.`` | `Run` → `Start` | `now` → `today` | ``Start the `pump check` today.\n`` |

Cause (read it yourself, do not trust it): `prose_mask` (`merge.rs` ~1169) marks a whole line non-prose when any `CodeSpan`, `InlineMath`, `HtmlInline` or `Comment` node overlaps it, so the inline-code line never reaches the word merge; and `merge_words` (~1119) refuses any word change for which `touches_syntax` (~1209) is true, even when the other side changed different words, so a changed link token refuses the whole line.

## Must stay a prompt (do not change these expectations)

`same-paragraph-same-word`, `same-heading-word`, `table-same-cell`, `frontmatter-same-key`, `delete-words-and-edit-word` (true overlaps), and `code-same-line`, `math-same-line` (edits inside code or math are never merged word by word; this stays conservative by the user's priority on data safety). Expected count after the change: 7 of 36 prompt.

## Design requirements

- Word merge may run on a line that has inline code, inline math, HTML or a comment, but tokens inside those nodes stay atomic: an edit inside such a node merges only if the other side did not touch that node at all, and a node changed on both sides refuses.
- A word edit that touches syntax may merge when the other side's changed region does not overlap it and is separated by at least one unchanged token. Edits that are adjacent to or overlap each other still refuse.
- **Structural safety check (required):** after a candidate merge of a line, parse the merged line, ours and theirs with `pkm_syntax`. Accept only if every inline node of the merged line (kind and text) equals the corresponding node in ours or in theirs, and the number of inline nodes of each kind matches what applying both sides' node changes to base gives. Otherwise refuse (prompt). A side that adds or removes syntax (wraps words in a link, deletes a bracket, opens emphasis) while the other side edits words inside or touching that span must refuse.
- Nothing else changes: line merge, block merge, tables, frontmatter, insertion order (`theirs` first), checkbox rule and `conflict_info` behave as before for every case that was not covered above. `conflict_info` must still name the overlap for each case that keeps prompting.
- Determinism: the result depends only on the three texts and which side is `theirs`; no clocks.
- Bump `MERGE_ALGORITHM` in `crates/pkm-mesh/src/lib.rs` (14 → 15) and every other place a merge-algorithm version is recorded or compared (search the sync engine and server as well). No migration and no compatibility code (AGENTS.md product rule; the user has not started real use).
- No change to the pending-conflict record format, the resolver UI or any host.

## Files and area

`crates/pkm-core/src/merge.rs`, `crates/pkm-core/tests/merge_corpus.rs` and new tests under `crates/pkm-core/tests/`, `crates/pkm-syntax/**` only if a read-only helper is missing (no parser behaviour change), `crates/pkm-mesh/src/lib.rs` (the constant), the sync crates only where the algorithm version is compared, `docs/sync-auto-merge.md`, `README.md` (the Automatic conflict merging row: "7 of 36 still prompt" and the list of open cases), `docs/releases/known-limitations.md`. Do not edit `packages/**` or `apps/**`.

## Tests (each must fail on the current `main` where it is a new behaviour)

- Corpus: the three cases above flip to `after_conflict: false` with the exact bytes in the table, also with the sides swapped. Add at least 12 new cases, each with its expected outcome and bytes: emphasis around one word plus an edit to another word (clean); wikilink target plus another word (clean); wikilink alias plus another word (clean); tag plus another word (clean); footnote reference plus another word (clean); link text changed on one side and the same link's target on the other (prompt); one side wraps words in a link, the other edits one of those words (prompt); one side deletes a closing bracket, the other edits a far word (prompt); one side edits inside inline code, the other a plain word (clean); both sides edit inside the same inline code span at different words (prompt); CRLF line endings for one clean case; a non-ASCII (Czech diacritics) clean case.
- Properties: extend the existing property tests (`crates/pkm-core/tests/*props*.rs`, `crates/pkm-sync/tests/no_lost_edit_props.rs`) so that for generated lines with inline syntax, a clean merge never loses an edit of either side, never contains an inline node present in neither side, `merge3(b, o, o) == o`, `merge3(b, b, t) == t`, and swapping sides gives the same bytes when no insertion is involved.
- Mesh and sync: the existing engine and mesh simulation tests pass with the new constant; one sync engine test where two devices make the `link-text-and-word` edits and converge to identical bytes with no pending conflict.
- Performance: `cargo run --release --example merge_bench -p pkm-core` before and after; report both; no more than 10 % slower on the existing bench.

## Verification

Heavy jobs only through `scripts/run_heavy.sh` (`--wait`). `scripts/run_heavy.sh --wait -- scripts/check.sh` ending in `exit 0` on the final commit, then push and run `check.yml` on the branch (`gh api -X POST repos/ondreu/frostflake/actions/workflows/check.yml/dispatches -f ref=codex/merge-inline-1219`); six green jobs on the exact final head. The Orchestrator opens the machine PR; a Reviewer GO naming the SHA is required (merge is a data-safety path); then the Orchestrator merges.

## Report

Branch plus full SHA; the rule as implemented in five sentences, with `file:line`; corpus count before and after (10 → 7 prompting) and the list of new cases with outcomes; RED → GREEN test names; bench numbers; CI run id with the six job results; scenarios run and not run; cleanup done; refused commands (listed, not retried).
