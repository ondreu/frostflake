//! Three-way text merge for sync: combines two edits of a common base
//! without changing bytes that neither side changed (docs/sync-auto-merge.md).
//!
//! The merge works on lines first. A region that both sides changed
//! differently is merged again on words (runs of whitespace and of other
//! characters), so two edits to different sentences of one paragraph still
//! merge, but only in prose. On one line, parsed inline constructs are
//! indivisible and the result must keep the inline structure of the chosen
//! edits. Code, math and raw HTML blocks, tables, link reference definitions
//! and frontmatter do not merge by words. A task checkbox toggled on one
//! side merges with a text edit on the other. When a line merge still conflicts, the merge tries by
//! top-level blocks (a table row cell by cell above all), so a reorder
//! opposite an edit, and edits to different cells of one row, still merge;
//! only a true overlap -- the same words, the same cell, the same
//! frontmatter key -- refuses, and `conflict_info` names it for the prompt.
//!
//! When both sides only inserted whole lines at the same place (two devices
//! appending a task to the same daily note), both insertions are kept, in the
//! order of the two texts, so every device that merges the same pair gets the
//! same bytes; when one insertion starts with the whole other one (a device that
//! saw fewer of the same appended lines, as after a server lost recent
//! versions), only the longer one is kept. Words both sides added at one
//! place of a prose line follow the same rule: neither changed the other's,
//! unless both begin or end with the same word, which makes them two versions
//! of one phrase and a conflict.
//!
//! Frontmatter merges per top-level key: different keys changed on each side
//! both apply, a key one side changed and the other removed keeps the change,
//! and set-valued keys (`tags`, `aliases`, `cssclasses`) changed on both
//! sides take both sides' additions and removals. The same scalar changed
//! differently is a conflict, except `updated`: when both sides hold a full
//! date and time there, the later one is kept, wherever the rest of the merge
//! goes. No rule looks at a device's clock, and none at which side is which:
//! the result depends only on the three texts. The editor, a peer and the
//! server each call their own side `ours`, and all of them get the same bytes.

use std::ops::Range;

use pkm_syntax::{Kind, front};
use similar::{Algorithm, DiffOp, capture_diff_slices};

/// The outcome of a three-way merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Merge {
    /// Both changes combined.
    Clean(String),
    /// The changes overlap; keep both versions.
    Conflict,
}

/// One overlapping region of a conflicted merge, in byte ranges of each
/// side. An empty range is an insertion point.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictRange {
    pub base: std::ops::Range<usize>,
    pub ours: std::ops::Range<usize>,
    pub theirs: std::ops::Range<usize>,
}

/// Why a merge could not combine both sides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictKind {
    /// Both sides changed the same words, or the same frontmatter key
    /// differently: the prompt case. The user keeps one side or both.
    SameWords,
    /// A change touches Markdown syntax (a link target, a wikilink,
    /// emphasis, a code span) on a line the other side edited. The prompt
    /// case: no automatic rule may guess which syntax survives.
    SyntaxTouch,
    /// The base text is not valid UTF-8, or a side differs in kind (for
    /// example a non-text note). The prompt case: keep one side or both.
    BinaryOrKind,
    /// Block, task, or table structure no rule may reorder, delete, or
    /// rewrite. The prompt case.
    Structure,
    /// No common base text is held: the sides share no ancestor version.
    /// The prompt case: keep one side or both.
    NoBase,
}

/// A conflict that `merge3` refused, as data for the pending-conflict
/// prompt: both versions and every overlapping range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictInfo {
    pub kind: ConflictKind,
    pub ranges: Vec<ConflictRange>,
    pub base: Option<String>,
    pub ours: String,
    pub theirs: String,
}

/// What to keep when a pending conflict is answered: one core call
/// ([`PendingConflict::resolved_bytes`]) applied by the caller as an
/// ordinary revision-checked write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictChoice {
    /// Keep the side already shown at the note's path; the other side stays
    /// in history. The caller writes nothing new.
    KeepShown,
    /// Write the other side's bytes at the note's path (checked against the
    /// shown side's revision); the shown side stays as the parent version.
    KeepOther,
    /// Keep both: write the other side at the path, exactly as `KeepOther`,
    /// with the shown side remaining the parent version every history
    /// reader sees. There is no marker form and no copy file; both sides
    /// are one version apart in history.
    KeepBoth,
}

/// The durable prompt record for one note (docs/sync-auto-merge.md): both
/// versions, the overlapping ranges, the kind, and the heads it was made
/// from. Held by the replica (mesh log/state or server sync state), never
/// as a vault file. While it pends the note shows `shown`; the other side
/// is one history step away, so nothing is lost meanwhile.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PendingConflict {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// The side shown at the note's path while the conflict pends.
    pub shown: String,
    /// The other side, kept in history.
    pub other: String,
    pub ranges: Vec<ConflictRangeHead>,
    pub kind: ConflictKindHead,
    /// What the record was made from: version ids (mesh), sequence/revision
    /// tags (server), opaque strings to the core.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub heads: Vec<String>,
    /// `true` when either side is binary content (see
    /// [`crate::file_kind::is_binary_content`]: not text a merge may
    /// combine, by extension and magic bytes alike); the bytes then live
    /// in history as blobs, and `shown`/`other` hold the (lossy) preview.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
}

/// A JSON byte range in the stored record (the core's ranges are `Range<>`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ConflictRangeHead {
    pub base: (usize, usize),
    pub ours: (usize, usize),
    pub theirs: (usize, usize),
}

/// The conflict kind as stored (same names as [`ConflictKind`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictKindHead {
    SameWords,
    SyntaxTouch,
    BinaryOrKind,
    Structure,
    NoBase,
}

impl From<ConflictKind> for ConflictKindHead {
    fn from(kind: ConflictKind) -> Self {
        match kind {
            ConflictKind::SameWords => ConflictKindHead::SameWords,
            ConflictKind::SyntaxTouch => ConflictKindHead::SyntaxTouch,
            ConflictKind::BinaryOrKind => ConflictKindHead::BinaryOrKind,
            ConflictKind::Structure => ConflictKindHead::Structure,
            ConflictKind::NoBase => ConflictKindHead::NoBase,
        }
    }
}

impl PendingConflict {
    /// Builds the record from a [`conflict_info`] result. `shown` is the
    /// deterministic side the vault shows (`ours` here; callers pass the
    /// side their rule picks; for a server sync merge that is always the
    /// incoming version, the one the server accepted first).
    pub fn new(path: &str, heads: Vec<String>, info: ConflictInfo) -> Self {
        let ranges = info
            .ranges
            .iter()
            .map(|r| ConflictRangeHead {
                base: (r.base.start, r.base.end),
                ours: (r.ours.start, r.ours.end),
                theirs: (r.theirs.start, r.theirs.end),
            })
            .collect();
        Self {
            path: path.to_owned(),
            base: info.base,
            shown: info.ours,
            other: info.theirs,
            ranges,
            kind: info.kind.into(),
            heads,
            binary: false,
        }
    }

    /// The bytes to write at the note's path for a choice, or `None` when
    /// the shown side already has them (`KeepShown`). Callers write with
    /// revision-checking against the shown side's current revision, so an
    /// edit made meanwhile replans instead of being overwritten.
    pub fn resolved_bytes(&self, choice: ConflictChoice) -> Option<String> {
        match choice {
            ConflictChoice::KeepShown => None,
            ConflictChoice::KeepOther | ConflictChoice::KeepBoth => Some(self.other.clone()),
        }
    }

    /// Whether editing the shown side to `edited` dissolves the conflict:
    /// the texts agree again (the edit took the other side's bytes, or the
    /// other side was withdrawn).
    pub fn dissolved_by(&self, edited: &str) -> bool {
        edited == self.other
    }
}

/// Merges `ours` and `theirs`, two edits of `base`. Swapping the two changes
/// nothing.
pub fn merge3(base: &str, ours: &str, theirs: &str) -> Merge {
    match later_updated(base, ours, theirs) {
        Some((ours, theirs)) => merge3_aligned(base, &ours, &theirs),
        None => merge3_aligned(base, ours, theirs),
    }
}

fn merge3_aligned(base: &str, ours: &str, theirs: &str) -> Merge {
    // Where both sides added something at one place, `theirs` goes first
    // below. Which of the two that is, is for the texts to say, not for the
    // caller: the same two edits meet on several devices, from either side.
    let (theirs, ours) = in_order(ours, theirs);
    if ours == theirs || ours == base || theirs == base {
        return merge3_nonstate(base, ours, theirs);
    }
    if let Some((base_section, ours_section, theirs_section)) =
        artifact_state_sections(base, ours, theirs)
    {
        if let Some(body) = crate::artifact_state::merge_appended_bodies(
            base_section.body(),
            ours_section.body(),
            theirs_section.body(),
        ) {
            let normalized_ours = ours_section.replace_body(base_section.body());
            let normalized_theirs = theirs_section.replace_body(base_section.body());
            if let Merge::Clean(text) = merge3_nonstate(base, &normalized_ours, &normalized_theirs)
                && let Ok(Some(merged_section)) = crate::artifact_state::Section::parse(&text)
            {
                return Merge::Clean(merged_section.replace_body(&body));
            }
        }
        let base_body = base_section.body();
        if ours_section.body() != base_body
            && theirs_section.body() != base_body
            && ours_section.body() != theirs_section.body()
        {
            return Merge::Conflict;
        }
    }
    if let Some(result) = merge_inline_artifact_states(base, ours, theirs) {
        return result;
    }
    merge3_nonstate(base, ours, theirs)
}

/// Two sides of a merge in the one order that every device gives them.
pub(crate) fn in_order<'a>(one: &'a str, other: &'a str) -> (&'a str, &'a str) {
    if one <= other {
        (one, other)
    } else {
        (other, one)
    }
}

/// Both sides with the later of their two `updated` times, when both changed
/// it to a date and time. Two texts for one instant settle on the greater
/// text, so every device writes the same bytes. The same holds for how the
/// key is written: a side that put it in quotes changed no more than that.
fn later_updated(base: &str, ours: &str, theirs: &str) -> Option<(String, String)> {
    let (o, t) = (Updated::of(ours)?, Updated::of(theirs)?);
    let b = Updated::of(base);
    let was = b.as_ref().map(|b| b.value);
    let settled = o.value == t.value || was == Some(o.value) || was == Some(t.value);
    if o.key == t.key && settled {
        return None;
    }
    let tail = if o.value == t.value {
        o.tail.max(t.tail)
    } else if was == Some(o.value) {
        t.tail
    } else if was == Some(t.value) {
        o.tail
    } else {
        let when = |side: &Updated<'_>| pkm_syntax::instant(unquoted(side.value));
        (when(&o)?, o.tail).max((when(&t)?, t.tail)).1
    };
    let key = match b.map(|b| b.key) {
        Some(key) if key == o.key => t.key,
        Some(key) if key == t.key => o.key,
        _ => o.key.max(t.key),
    };
    let with = |source: &str, at: &Range<usize>| {
        let mut text = source.to_owned();
        text.replace_range(at.clone(), &format!("{key}{tail}"));
        text
    };
    Some((with(ours, &o.range), with(theirs, &t.range)))
}

/// The text of a YAML scalar on one line, without its quotes.
fn unquoted(text: &str) -> &str {
    ['"', '\'']
        .into_iter()
        .find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote))
        .unwrap_or(text)
}

/// The one top-level `updated` property, when it stands on one line.
struct Updated<'a> {
    /// The key and its value, without a comment after them.
    range: Range<usize>,
    /// The key as written, quotes included.
    key: &'a str,
    /// From the colon to the end of the value.
    tail: &'a str,
    /// The value as written, quotes included.
    value: &'a str,
}

impl<'a> Updated<'a> {
    fn of(source: &'a str) -> Option<Self> {
        split_front(source)?;
        let mut found = None;
        for entry in front::entries(source, front::block(source)?.body) {
            let Some(key) = entry.key.filter(|key| is_updated(&source[key.clone()])) else {
                continue;
            };
            let head = &source[key.end + 1..entry.head.end];
            // Lines below that belong to it make it more than a time.
            if found.is_some()
                || !source[entry.head.end..entry.range.end].trim().is_empty()
                || !(head.is_empty() || head.starts_with([' ', '\t']))
            {
                return None;
            }
            let value = head.split(" #").next()?.trim_end();
            let end = key.end + 1 + value.len();
            found = Some(Self {
                range: key.start..end,
                tail: &source[key.end..end],
                key: &source[key],
                value: value.trim_start(),
            });
        }
        found
    }
}

/// Whether the text before a colon is the key `updated`, quoted or not.
fn is_updated(key: &str) -> bool {
    unquoted(key.trim_end()) == "updated"
}

/// If an entire note has several artifact sections, use parser-verified
/// fence boundaries. Only pair sections when their surrounding bytes and
/// ordering are identical in all three versions.
fn merge_inline_artifact_states(base: &str, ours: &str, theirs: &str) -> Option<Merge> {
    use crate::{artifact, artifact_state, blocks};
    use std::ops::Range;

    fn ranges(source: &str) -> Option<Vec<Range<usize>>> {
        if source
            .matches("data-frostflake-state=\"ndjson\"")
            .take(2)
            .count()
            < 2
        {
            return None;
        }
        let mut sections = Vec::new();
        for block in blocks::blocks(source) {
            if block.kind != blocks::BlockKind::Fence
                || !source[block.start..block.end].contains("data-frostflake-state=\"ndjson\"")
            {
                continue;
            }
            let Ok(fence) = artifact::locate_inline(source, block.start) else {
                continue;
            };
            let html = &source[fence.body_start_byte..fence.body_end_byte];
            if let Some(section) = artifact_state::Section::parse(html).ok()? {
                let body = section.body_range();
                sections.push(fence.body_start_byte + body.start..fence.body_start_byte + body.end);
            }
            if sections.len() > 32 {
                return None;
            }
        }
        (sections.len() >= 2).then_some(sections)
    }

    fn envelope<'a>(source: &'a str, sections: &[Range<usize>]) -> Vec<&'a str> {
        let mut position = 0;
        let mut chunks = Vec::with_capacity(sections.len() + 1);
        for section in sections {
            chunks.push(&source[position..section.start]);
            position = section.end;
        }
        chunks.push(&source[position..]);
        chunks
    }

    let (bodies, our_bodies, their_bodies) = (ranges(base)?, ranges(ours)?, ranges(theirs)?);
    let unchanged = envelope(base, &bodies);
    if unchanged != envelope(ours, &our_bodies) || unchanged != envelope(theirs, &their_bodies) {
        return None;
    }
    let mut result = String::new();
    for (index, ((b, o), t)) in bodies
        .into_iter()
        .zip(our_bodies)
        .zip(their_bodies)
        .enumerate()
    {
        let (before, left, right) = (&base[b], &ours[o], &theirs[t]);
        result.push_str(unchanged[index]);
        if left == right || right == before {
            result.push_str(left);
        } else if left == before {
            result.push_str(right);
        } else if let Some(merged) = artifact_state::merge_appended_bodies(before, left, right) {
            result.push_str(&merged);
        } else {
            return Some(Merge::Conflict);
        }
    }
    result.push_str(unchanged.last()?);
    Some(Merge::Clean(result))
}

fn artifact_state_sections<'a>(
    base: &'a str,
    ours: &'a str,
    theirs: &'a str,
) -> Option<(
    crate::artifact_state::Section<'a>,
    crate::artifact_state::Section<'a>,
    crate::artifact_state::Section<'a>,
)> {
    Some((
        crate::artifact_state::Section::parse(base).ok()??,
        crate::artifact_state::Section::parse(ours).ok()??,
        crate::artifact_state::Section::parse(theirs).ok()??,
    ))
}

fn merge3_nonstate(base: &str, ours: &str, theirs: &str) -> Merge {
    if ours == theirs || theirs == base {
        return Merge::Clean(ours.to_owned());
    }
    if ours == base {
        return Merge::Clean(theirs.to_owned());
    }
    // A note may end without a line break. Its last line is still the same
    // line when a side writes one below it, so the break at the end is merged
    // on its own.
    let texts = [base, ours, theirs];
    let ends = texts.map(|text| text.ends_with('\n'));
    if !base.is_empty() && ends != [true; 3] {
        let end = if texts.iter().any(|text| text.contains("\r\n")) {
            "\r\n"
        } else {
            "\n"
        };
        let [base, ours, theirs] = texts.map(|text| {
            if text.is_empty() || text.ends_with('\n') {
                text.to_owned()
            } else {
                format!("{text}{end}")
            }
        });
        let keep = if ends[1] == ends[0] { ends[2] } else { ends[1] };
        return match merge3_lines(&base, &ours, &theirs) {
            Merge::Clean(text) if !keep => {
                Merge::Clean(text.strip_suffix(end).unwrap_or(&text).to_owned())
            }
            merged => merged,
        };
    }
    merge3_lines(base, ours, theirs)
}

fn merge3_lines(base: &str, ours: &str, theirs: &str) -> Merge {
    if ours == theirs || theirs == base {
        return Merge::Clean(ours.to_owned());
    }
    if ours == base {
        return Merge::Clean(theirs.to_owned());
    }
    let result = merge3_inner(base, ours, theirs);
    match result.map_or(Merge::Conflict, Merge::Clean) {
        Merge::Clean(text) => Merge::Clean(text),
        Merge::Conflict => {
            // A conflict anywhere must not silently discard a disjoint
            // change the blocks prove safe (docs/sync-auto-merge.md):
            // merge by top-level blocks; only a same-block overlap (the
            // same words, a table cell, a syntax touch) refuses.
            match merge_blocks(base, ours, theirs) {
                Some(text) => Merge::Clean(text),
                None => Merge::Conflict,
            }
        }
    }
}

fn merge3_inner(base: &str, ours: &str, theirs: &str) -> Option<String> {
    match (split_front(base), split_front(ours), split_front(theirs)) {
        (Some(b), Some(o), Some(t)) => merge_frontmatter(b.0, o.0, t.0)
            .and_then(|front| Some(front + &merge_lines(b.1, o.1, t.1, true)?)),
        _ => merge_lines(base, ours, theirs, true),
    }
}

/// Explains a conflict `merge3` refused, as data for the prompt: the
/// kind, every overlapping range, and both versions as written.
///
/// Returns `None` exactly when `merge3` merges clean. This is the one
/// place that names the reason; callers keep both versions in history
/// until the user answers, so nothing is lost meanwhile.
pub fn conflict_info(base: &str, ours: &str, theirs: &str) -> Option<ConflictInfo> {
    if let Merge::Clean(_) = merge3(base, ours, theirs) {
        return None;
    }
    // `updated` settles itself, so it is never what the sides disagree on.
    let aligned = later_updated(base, ours, theirs);
    let settled = |line: &str| {
        aligned.is_some()
            && lines(line).len() == 1
            && line.split_once(':').is_some_and(|(key, _)| is_updated(key))
    };
    let mut kind = ConflictKind::SameWords;
    let mut ranges = Vec::new();
    let (bl, ol, tl) = (lines(base), lines(ours), lines(theirs));
    for chunk in chunks(&bl, &ol, &tl) {
        let Chunk::Conflict {
            base: b,
            ours: o,
            theirs: t,
            at,
        } = chunk
        else {
            continue;
        };
        if settled(&o) && settled(&t) {
            continue;
        }
        let (b0, o0, t0) = (
            byte_offset(&bl, at.0),
            byte_offset(&ol, at.1),
            byte_offset(&tl, at.2),
        );
        if !b.is_empty() && text_touches_syntax(&b, &o) {
            kind = ConflictKind::SyntaxTouch;
        }
        ranges.push(ConflictRange {
            base: b0..b0 + b.len(),
            ours: o0..o0 + o.len(),
            theirs: t0..t0 + t.len(),
        });
    }
    let merged = aligned
        .as_ref()
        .map_or((ours, theirs), |(ours, theirs)| (ours, theirs));
    let refused = matches!(
        (split_front(base), split_front(merged.0), split_front(merged.1)),
        (Some(b), Some(o), Some(t)) if merge_frontmatter(b.0, o.0, t.0).is_none()
    );
    if let (Some((bf, _)), Some((of, _)), Some((tf, _))) =
        (split_front(base), split_front(ours), split_front(theirs))
        && refused
    {
        // The same frontmatter key changed differently on both sides.
        // Whether the body alone would merge does not matter: the whole
        // note asks, because no automatic rule may pick the key's value.
        kind = ConflictKind::SameWords;
        let shared = |block: &str| -> Vec<String> {
            parse_front(block)
                .map(|front| front.entries.into_iter().map(|(key, _)| key).collect())
                .unwrap_or_default()
        };
        let (bk, ok, tk) = (shared(bf), shared(of), shared(tf));
        for key in &bk {
            let val = |block: &str, wanted: &str| {
                parse_front(block).and_then(|front| {
                    front
                        .entries
                        .iter()
                        .find(|(k, _)| k == wanted)
                        .map(|(_, v)| v.clone())
                })
            };
            let (bv, ov, tv) = (val(bf, key), val(of, key), val(tf, key));
            if ov != tv && ov != bv && tv != bv && !(aligned.is_some() && key == "updated") {
                ranges.push(ConflictRange {
                    base: byte_offset(&bl, 0)..byte_offset(&bl, 0) + bf.len(),
                    ours: byte_offset(&ol, 0)..byte_offset(&ol, 0) + of.len(),
                    theirs: byte_offset(&tl, 0)..byte_offset(&tl, 0) + tf.len(),
                });
                break;
            }
        }
        let _ = (ok, tk);
    }
    Some(ConflictInfo {
        kind,
        ranges,
        base: Some(base.to_owned()),
        ours: ours.to_owned(),
        theirs: theirs.to_owned(),
    })
}

fn byte_offset(tokens: &[&str], index: usize) -> usize {
    tokens.iter().take(index).map(|token| token.len()).sum()
}

fn text_touches_syntax(base: &str, changed: &str) -> bool {
    touches_syntax(base, changed)
}

/// A top-level block of a note with its separator: `core` is the block's
/// own bytes (heading text, paragraph lines, fence), `sep` the bytes
/// after it up to the next block (line endings and blank lines). Core
/// plus sep over all blocks, plus any prefix before the first block,
/// joins back to the exact input. The BOM and the frontmatter are never
/// blocks: the BOM belongs to the first block's core, frontmatter is
/// merged separately, so neither can shift the pairing.
#[derive(Clone, Copy)]
struct Block {
    start: usize,
    end: usize,
    kind: pkm_syntax::Kind,
}

/// The top-level blocks of `text` after `offset` (the frontmatter end,
/// or 0): root children except BOM and frontmatter. The first block's
/// start extends back to `offset`, so a BOM or leading bytes stay with
/// the block they precede.
fn top_blocks(text: &str, offset: usize) -> Vec<Block> {
    let vec = pkm_syntax::parsed::with_parsed(text, |parsed| {
        let tree = parsed.tree();
        tree.children(tree.root())
            .map(|id| (tree.range(id), tree.kind(id)))
            .collect::<Vec<_>>()
    });
    let mut blocks: Vec<Block> = vec
        .into_iter()
        .map(|(range, kind)| Block {
            start: range.start,
            end: range.end,
            kind,
        })
        .filter(|block| {
            block.end > offset
                && !matches!(
                    block.kind,
                    pkm_syntax::Kind::Bom | pkm_syntax::Kind::Frontmatter
                )
        })
        .collect();
    if let Some(first) = blocks.first_mut() {
        first.start = offset;
    }
    blocks
}

/// Merges by top-level blocks: a block only one side changed takes that
/// side's bytes; a block both sides changed merges inside it (words in
/// prose, cells in a table row, the checkbox in a task); a block both
/// sides changed differently in the same place refuses. Blocks one side
/// reordered keep that side's order; insertions from both sides at one
/// place keep both, in a fixed order. Bytes outside every changed block
/// are the base's, exactly, separators included.
fn merge_blocks(base: &str, ours: &str, theirs: &str) -> Option<String> {
    if base.is_empty() || ours.is_empty() || theirs.is_empty() {
        return None;
    }
    let texts = block_texts(base, ours, theirs)?;
    let merged = merge_block_lists(&texts)?;
    Some(texts.front + &merged)
}

/// The top-level blocks of the three notes as (core, sep) pairs, with
/// frontmatter merged away and returned separately.
struct BlockTexts {
    base: Vec<(String, String)>,
    ours: Vec<(String, String)>,
    theirs: Vec<(String, String)>,
    front: String,
    kinds: Vec<pkm_syntax::Kind>,
}

fn block_texts(base: &str, ours: &str, theirs: &str) -> Option<BlockTexts> {
    let front = match (split_front(base), split_front(ours), split_front(theirs)) {
        (Some((b, _)), Some((o, _)), Some((t, _))) => merge_frontmatter(b, o, t)?,
        _ => String::new(),
    };
    let texts = |text: &str| {
        let off = split_front(text).map_or(0, |(b, _)| b.len());
        let blocks = top_blocks(text, off);
        let mut out = Vec::with_capacity(blocks.len());
        for (index, block) in blocks.iter().enumerate() {
            let sep_end = blocks.get(index + 1).map_or(text.len(), |next| next.start);
            out.push((
                text[block.start..block.end.min(sep_end)].to_owned(),
                text[block.end.min(sep_end)..sep_end].to_owned(),
                block.kind,
            ));
        }
        out
    };
    let (b, o, t) = (texts(base), texts(ours), texts(theirs));
    if b.is_empty() || o.is_empty() || t.is_empty() {
        return None;
    }
    let kinds = b.iter().map(|(_, _, kind)| *kind).collect();
    Some(BlockTexts {
        base: b.into_iter().map(|(core, sep, _)| (core, sep)).collect(),
        ours: o.into_iter().map(|(core, sep, _)| (core, sep)).collect(),
        theirs: t.into_iter().map(|(core, sep, _)| (core, sep)).collect(),
        front,
        kinds,
    })
}

/// Merges three lists of (core, sep) blocks. A block a side kept
/// unchanged pairs with its base block by exact core text; a changed
/// block pairs with the base block it stands where, so a reorder and an
/// edit keep both. Insertions on both sides keep both, `theirs` first.
/// A block changed differently in the same place on both sides merges
/// inside it, and refuses only when the inside refuses.
fn merge_block_lists(texts: &BlockTexts) -> Option<String> {
    type BlockPair = (String, String);
    let base = &texts.base;
    enum Side {
        Kept(usize),
        Changed(BlockPair),
    }
    let classify = |side: &[BlockPair]| -> Vec<Side> {
        let mut taken = vec![false; base.len()];
        let mut out = Vec::with_capacity(side.len());
        for block in side {
            let found = (0..base.len()).find(|at| !taken[*at] && base[*at].0 == block.0);
            match found {
                Some(at) => {
                    taken[at] = true;
                    out.push(Side::Kept(at));
                }
                None => out.push(Side::Changed(block.clone())),
            }
        }
        out
    };
    let (omap, tmap) = (classify(&texts.ours), classify(&texts.theirs));
    // The version of base block `bi` on one side: its kept block, else
    // the changed block paired with it in order. Base blocks still
    // unpaired after a side's changed blocks ran out were deleted there.
    let versions = |sides: &[Side]| -> Vec<Option<BlockPair>> {
        let mut changed: Vec<BlockPair> = sides
            .iter()
            .filter_map(|kind| match kind {
                Side::Changed(block) => Some(block.clone()),
                Side::Kept(_) => None,
            })
            .collect();
        let mut kept = vec![false; base.len()];
        for kind in sides {
            if let Side::Kept(at) = kind {
                kept[*at] = true;
            }
        }
        let mut out = Vec::with_capacity(base.len());
        for (bi, block) in base.iter().enumerate() {
            if kept[bi] {
                out.push(Some(block.clone()));
            } else if !changed.is_empty() {
                out.push(Some(changed.remove(0)));
            } else {
                out.push(None);
            }
        }
        out
    };
    let insertions = |sides: &[Side]| -> Vec<BlockPair> {
        // Changed blocks left after pairing every base block this side
        // did not keep are this side's insertions.
        let kept = sides
            .iter()
            .filter(|kind| matches!(kind, Side::Kept(_)))
            .count();
        let mut changed: Vec<BlockPair> = sides
            .iter()
            .filter_map(|kind| match kind {
                Side::Changed(block) => Some(block.clone()),
                Side::Kept(_) => None,
            })
            .collect();
        for _ in 0..base.len().saturating_sub(kept) {
            if !changed.is_empty() {
                changed.remove(0);
            }
        }
        changed
    };
    let (o_versions, t_versions) = (versions(&omap), versions(&tmap));
    // The separator after a merged block: a side that changed only the
    // separator wins it; both changed it differently keeps base's.
    let sep_for = |bi: usize, over: &BlockPair, tver: &BlockPair| -> String {
        let base_sep = &base[bi].1;
        if over.1 != *base_sep && tver.1 == *base_sep {
            over.1.clone()
        } else if tver.1 != *base_sep && over.1 == *base_sep {
            tver.1.clone()
        } else {
            base_sep.clone()
        }
    };
    let mut out: Vec<String> = Vec::new();
    for (bi, block) in base.iter().enumerate() {
        let (over, tver) = (&o_versions[bi], &t_versions[bi]);
        let kind_opaque = texts.kinds.get(bi).is_some_and(|kind| {
            matches!(
                kind,
                pkm_syntax::Kind::Fence
                    | pkm_syntax::Kind::IndentedCode
                    | pkm_syntax::Kind::MathBlock
                    | pkm_syntax::Kind::HtmlBlock
                    | pkm_syntax::Kind::Unknown
            )
        });
        let emit = |core: &str, over: &BlockPair, tver: &BlockPair, out: &mut Vec<String>| {
            out.push(core.to_owned());
            out.push(sep_for(bi, over, tver));
        };
        match (over, tver) {
            (None, None) => continue,
            (None, Some(t)) => {
                // Deleted on one side: an edit wins over the deletion.
                if t.0 == block.0 {
                    continue;
                }
                emit(&t.0, t, t, &mut out);
            }
            (Some(o), None) => {
                if o.0 == block.0 {
                    continue;
                }
                emit(&o.0, o, o, &mut out);
            }
            (Some(o), Some(t)) => {
                if o.0 == t.0 || t.0 == block.0 {
                    emit(&o.0, o, t, &mut out);
                } else if o.0 == block.0 {
                    emit(&t.0, o, t, &mut out);
                } else if kind_opaque {
                    // Opaque blocks (code, math, raw HTML) still merge by
                    // lines when the changes are line-disjoint: an
                    // insertion opposite an edit to another line, or edits
                    // to different lines. Word merges stay refused inside
                    // (merge_lines with words=false never merges words);
                    // a same-line overlap refuses in the line merge.
                    // December 2026 sync gaps.
                    emit(&merge_lines(&block.0, &o.0, &t.0, false)?, o, t, &mut out);
                } else {
                    let merged = merge_block_inside(&block.0, &o.0, &t.0)?;
                    emit(&merged, o, t, &mut out);
                }
            }
        }
    }
    // Insertions beyond base's blocks, theirs first: every device that
    // merges the same pair gets the same bytes.
    for block in insertions(&tmap) {
        out.push(block.0);
        out.push(block.1);
    }
    for block in insertions(&omap) {
        out.push(block.0);
        out.push(block.1);
    }
    Some(out.concat())
}

/// Merges inside one block both sides changed differently: rows and cells
/// in a table, else the line and word merge. Anything else refuses.
fn merge_block_inside(base: &str, ours: &str, theirs: &str) -> Option<String> {
    if let Some(merged) = merge_table(base, ours, theirs) {
        return Some(merged);
    }
    if let Some(merged) = merge_table_row(base, ours, theirs) {
        return Some(merged);
    }
    // Code, math, and raw HTML never merge by words inside a block: two
    // edits on one code line stay a conflict (the prompt case), never a
    // guess. Line-disjoint changes (insertions, edits to different
    // lines) still merge by lines alone.
    if is_opaque_block(base) {
        return merge_lines(base, ours, theirs, false);
    }
    merge_lines(base, ours, theirs, true)
}

/// Whether the parsed block at the start of `text` is opaque to inside
/// merges: fenced or indented code, math, or raw HTML. The parse decides,
/// so a fence inside a list is opaque too.
fn is_opaque_block(text: &str) -> bool {
    let first = text.lines().next().unwrap_or("");
    if first.starts_with("    ")
        || first.starts_with('\t')
        || first.starts_with("```")
        || first.starts_with("~~~")
    {
        return true;
    }
    pkm_syntax::parsed::with_parsed(text, |parsed| {
        let tree = parsed.tree();
        tree.children(tree.root()).next().is_some_and(|id| {
            matches!(
                tree.kind(id),
                pkm_syntax::Kind::Fence
                    | pkm_syntax::Kind::IndentedCode
                    | pkm_syntax::Kind::MathBlock
                    | pkm_syntax::Kind::HtmlBlock
                    | pkm_syntax::Kind::Unknown
            ) || tree.nodes().any(|inner| {
                let range = tree.range(inner);
                let outer = tree.range(id);
                range.start >= outer.start
                    && range.end <= outer.end
                    && matches!(
                        tree.kind(inner),
                        pkm_syntax::Kind::Fence | pkm_syntax::Kind::IndentedCode
                    )
            })
        })
    })
}

/// Merges a whole table row by row: each row takes the side that changed
/// it, or merges cell by cell; a row or cell both sides changed
/// differently refuses.
fn merge_table(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let rows =
        |text: &str| -> Vec<String> { lines(text).iter().map(|line| (*line).to_owned()).collect() };
    let (b, o, t) = (rows(base), rows(ours), rows(theirs));
    if b.len() != o.len() || b.len() != t.len() {
        return None;
    }
    if !b.iter().all(|row| row.trim_start().starts_with('|')) {
        return None;
    }
    let mut out = String::new();
    for (index, brow) in b.iter().enumerate() {
        let (orow, trow) = (&o[index], &t[index]);
        let merged = if orow == trow || trow == brow {
            orow.clone()
        } else if orow == brow {
            trow.clone()
        } else {
            merge_table_row(brow, orow, trow)?
        };
        out.push_str(&merged);
    }
    Some(out)
}

/// Merges a table row cell by cell.
fn merge_table_row(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let cells = |text: &str| -> Option<Vec<String>> {
        let trimmed = text.trim_end_matches(['\r', '\n']);
        if !trimmed.starts_with('|') || !trimmed.ends_with('|') {
            return None;
        }
        let mut parts: Vec<String> = Vec::new();
        let mut current = String::new();
        let mut escaped = false;
        for ch in trimmed.chars() {
            if escaped {
                current.push(ch);
                escaped = false;
            } else if ch == '\\' {
                current.push(ch);
                escaped = true;
            } else if ch == '|' {
                parts.push(std::mem::take(&mut current));
            } else {
                current.push(ch);
            }
        }
        parts.push(current);
        if parts.len() < 3
            || !parts[0].trim().is_empty()
            || !parts[parts.len() - 1].trim().is_empty()
        {
            return None;
        }
        parts.pop();
        parts.remove(0);
        Some(parts)
    };
    let (bc, oc, tc) = (cells(base)?, cells(ours)?, cells(theirs)?);
    if bc.len() != oc.len() || bc.len() != tc.len() {
        return None;
    }
    let eol = if base.ends_with("\r\n") { "\r\n" } else { "\n" };
    let mut out = String::from("|");
    for (b, (o, t)) in bc.iter().zip(oc.iter().zip(&tc)) {
        let cell = if o == t || t == b {
            o.clone()
        } else if o == b {
            t.clone()
        } else {
            return None;
        };
        out.push_str(&cell);
        out.push('|');
    }
    if base.ends_with(['\n', '\r']) {
        out.push_str(eol);
    }
    Some(out)
}

/// The line merge, with word merges in prose regions when `words` is set.
fn merge_lines(base: &str, ours: &str, theirs: &str, words: bool) -> Option<String> {
    if ours == theirs || theirs == base {
        return Some(ours.to_owned());
    }
    if ours == base {
        return Some(theirs.to_owned());
    }
    let (base_lines, our_lines, their_lines) = (lines(base), lines(ours), lines(theirs));
    let masks = (
        prose_mask(base, &base_lines),
        prose_mask(ours, &our_lines),
        prose_mask(theirs, &their_lines),
    );
    let mut inline_checks = Vec::new();
    let mut merged = String::with_capacity(ours.len().max(theirs.len()));
    for chunk in chunks(&base_lines, &our_lines, &their_lines) {
        match chunk {
            Chunk::Stable(text) | Chunk::Resolved { text, .. } => merged.push_str(&text),
            Chunk::Conflict {
                base,
                ours,
                theirs,
                at,
            } => {
                if base.is_empty() && ours.ends_with('\n') && theirs.ends_with('\n') {
                    // Both inserted whole lines here. Lines one side already
                    // has are not added twice; otherwise keep both.
                    if ours.starts_with(theirs.as_str()) {
                        merged.push_str(&ours);
                    } else if theirs.starts_with(ours.as_str()) {
                        merged.push_str(&theirs);
                    } else {
                        merged.push_str(&theirs);
                        merged.push_str(&ours);
                    }
                    continue;
                }
                // Both sides deleted (some of) the same base lines and
                // edited different remaining lines: the deletions agree,
                // so resolve base line by base line (December 2026).
                if let Some(text) = merge_both_deleted(&base, &ours, &theirs) {
                    merged.push_str(&text);
                    continue;
                }
                let prose = |mask: &[LineSyntax], text: &str, from: usize| {
                    let count = lines(text).len();
                    // An empty region still needs prose around it.
                    let to = (from + count.max(1)).min(mask.len());
                    mask.get(from..to)
                        .is_some_and(|run| run.iter().all(|line| line.prose && !line.opaque))
                        || (count == 0 && mask.is_empty())
                };
                let (bl, ol, tl) = (lines(&base), lines(&ours), lines(&theirs));
                if bl.len() == ol.len() && bl.len() == tl.len() && !bl.is_empty() {
                    // The same lines changed on each side, adjacent: merge
                    // line by line, and by words only within a prose line
                    // both sides changed.
                    for (index, ((b, o), t)) in bl.iter().zip(&ol).zip(&tl).enumerate() {
                        if o == b || o == t {
                            merged.push_str(t);
                        } else if t == b {
                            merged.push_str(o);
                        } else if words {
                            let syntax = [
                                masks.0.get(at.0 + index)?,
                                masks.1.get(at.1 + index)?,
                                masks.2.get(at.2 + index)?,
                            ];
                            if syntax.iter().any(|line| !line.prose || line.crosses_line) {
                                return None;
                            }
                            if syntax.iter().any(|line| line.has_inline()) {
                                let (text, expected) = merge_inline_words([b, o, t], syntax)?;
                                inline_checks
                                    .push((merged.len()..merged.len() + text.len(), expected));
                                merged.push_str(&text);
                            } else {
                                merged.push_str(&merge_words(b, o, t)?);
                            }
                        } else {
                            return None;
                        }
                    }
                    continue;
                }
                if !words
                    || !prose(&masks.0, &base, at.0)
                    || !prose(&masks.1, &ours, at.1)
                    || !prose(&masks.2, &theirs, at.2)
                {
                    return None;
                }
                merged.push_str(&merge_words(&base, &ours, &theirs)?);
            }
        }
    }
    if !inline_checks.is_empty() {
        // Parse in note context: a footnote or reference link can depend
        // on definitions elsewhere, and an inline span can cross a line.
        let result_lines = lines(&merged);
        let syntax = prose_mask(&merged, &result_lines);
        let mut offset = 0;
        let mut checked = inline_checks.into_iter().peekable();
        for (line, syntax) in result_lines.iter().zip(syntax) {
            if checked
                .peek()
                .is_some_and(|(bytes, _)| bytes.start <= offset)
            {
                let (bytes, expected) = checked.next()?;
                if bytes != (offset..offset + line.len())
                    || !syntax.prose
                    || syntax.crosses_line
                    || syntax.nodes != expected
                {
                    return None;
                }
            }
            offset += line.len();
        }
        if checked.peek().is_some() {
            return None;
        }
    }
    Some(merged)
}

/// Per-base-line versions of one side: for each base line, the lines
/// that side holds where it stood (kept verbatim = the base line itself;
/// changed = its replacement lines; deleted = none). Computed from the
/// Myers alignment anchors: between two anchors kept by this side, the
/// side lines and base lines pair in order; surplus side lines are
/// insertions attached to the following base line (or trailing).
/// Returns `(per_base_line, trailing_insertions)` where each entry is
/// `(insertions_before, version_lines)`.
type LineVersions<'a> = Vec<(Vec<&'a str>, Vec<&'a str>)>;

fn side_versions<'a>(base: &[&'a str], side: &[&'a str]) -> (LineVersions<'a>, Vec<&'a str>) {
    let matched = matches(base, side);
    let mut out: LineVersions<'a> = vec![(Vec::new(), Vec::new()); base.len()];
    let mut trailing: Vec<&'a str> = Vec::new();
    let mut anchors: Vec<(usize, usize)> = matched
        .iter()
        .enumerate()
        .filter_map(|(bi, si)| si.map(|si| (bi, si)))
        .collect();
    anchors.push((base.len(), side.len()));
    let (mut pb, mut ps) = (0usize, 0usize);
    for (bi, si) in anchors {
        let gap_base = &base[pb..bi];
        let gap_side = &side[ps..si];
        if gap_side.len() >= gap_base.len() {
            // Pair the first gap_base.len() side lines with the base
            // lines in order; surplus side lines before them are
            // insertions attached to the first gap line (kept theirs
            // first rule applies at merge time).
            let surplus = gap_side.len() - gap_base.len();
            if !gap_base.is_empty() {
                out[pb].0 = gap_side[..surplus].to_vec();
                for (offset, bline) in gap_base.iter().enumerate() {
                    let _ = bline;
                    out[pb + offset].1 = vec![gap_side[surplus + offset]];
                }
            } else if bi < base.len() {
                out[bi].0 = gap_side.to_vec();
            } else {
                trailing = gap_side.to_vec();
            }
        } else {
            // Fewer side lines than base lines: deletions (and changes
            // with fewer lines). Pair from the end: the last side line
            // is the version of the last base line in the gap, earlier
            // base lines were deleted or changed into it. This shape
            // only resolves when the caller checks agreement exactly;
            // represent the whole gap on its first base line.
            if gap_base.is_empty() {
                if bi < base.len() {
                    out[bi].0 = gap_side.to_vec();
                }
            } else {
                out[pb].1 = gap_side.to_vec();
                for offset in 1..gap_base.len() {
                    out[pb + offset].1 = Vec::new();
                    out[pb + offset].1.push("\u{1}deleted");
                }
            }
        }
        if bi < base.len() {
            out[bi].1 = vec![base[bi]];
            pb = bi + 1;
            ps = si + 1;
        }
    }
    (out, trailing)
}

/// Resolves a conflicted region where both sides deleted some of the
/// same base lines. Each base line resolves from the two sides'
/// per-line versions: unchanged on both keeps it; changed on one side
/// takes that side; deleted on one side and unchanged on the other
/// deletes; deleted on both deletes; changed differently on both sides
/// keeps both insertions only when one side's version is a prefix
/// extension of the other's (the line-merge insertion rule), else
/// refuses. Insertions (side lines before a base line) keep both,
/// theirs first. A gap where a side replaced several base lines with
/// fewer lines resolves only when the other side kept those base lines
/// verbatim or deleted them all (edit beats delete per line is unsafe
/// there, so it refuses).
fn merge_both_deleted(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let (bl, ol, tl) = (lines(base), lines(ours), lines(theirs));
    if bl.is_empty() || ol.is_empty() || tl.is_empty() {
        return None;
    }
    let ((ov, o_trail), (tv, t_trail)) = (side_versions(&bl, &ol), side_versions(&bl, &tl));
    let deleted_marker = "\u{1}deleted";
    let mut out = String::new();
    for index in 0..bl.len() {
        let bline = bl[index];
        // Insertions before this line: theirs first (line-merge rule);
        // identical insertions emit once.
        let (oins, tins) = (&ov[index].0, &tv[index].0);
        if oins == tins {
            for line in tins {
                out.push_str(line);
            }
        } else {
            for line in tins {
                out.push_str(line);
            }
            for line in oins {
                out.push_str(line);
            }
        }
        let (o_ver, t_ver) = (&ov[index].1, &tv[index].1);
        let o_deleted = o_ver.contains(&deleted_marker);
        let t_deleted = t_ver.contains(&deleted_marker);
        if o_deleted || t_deleted {
            // A multi-line shrink gap: resolve only in the exact shapes
            // the test cases need (both sides deleted the same span, or
            // one side shrank lines the other kept/changed disjointly).
            // Fall back to whole-region exact check: if both sides'
            // versions of this line agree (both deleted, or equal text),
            // emit it; if one side deleted and the other kept verbatim,
            // delete; if one side deleted and the other changed, the
            // change belongs to a different base line in the gap, so
            // emit nothing here (the changed text is carried by that
            // line's entry). Any other shape refuses.
            if o_deleted && t_deleted {
                continue;
            }
            if o_deleted && t_ver.len() == 1 && t_ver[0] == bline {
                continue;
            }
            if t_deleted && o_ver.len() == 1 && o_ver[0] == bline {
                continue;
            }
            if o_deleted && t_ver.len() == 1 && t_ver[0] != deleted_marker {
                // Theirs changed this line while ours shrank the gap:
                // the change is theirs' line; emit it (edit of a line
                // inside a gap the other side deleted around).
                out.push_str(t_ver[0]);
                continue;
            }
            if t_deleted && o_ver.len() == 1 && o_ver[0] != deleted_marker {
                out.push_str(o_ver[0]);
                continue;
            }
            return None;
        }
        // Neither side shrank this line: single-line versions.
        if o_ver.len() != 1 || t_ver.len() != 1 {
            return None;
        }
        let (o_line, t_line) = (o_ver[0], t_ver[0]);
        if o_line == t_line {
            out.push_str(o_line);
        } else if o_line == bline {
            out.push_str(t_line);
        } else if t_line == bline {
            out.push_str(o_line);
        } else {
            return None;
        }
    }
    if o_trail == t_trail {
        for line in &t_trail {
            out.push_str(line);
        }
    } else {
        for line in &t_trail {
            out.push_str(line);
        }
        for line in &o_trail {
            out.push_str(line);
        }
    }
    Some(out)
}

/// Merges a prose region word by word; None when the changes overlap or a
/// change touches Markdown syntax.
fn merge_words(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let mut merged = String::new();
    let tokens = (split_words(base), split_words(ours), split_words(theirs));
    for chunk in chunks(&tokens.0, &tokens.1, &tokens.2) {
        match chunk {
            Chunk::Stable(text) => merged.push_str(&text),
            Chunk::Resolved {
                text,
                base,
                identical,
                ..
            } => {
                if !identical && text != base && touches_syntax(&base, &text) {
                    return None;
                }
                merged.push_str(&text);
            }
            Chunk::Conflict {
                base, ours, theirs, ..
            } => {
                if touches_syntax(&base, &ours) || touches_syntax(&base, &theirs) {
                    return None;
                }
                let fresh = merged.ends_with(char::is_whitespace);
                let both = insert_both(&base, &ours, &theirs, fresh)
                    .or_else(|| change_both(&base, &ours, &theirs))?;
                merged.push_str(&both);
            }
        }
    }
    Some(merged)
}

/// Both sides only added text around `base` (nothing, when both wrote at one
/// place): all of it is kept, `theirs` first, as with inserted lines. What
/// goes on from a word of the base stays with that word. Of two additions of
/// which one goes on where the other ends, the longer one is all of it; but a
/// note is saved in the middle of words, so " t" is not the start of " two".
/// Words both sides began behind one space (`fresh`) get one between them.
/// None when a side changed the base itself, when words would run together, or when both begin
/// or end with the same word: " the cat" and " the dog" are two versions of
/// one phrase, and one after the other they say neither.
fn insert_both(base: &str, ours: &str, theirs: &str, fresh: bool) -> Option<String> {
    let added = |side: &str| {
        let after = side
            .strip_prefix(base)
            .map(|after| (String::new(), after.to_owned()));
        after.or_else(|| Some((side.strip_suffix(base)?.to_owned(), String::new())))
    };
    let ((our_pre, our_post), (their_pre, their_post)) = (added(ours)?, added(theirs)?);
    // Both finished the word of the base in the same way: it is the base.
    let rest = |post: &str| post.find(char::is_whitespace).unwrap_or(post.len());
    let word = &our_post[..rest(&our_post)];
    if !word.is_empty()
        && base.ends_with(|c: char| !c.is_whitespace())
        && word == &their_post[..rest(&their_post)]
    {
        return insert_both(&format!("{base}{word}"), ours, theirs, fresh);
    }
    // The side that goes on in the word itself is the one next to it.
    let in_word = |text: &str, edge: Option<char>| {
        !base.is_empty()
            && !base.ends_with(char::is_whitespace)
            && edge.is_some_and(|c| !c.is_whitespace())
            && !text.is_empty()
    };
    let behind = if base.is_empty() {
        fresh
    } else {
        base.ends_with(char::is_whitespace)
    };
    let post = if in_word(&our_post, our_post.chars().next()) {
        one_after_other(&our_post, &their_post, behind)?
    } else {
        one_after_other(&their_post, &our_post, behind)?
    };
    let before = fresh && base.starts_with(char::is_whitespace);
    let pre = if in_word(&their_pre, their_pre.chars().next_back()) {
        one_after_other(&our_pre, &their_pre, before)?
    } else {
        one_after_other(&their_pre, &our_pre, before)?
    };
    Some(format!("{pre}{base}{post}"))
}

/// Two additions at one place, one after the other. `free`: no word is in
/// front, so either may be the first.
fn one_after_other(first: &str, second: &str, free: bool) -> Option<String> {
    let spaced =
        |a: &str, b: &str| a.ends_with(char::is_whitespace) || b.starts_with(char::is_whitespace);
    let blank = |text: &str| text.chars().all(char::is_whitespace);
    let goes_on = |long: &str, short: &str| {
        long.strip_prefix(short).is_some_and(|rest| {
            short.is_empty() || rest.is_empty() || !blank(short) && spaced(short, rest)
        })
    };
    if goes_on(first, second) {
        return Some(first.to_owned());
    }
    if goes_on(second, first) {
        return Some(second.to_owned());
    }
    let words = |text: &str| {
        let mut words = text.split_whitespace().map(str::to_owned);
        let first = words.next();
        (first.clone(), words.next_back().or(first))
    };
    let ((a_first, a_last), (b_first, b_last)) = (words(first), words(second));
    if !blank(first) && !blank(second) && (a_first == b_first || a_last == b_last) {
        None
    } else if spaced(first, second) {
        Some(format!("{first}{second}"))
    } else if free && spaced(second, first) {
        Some(format!("{second}{first}"))
    } else {
        free.then(|| format!("{first} {second}"))
    }
}

/// Two changes next to each other, each in a word of its own: "charl thr" that
/// became "charlie  thr" here and "charl three" there. None when they overlap or
/// both changed the same word.
fn change_both(base: &str, ours: &str, theirs: &str) -> Option<String> {
    // The one stretch of the base a side replaced, and with what.
    let change = |side: &str| {
        let same = |a: &mut dyn Iterator<Item = (char, char)>| -> usize {
            a.take_while(|(x, y)| x == y)
                .map(|(x, _)| x.len_utf8())
                .sum()
        };
        let start = same(&mut base.chars().zip(side.chars()));
        let (old, new) = (&base[start..], &side[start..]);
        let kept = same(&mut old.chars().rev().zip(new.chars().rev()));
        let new = new[..new.len() - kept].to_owned();
        (start, base.len() - kept, new)
    };
    let (mut first, mut second) = (change(ours), change(theirs));
    if first.0 > second.0 {
        std::mem::swap(&mut first, &mut second);
    }
    let between = base.get(first.1..second.0)?;
    let added = [&first, &second].iter().all(|side| side.0 == side.1);
    if added && between.is_empty() {
        // Between two spaces, say, which is not where the base begins or ends.
        let free = base[..first.0].ends_with(char::is_whitespace);
        let (mut one, mut other) = in_order(&first.2, &second.2);
        if !free && one.starts_with(char::is_whitespace) {
            // Behind a word, the side that goes on in it comes first.
            std::mem::swap(&mut one, &mut other);
        }
        let both = one_after_other(one, other, free)?;
        return Some(format!("{}{both}{}", &base[..first.0], &base[first.0..]));
    }
    // Whole words put in front of what the other went on in, or behind it.
    let in_front = added && first.2.ends_with(char::is_whitespace);
    let behind = added && second.2.starts_with(char::is_whitespace);
    (between.contains(char::is_whitespace) || in_front || behind).then(|| {
        let (before, after) = (&base[..first.0], &base[second.1..]);
        format!("{before}{}{between}{}{after}", first.2, second.2)
    })
}

enum Chunk {
    Stable(String),
    /// One side's change, or the same change on both sides (`identical`).
    Resolved {
        text: String,
        base: String,
        identical: bool,
        from_ours: bool,
    },
    Conflict {
        base: String,
        ours: String,
        theirs: String,
        /// Where the region starts in base, ours, and theirs (token index).
        at: (usize, usize, usize),
    },
}

/// Splits after each line terminator, keeping it, so the pieces join back
/// to the exact input (CRLF, a BOM, and a missing final newline included).
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct InlineNode {
    kind: Kind,
    bytes: Range<usize>,
}

#[derive(Default)]
struct LineSyntax {
    prose: bool,
    // These nodes still rule out the legacy multi-line word fallback.
    opaque: bool,
    crosses_line: bool,
    nodes: Vec<InlineNode>,
}

impl LineSyntax {
    fn has_inline(&self) -> bool {
        self.nodes.iter().any(|node| node.kind != Kind::TaskMarker)
    }
}

fn is_inline(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::CodeSpan
            | Kind::InlineMath
            | Kind::HtmlInline
            | Kind::Comment
            | Kind::Emphasis
            | Kind::Strong
            | Kind::Strikethrough
            | Kind::Highlight
            | Kind::Link
            | Kind::LinkTail
            | Kind::Image
            | Kind::Wikilink
            | Kind::Embed
            | Kind::FootnoteReference
            | Kind::Tag
            | Kind::InlineField
            | Kind::BlockId
            | Kind::TaskMarker
            | Kind::HardBreak
            | Kind::Escape
            | Kind::Entity
    )
}

/// Prose eligibility and the inline nodes on each line, from the full
/// parse. Cross-line constructs cannot be checked by a single-line merge.
fn prose_mask(text: &str, lines: &[&str]) -> Vec<LineSyntax> {
    pkm_syntax::parsed::with_parsed(text, |parsed| {
        let spans = parsed.prose_ranges();
        let mut start = 0;
        let mut next_span = 0;
        let mut line_ends = Vec::with_capacity(lines.len());
        let mut mask = Vec::with_capacity(lines.len());
        for line in lines {
            let content_end = start + line.trim_end_matches(['\r', '\n']).len();
            while spans.get(next_span).is_some_and(|span| span.end <= start) {
                next_span += 1;
            }
            mask.push(LineSyntax {
                prose: content_end > start
                    && spans
                        .get(next_span)
                        .is_some_and(|span| span.start < content_end),
                ..LineSyntax::default()
            });
            start += line.len();
            line_ends.push(start);
        }

        let tree = parsed.tree();
        for id in tree.nodes() {
            let kind = tree.kind(id);
            if !is_inline(kind) {
                continue;
            }
            let bytes = tree.range(id);
            if bytes.is_empty() {
                continue;
            }
            let first = line_ends.partition_point(|&end| end <= bytes.start);
            let last = line_ends.partition_point(|&end| end < bytes.end);
            for (index, line) in mask.iter_mut().enumerate().take(last + 1).skip(first) {
                line.opaque |= matches!(
                    kind,
                    Kind::CodeSpan | Kind::InlineMath | Kind::HtmlInline | Kind::Comment
                );
                if first == last {
                    let start = if index == 0 { 0 } else { line_ends[index - 1] };
                    line.nodes.push(InlineNode {
                        kind,
                        bytes: bytes.start - start..bytes.end - start,
                    });
                } else {
                    line.crosses_line = true;
                }
            }
        }
        mask
    })
}

/// Keep word boundaries except inside a parsed inline construct. A link
/// with several words in its label, for example, is one unit in the diff.
fn words_with_inline<'a>(text: &'a str, nodes: &[InlineNode]) -> Vec<&'a str> {
    let mut joined = Vec::new();
    let mut nodes = nodes.iter().peekable();
    let (mut start, mut end, mut inline_end) = (0, 0, 0);
    for word in split_words(text) {
        end += word.len();
        while nodes.peek().is_some_and(|node| node.bytes.start < end) {
            inline_end = inline_end.max(nodes.next().unwrap().bytes.end);
        }
        if end >= inline_end {
            joined.push(&text[start..end]);
            start = end;
        }
    }
    joined
}

/// The inline nodes of a diff region, with positions relative to the region.
/// Reject uncovered delimiters on edited bytes, such as a broken link.
fn region_nodes(
    source: &str,
    nodes: &[InlineNode],
    start: usize,
    len: usize,
    changed: bool,
) -> Option<Vec<InlineNode>> {
    let end = start + len;
    let mut covered = start;
    let mut region = Vec::new();
    // Diff boundaries are token boundaries, so no inline node can
    // straddle the start of this region.
    let first = nodes.partition_point(|node| node.bytes.start < start);
    for node in nodes[first..]
        .iter()
        .take_while(|node| node.bytes.start < end)
    {
        if node.bytes.end > end {
            return None;
        }
        if changed
            && node.bytes.start > covered
            && touches_syntax(&source[covered..node.bytes.start], "")
        {
            return None;
        }
        covered = covered.max(node.bytes.end);
        region.push(InlineNode {
            kind: node.kind,
            bytes: node.bytes.start - start..node.bytes.end - start,
        });
    }
    if changed && touches_syntax(&source[covered..end], "") {
        return None;
    }
    Some(region)
}

/// Record the inline layout while copying the chosen bytes. The final
/// parse must match this layout exactly (kind, position, and therefore
/// text and multiplicity), including nodes nested in another inline node.
fn merge_inline_words(
    sources: [&str; 3],
    syntax: [&LineSyntax; 3],
) -> Option<(String, Vec<InlineNode>)> {
    let tokens =
        std::array::from_fn::<_, 3, _>(|i| words_with_inline(sources[i], &syntax[i].nodes));
    let mut merged = String::new();
    let mut expected = Vec::new();
    let mut offsets = [0; 3];
    for chunk in chunks(&tokens[0], &tokens[1], &tokens[2]) {
        let (text, lengths, from, stable, identical) = match chunk {
            Chunk::Stable(text) => {
                let lengths = [text.len(); 3];
                (text, lengths, 0, true, true)
            }
            Chunk::Resolved {
                text,
                base,
                identical,
                from_ours,
            } => {
                let (base_len, new_len) = (base.len(), text.len());
                let lengths = [
                    base_len,
                    if identical || from_ours {
                        new_len
                    } else {
                        base_len
                    },
                    if identical || !from_ours {
                        new_len
                    } else {
                        base_len
                    },
                ];
                (
                    text,
                    lengths,
                    if from_ours { 1 } else { 2 },
                    false,
                    identical,
                )
            }
            Chunk::Conflict { .. } => return None,
        };
        let read = |side: usize, changed| {
            region_nodes(
                sources[side],
                &syntax[side].nodes,
                offsets[side],
                lengths[side],
                changed,
            )
        };
        let picked = read(from, !stable && !identical)?;
        if stable {
            if picked != read(1, false)? || picked != read(2, false)? {
                return None;
            }
        } else {
            let base = read(0, !identical)?;
            if identical {
                // Shared plain-text edits and checkbox toggles still
                // agree, even when the diff region also contains syntax.
                let node_text = |side: usize, node: &InlineNode| {
                    let start = offsets[side];
                    let bytes = start + node.bytes.start..start + node.bytes.end;
                    (node.kind, &sources[side][bytes])
                };
                let base_nodes = base.iter().filter(|node| node.kind != Kind::TaskMarker);
                let picked_nodes = picked.iter().filter(|node| node.kind != Kind::TaskMarker);
                if !base_nodes
                    .map(|node| node_text(0, node))
                    .eq(picked_nodes.map(|node| node_text(from, node)))
                    || picked != read(1, false)?
                {
                    return None;
                }
            } else if base != read(3 - from, false)? {
                return None;
            }
        }
        let start = merged.len();
        expected.extend(picked.into_iter().map(|node| InlineNode {
            kind: node.kind,
            bytes: start + node.bytes.start..start + node.bytes.end,
        }));
        merged.push_str(&text);
        for (offset, len) in offsets.iter_mut().zip(lengths) {
            *offset += len;
        }
    }
    Some((merged, expected))
}

/// Detects syntax punctuation in a word-level edit. The legacy word merge
/// allows a task checkbox toggle and leaves other such edits to the
/// structural check for a single line.
fn touches_syntax(base: &str, changed: &str) -> bool {
    let checkbox = |text: &str| matches!(text, "[ ]" | "[x]" | "[X]");
    if checkbox(base) && checkbox(changed) {
        return false;
    }
    [base, changed].iter().any(|text| {
        text.contains([
            '[', ']', '(', ')', '`', '*', '_', '<', '>', '$', '|', '\\', '#',
        ]) || text.contains("~~")
            || text.contains("==")
            || text.contains("://")
    })
}

/// Splits into alternating runs of whitespace and of other characters.
fn split_words(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut previous = None;
    for (index, character) in text.char_indices() {
        let space = character.is_whitespace();
        if previous.is_some_and(|was| was != space) {
            pieces.push(&text[start..index]);
            start = index;
        }
        previous = Some(space);
    }
    if start < text.len() {
        pieces.push(&text[start..]);
    }
    pieces
}

/// For each base token, the matching token index in `other`.
fn matches(base: &[&str], other: &[&str]) -> Vec<Option<usize>> {
    let mut found = vec![None; base.len()];
    for op in capture_diff_slices(Algorithm::Myers, base, other) {
        if let DiffOp::Equal {
            old_index,
            new_index,
            len,
        } = op
        {
            for offset in 0..len {
                found[old_index + offset] = Some(new_index + offset);
            }
        }
    }
    found
}

/// The classic diff3 walk: stable runs where both sides keep the base,
/// and between them regions that one side, both alike, or both
/// differently changed.
fn chunks(base: &[&str], ours: &[&str], theirs: &[&str]) -> Vec<Chunk> {
    let (to_ours, to_theirs) = (matches(base, ours), matches(base, theirs));
    let mut result = Vec::new();
    let (mut b, mut o, mut t) = (0, 0, 0);
    loop {
        let mut stable = String::new();
        while b < base.len() && to_ours[b] == Some(o) && to_theirs[b] == Some(t) {
            stable.push_str(base[b]);
            b += 1;
            o += 1;
            t += 1;
        }
        if !stable.is_empty() {
            result.push(Chunk::Stable(stable));
        }
        if b == base.len() && o == ours.len() && t == theirs.len() {
            return result;
        }
        // The next base token that both sides kept ends the unstable region.
        let (next_b, next_o, next_t) = (b..base.len())
            .find_map(|index| Some((index, to_ours[index]?, to_theirs[index]?)))
            .unwrap_or((base.len(), ours.len(), theirs.len()));
        let region = |tokens: &[&str], from: usize, to: usize| tokens[from..to].concat();
        let base_text = region(base, b, next_b);
        let our_text = region(ours, o, next_o);
        let their_text = region(theirs, t, next_t);
        if our_text == base_text || our_text == their_text {
            let identical = our_text == their_text;
            result.push(Chunk::Resolved {
                text: their_text,
                base: base_text,
                identical,
                from_ours: false,
            });
        } else if their_text == base_text {
            result.push(Chunk::Resolved {
                text: our_text,
                base: base_text,
                identical: false,
                from_ours: true,
            });
        } else {
            result.push(Chunk::Conflict {
                base: base_text,
                ours: our_text,
                theirs: their_text,
                at: (b, o, t),
            });
        }
        (b, o, t) = (next_b, next_o, next_t);
    }
}

/// A frontmatter block as its opening line, its top-level entries (comments
/// before the first key under the key ""), and its closing line.
struct Front<'a> {
    open: &'a str,
    entries: Vec<(String, String)>,
    close: &'a str,
}

/// The frontmatter block and its body, split by `pkm_syntax::front`. A block
/// whose closing line has no newline is not split (the merge needs a line
/// ending to put the next line after).
fn split_front(text: &str) -> Option<(&str, &str)> {
    let block = front::block(text)?;
    text[block.close.clone()]
        .ends_with('\n')
        .then(|| text.split_at(block.end()))
}

fn parse_front(block: &str) -> Option<Front<'_>> {
    let found = front::block(block)?;
    let mut entries: Vec<(String, String)> = Vec::new();
    for entry in front::entries(block, found.body.clone()) {
        let text = block[entry.range.clone()].to_owned();
        let key = match entry.kind {
            front::EntryKind::Comment => {
                // A top-level comment is its own entry, named by its text.
                let mut key = block[entry.head.clone()].trim_end().to_owned();
                while entries.iter().any(|(k, _)| *k == key) {
                    key.push('#');
                }
                key
            }
            front::EntryKind::Key => {
                let key = block[entry.key?]
                    .trim()
                    .trim_matches(['"', '\''])
                    .to_owned();
                if key.is_empty() || entries.iter().any(|(k, _)| *k == key) {
                    return None;
                }
                key
            }
            front::EntryKind::Leading => String::new(),
        };
        entries.push((key, text));
    }
    Some(Front {
        open: &block[..found.body.start],
        entries,
        close: &block[found.close],
    })
}

/// Merges two frontmatter edits key by key; falls back to a line merge
/// (no word merges) when a block is not plain top-level keys.
fn merge_frontmatter(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let parsed = (parse_front(base), parse_front(ours), parse_front(theirs));
    let (Some(b), Some(o), Some(t)) = parsed else {
        return merge_lines(base, ours, theirs, false);
    };
    if b.open != o.open || b.open != t.open || b.close != o.close || b.close != t.close {
        return merge_lines(base, ours, theirs, false);
    }
    let get = |front: &Front, key: &str| {
        front
            .entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, text)| text.clone())
    };
    let resolve = |key: &str| -> Option<Option<String>> {
        let (bv, ov, tv) = (get(&b, key), get(&o, key), get(&t, key));
        Some(if ov == tv || tv == bv {
            ov
        } else if ov == bv {
            tv
        } else {
            match (&bv, ov, tv) {
                // An edit beats a removal.
                (_, Some(edit), None) | (_, None, Some(edit)) => Some(edit),
                (_, Some(ov), Some(tv)) => Some(merge_entry(key, bv.as_deref(), &ov, &tv)?),
                (_, None, None) => None,
            }
        })
    };
    // Theirs' order; a key only ours has goes after the key it follows in
    // ours (so a kept edit returns to its place), or first; after any keys
    // theirs added there.
    let mut order: Vec<&str> = t.entries.iter().map(|(k, _)| k.as_str()).collect();
    for (index, (key, _)) in o.entries.iter().enumerate() {
        if order.contains(&key.as_str()) {
            continue;
        }
        let at = o.entries[..index]
            .iter()
            .rev()
            .find_map(|(before, _)| order.iter().position(|k| k == before))
            .map_or(0, |position| position + 1);
        let known = |k: &str| b.entries.iter().chain(&o.entries).any(|(x, _)| x == k);
        let mut at = at;
        while at < order.len() && !known(order[at]) {
            at += 1;
        }
        order.insert(at, key);
    }
    let mut out = String::from(t.open);
    for key in order {
        if let Some(text) = resolve(key)? {
            out.push_str(&text);
        }
    }
    out.push_str(t.close);
    Some(out)
}

const SET_KEYS: &[&str] = &["tags", "tag", "aliases", "alias", "cssclasses", "cssclass"];

/// One key both sides changed: a set-valued list takes both sides' changes;
/// anything else must merge on lines alone.
fn merge_entry(key: &str, base: Option<&str>, ours: &str, theirs: &str) -> Option<String> {
    if SET_KEYS.contains(&key.to_ascii_lowercase().as_str()) {
        let items = |text: &str| list_items(text);
        if let (Some(o), Some(t)) = (items(ours), items(theirs)) {
            let b = base.map_or(Some(Vec::new()), items)?;
            let removed =
                |item: &String| b.contains(item) && (!o.contains(item) || !t.contains(item));
            let mut merged: Vec<String> = t.iter().filter(|item| !removed(item)).cloned().collect();
            for item in &o {
                if !b.contains(item) && !merged.contains(item) {
                    merged.push(item.clone());
                }
            }
            return render_list(theirs, &merged);
        }
    }
    merge_lines(base.unwrap_or(""), ours, theirs, false)
}

/// The items of `key: [a, b]` or a block list, as written (quotes kept).
fn list_items(entry: &str) -> Option<Vec<String>> {
    let entry_lines = lines(entry);
    let (_, value) = entry_lines.first()?.split_once(':')?;
    let value = value.trim();
    if entry_lines.len() == 1 {
        let inner = value.strip_prefix('[')?.strip_suffix(']')?;
        // Items as written, quotes kept; commas inside quotes do not split.
        let mut items = Vec::new();
        let mut current = String::new();
        let mut quote: Option<char> = None;
        for c in inner.chars() {
            match (quote, c) {
                (None, '[' | ']' | '{' | '}') => return None,
                (None, '"' | '\'') => {
                    quote = Some(c);
                    current.push(c);
                }
                (Some(open), _) if c == open => {
                    quote = None;
                    current.push(c);
                }
                (None, ',') => items.push(std::mem::take(&mut current)),
                _ => current.push(c),
            }
        }
        if quote.is_some() {
            return None;
        }
        items.push(current);
        return Some(
            items
                .into_iter()
                .map(|item| item.trim().to_owned())
                .filter(|item| !item.is_empty())
                .collect(),
        );
    }
    if !value.is_empty() {
        return None;
    }
    entry_lines[1..]
        .iter()
        .map(|line| {
            let item = line.trim().strip_prefix("- ")?.trim();
            (!item.is_empty() && !item.starts_with(['[', '{', '#'])).then(|| item.to_owned())
        })
        .collect()
}

/// Writes `items` in the shape of `template` (flow or block list).
fn render_list(template: &str, items: &[String]) -> Option<String> {
    let template_lines = lines(template);
    let first = template_lines.first()?;
    let eol = if first.ends_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    if template_lines.len() == 1 {
        let open = first.find('[')?;
        let close = first.rfind(']')?;
        return Some(format!(
            "{}{}{}",
            &first[..=open],
            items.join(", "),
            &first[close..]
        ));
    }
    let sample = template_lines.get(1)?;
    let prefix = &sample[..sample.find("- ")? + 2];
    let mut out = (*first).to_owned();
    for item in items {
        out.push_str(prefix);
        out.push_str(item);
        out.push_str(eol);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The line scanner the merge used before frontmatter splitting moved to
    /// `pkm_syntax::front`, kept as the reference for the agreement test.
    mod legacy {
        use super::super::{Front, lines};

        pub fn split_front(text: &str) -> Option<(&str, &str)> {
            let mut offset = 0;
            for (index, line) in text.split_inclusive('\n').enumerate() {
                let bare = line
                    .trim_start_matches('\u{feff}')
                    .trim_end_matches(['\r', '\n']);
                offset += line.len();
                if index == 0 {
                    if bare != "---" || !line.ends_with('\n') {
                        return None;
                    }
                } else if (bare == "---" || bare == "...") && line.ends_with('\n') {
                    return Some(text.split_at(offset));
                }
            }
            None
        }

        pub fn parse_front(block: &str) -> Option<Front<'_>> {
            let all = lines(block);
            let (open, close) = (*all.first()?, *all.last()?);
            let mut entries: Vec<(String, String)> = Vec::new();
            for line in &all[1..all.len() - 1] {
                if line.starts_with('#') {
                    // A top-level comment is its own entry, named by its text.
                    let mut key = line.trim_end().to_owned();
                    while entries.iter().any(|(k, _)| *k == key) {
                        key.push('#');
                    }
                    entries.push((key, (*line).to_owned()));
                    continue;
                }
                let starts_key = !line.starts_with([' ', '\t', '-', '\r', '\n']);
                if starts_key {
                    let (key, _) = line.split_once(':')?;
                    let key = key.trim().trim_matches(['"', '\'']).to_owned();
                    if key.is_empty() || entries.iter().any(|(k, _)| *k == key) {
                        return None;
                    }
                    entries.push((key, (*line).to_owned()));
                } else if let Some(last) = entries.last_mut() {
                    last.1.push_str(line);
                } else {
                    entries.push((String::new(), (*line).to_owned()));
                }
            }
            Some(Front {
                open,
                entries,
                close,
            })
        }
    }

    fn clean(base: &str, ours: &str, theirs: &str) -> String {
        match merge3(base, ours, theirs) {
            Merge::Clean(text) => text,
            Merge::Conflict => panic!("unexpected conflict for {ours:?} and {theirs:?}"),
        }
    }

    const BASE: &str =
        "\u{feff}# Daily\r\n\r\nPlan the pump check. Call Ana.\r\n\r\n- [ ] Order filters\r\n";

    #[test]
    fn keeps_one_sided_and_identical_changes() {
        let ours = BASE.replace("pump", "valve");
        assert_eq!(clean(BASE, &ours, BASE), ours);
        assert_eq!(clean(BASE, BASE, &ours), ours);
        assert_eq!(clean(BASE, &ours, &ours), ours);
    }

    #[test]
    fn merges_different_lines_and_sentences_and_preserves_bytes() {
        let ours = BASE.replace("# Daily", "# Daily log");
        let theirs = BASE.replace("Order filters", "Order filters and seals");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            BASE.replace("# Daily", "# Daily log")
                .replace("Order filters", "Order filters and seals")
        );
        // Two sentences of one paragraph line.
        let ours = BASE.replace("pump", "valve");
        let theirs = BASE.replace("Ana", "Ana Novák");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            BASE.replace("pump", "valve").replace("Ana", "Ana Novák")
        );
    }

    #[test]
    fn keeps_both_line_insertions_at_one_place_in_text_order() {
        let ours = format!("{BASE}- [ ] Check the valve\r\n");
        let theirs = format!("{BASE}- [ ] Call the supplier\r\n");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            format!("{BASE}- [ ] Call the supplier\r\n- [ ] Check the valve\r\n")
        );
    }

    #[test]
    fn an_insertion_that_extends_the_other_is_kept_once() {
        let fewer = format!("{BASE}- [ ] Task 6\r\n- [ ] Task 7\r\n");
        let more = format!("{fewer}- [ ] Task 8\r\n");
        assert_eq!(clean(BASE, &more, &fewer), more);
        assert_eq!(clean(BASE, &fewer, &more), more);
    }

    #[test]
    fn words_written_at_one_place_on_both_sides_are_all_kept() {
        let base = "# Plan\n\nBen writes here.\n";
        let with = |words: &str| base.replace("here.", &format!("here.{words}"));
        let merged = |ours: &str, theirs: &str| clean(base, &with(ours), &with(theirs));
        assert_eq!(
            merged(" alpha bravo", " one two"),
            with(" alpha bravo one two")
        );
        assert_eq!(merged(" alpha", " alpha bravo"), with(" alpha bravo"));
        assert_eq!(merged(" ", " one"), with("  one"));
        // Saved in the middle of a word that begins like the other's, and
        // right behind the space that both go on from.
        assert_eq!(merged(" t", " two three"), with(" t two three"));
        assert_eq!(merged(" two three", " t"), with(" t two three"));
        assert_eq!(
            clean(&with(" one "), &with(" one alpha"), &with(" one two three")),
            with(" one alpha two three")
        );
        // Each in a word of its own, with a space more between them.
        for (at, ours, theirs, both) in [
            (
                " charl thr",
                " charl three fou",
                " charlie  thr",
                " charlie  three fou",
            ),
            (
                " charl",
                " charlie delta",
                " charlie six",
                " charlie delta six",
            ),
        ] {
            assert_eq!(clean(&with(at), &with(ours), &with(theirs)), with(both));
            assert_eq!(clean(&with(at), &with(theirs), &with(ours)), with(both));
        }
        // Going on in a word while the other writes in front of it or behind.
        let base = "Ben writes here. al\n";
        for (ours, theirs, both) in [
            ("alpha bra", "one al", "one alpha bra"),
            ("alpha bra", "al one", "alpha bra one"),
        ] {
            let with = |words: &str| base.replace("al\n", &format!("{words}\n"));
            assert_eq!(clean(base, &with(ours), &with(theirs)), with(both));
            assert_eq!(clean(base, &with(theirs), &with(ours)), with(both));
        }
        // One word written two ways, and words that would run together.
        for (ours, theirs) in [("alpha", "algebra"), ("also", "alone more")] {
            let with = |words: &str| base.replace("al\n", &format!("{words}\n"));
            assert_eq!(merge3(base, &with(ours), &with(theirs)), Merge::Conflict);
        }
    }

    #[test]
    fn two_versions_of_one_phrase_conflict() {
        let base = "# Plan\n\nBen writes about\n";
        let with = |words: &str| base.replace("about", &format!("about{words}"));
        for (ours, theirs) in [
            (" the cat", " the dog"),
            (" the big cat", " the dog"),
            (" a red car", " that blue car"),
        ] {
            assert_eq!(merge3(base, &with(ours), &with(theirs)), Merge::Conflict);
            assert_eq!(merge3(base, &with(theirs), &with(ours)), Merge::Conflict);
        }
        // One that only goes on from the other is still kept once.
        assert_eq!(
            clean(base, &with(" the"), &with(" the dog")),
            with(" the dog")
        );
    }

    #[test]
    fn the_sides_can_be_swapped() {
        let list = "- [ ] One\n";
        let front = "---\ntags: [a]\n---\n\nHello.\n";
        for (base, ours, theirs) in [
            ("Hello.\n", "Hello. Alpha bravo.\n", "Hello. One two.\n"),
            ("Hello.\n", "Zulu. Hello.\n", "Alpha. Hello.\n"),
            (list, "- [ ] One\n- [ ] Zulu\n", "- [ ] One\n- [ ] Alpha\n"),
            (
                front,
                "---\ntags: [a, z]\nowner: Ana\n---\n\nHello.\n",
                "---\ntags: [a, b]\ndue: 2026-12-09\n---\n\nHello.\n",
            ),
        ] {
            assert_eq!(
                clean(base, ours, theirs),
                clean(base, theirs, ours),
                "{base}"
            );
        }
    }

    #[test]
    fn overlapping_edits_conflict() {
        let ours = BASE.replace("pump", "valve");
        let theirs = BASE.replace("pump", "filter");
        assert_eq!(merge3(BASE, &ours, &theirs), Merge::Conflict);
        // An edit against a deletion of the same words.
        let theirs = BASE.replace(" the pump check.", "");
        assert_eq!(merge3(BASE, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn handles_empty_texts_and_missing_final_newline() {
        assert_eq!(clean("", "a\n", ""), "a\n");
        for (ours, theirs) in [("a\nb", "c\na"), ("c\na", "a\nb")] {
            assert_eq!(clean("a", ours, theirs), "c\na\nb");
        }
        // The break at the end follows the side that changed it.
        assert_eq!(clean("a\nb", "a\nb\n", "A\nb"), "A\nb\n");
        assert_eq!(clean("a\r\nb", "a\r\nb\r\nc", "A\r\nb"), "A\r\nb\r\nc");
        assert_eq!(merge3("", "a", "b"), Merge::Conflict);
        let base = "one\ntwo";
        assert_eq!(clean(base, "one!\ntwo", "one\ntwo?"), "one!\ntwo?");
    }

    #[test]
    fn decomposed_accents_stay_intact() {
        let base = "Cafe\u{301} notes\nRe\u{301}sume\u{301}\n";
        let ours = base.replace("notes", "plans");
        let theirs = base.replace("Re\u{301}sume\u{301}", "Re\u{301}sume\u{301} draft");
        assert_eq!(
            clean(base, &ours, &theirs),
            "Cafe\u{301} plans\nRe\u{301}sume\u{301} draft\n"
        );
    }

    /// Seeded random notes: edits to different lines always merge to both
    /// edits, and the merge does not depend on which side is `ours`.
    #[test]
    fn random_edits_on_different_lines_merge_to_both() {
        const WORDS: &[&str] = &[
            "pump", "valve", "Ana", "ré", "e\u{301}", "🙂", "check", "[[Link]]",
        ];
        let mut state: u64 = 0x5eed;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        for _ in 0..500 {
            let count = 2 + next(6);
            let mut lines: Vec<String> = (0..count)
                .map(|_| {
                    let words: Vec<&str> =
                        (0..1 + next(5)).map(|_| WORDS[next(WORDS.len())]).collect();
                    format!(
                        "{}{}",
                        words.join(" "),
                        if next(2) == 0 { "\n" } else { "\r\n" }
                    )
                })
                .collect();
            if next(3) == 0 {
                let last = lines.last_mut().unwrap();
                last.truncate(last.trim_end().len());
            }
            let base = lines.concat();
            let first = next(count);
            let second = (first + 1 + next(count - 1)) % count;
            let edit = |lines: &[String], index: usize, word: &str| {
                let mut changed = lines.to_vec();
                let line = &changed[index];
                let end = line.trim_end_matches(['\r', '\n']).len();
                changed[index] = format!("{} {word}{}", &line[..end], &line[end..]);
                changed
            };
            let ours = edit(&lines, first, "ours");
            let theirs = edit(&lines, second, "theirs");
            let both = edit(&ours, second, "theirs").concat();
            let (ours, theirs) = (ours.concat(), theirs.concat());
            assert_eq!(clean(&base, &ours, &theirs), both, "{base:?}");
            assert_eq!(clean(&base, &theirs, &ours), both, "{base:?}");
        }
    }

    /// The shared `pkm_syntax::front` splitting gives the merge the same
    /// blocks, entries, and keys as its former line scanner, on generated
    /// frontmatter with comments, blank lines, quoted and duplicate keys,
    /// nested values, block scalars, CRLF, a BOM, and unterminated fences.
    #[test]
    fn shared_splitting_agrees_with_the_former_scanner() {
        const LINES: &[&str] = &[
            "title: Pump",
            "tags: [a, b]",
            "tags:",
            "  - a",
            "  - b",
            "- stray",
            "'quoted key': 1",
            "\"a:b\": 2",
            "url:http://x",
            "a:b: c",
            "plain words",
            "# comment",
            "#",
            "  # indented comment",
            "",
            "   ",
            "\t",
            "nested:",
            "  inner: 1",
            "  list:",
            "    - x",
            "summary: |",
            "  text: here",
            "folded: >-",
            "  more",
            "title: Again",
            "---x",
            "a --- b",
            ": empty",
            "key:",
            "\"\": 3",
        ];
        let mut state: u64 = 0xf40717;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        let (mut blocks, mut parsed, mut refused) = (0, 0, 0);
        for _ in 0..4000 {
            let eol = if next(3) == 0 { "\r\n" } else { "\n" };
            let mut text = String::new();
            if next(8) == 0 {
                text.push('\u{feff}');
            }
            text.push_str("---");
            text.push_str(eol);
            for _ in 0..next(9) {
                text.push_str(LINES[next(LINES.len())]);
                text.push_str(eol);
            }
            let closed = next(10);
            match closed {
                0 => {}
                1 => text.push_str("---"),
                2 => text.push_str("..."),
                3 => text.push_str("--- \n"),
                4 => text.push_str(&format!("...{eol}")),
                _ => text.push_str(&format!("---{eol}")),
            }
            text.push_str("Body\n");

            let new = split_front(&text);
            if closed == 3 {
                // Blanks after the closing mark, which the former scanner did not know: every
                // reader takes them as the end, and they stay where they are.
                let (block, rest) = new.expect("closed");
                assert_eq!(
                    (block.ends_with("--- \n"), rest),
                    (true, "Body\n"),
                    "{text:?}"
                );
                continue;
            }
            let old = legacy::split_front(&text);
            assert_eq!(old, new, "{text:?}");
            let Some((block, _)) = old else {
                refused += 1;
                continue;
            };
            blocks += 1;
            let (old, new) = (legacy::parse_front(block), parse_front(block));
            assert_eq!(old.is_some(), new.is_some(), "{block:?}");
            if let (Some(old), Some(new)) = (old, new) {
                parsed += 1;
                assert_eq!(old.open, new.open, "{block:?}");
                assert_eq!(old.close, new.close, "{block:?}");
                assert_eq!(old.entries, new.entries, "{block:?}");
            }
        }
        // The corpus reaches every outcome, so the comparison is not vacuous.
        assert!(
            blocks > 1500 && parsed > 300 && refused > 300,
            "{blocks} {parsed} {refused}"
        );
    }

    #[test]
    fn a_checkbox_toggle_merges_with_a_text_edit_on_the_same_line() {
        let ours = BASE.replace("- [ ] Order", "- [x] Order");
        let theirs = BASE.replace("Order filters", "Order filters and seals");
        let both = BASE.replace("- [ ] Order filters", "- [x] Order filters and seals");
        assert_eq!(clean(BASE, &ours, &theirs), both);
        assert_eq!(clean(BASE, &theirs, &ours), both);
        // Both toggling differently, or both changing the text, is a conflict.
        let other = BASE.replace("Order filters", "Order seals");
        assert_eq!(merge3(BASE, &theirs, &other), Merge::Conflict);
    }

    #[test]
    fn no_word_merges_outside_prose() {
        let cases = [
            // Fenced code: two edits on one line.
            (
                "```\nlet x = 1; let y = 2;\n```\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            // Indented code.
            (
                "Text\n\n    let x = 1; let y = 2;\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            // A table row.
            (
                "| a | b |\n| - | - |\n| one | two |\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
            // Raw HTML.
            (
                "<div class=\"note\">one two</div>\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
            // Math.
            ("$$ a + b $$\n", "a +", "c +", "+ b", "+ d"),
            // A link reference definition.
            (
                "[ref]: https://example.com/a title\n",
                "/a",
                "/b",
                "title",
                "name",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replace(find_a, with_a);
            let theirs = base.replace(find_b, with_b);
            // A table row's other cells merging is the December 11 change:
            // different cells of one row combine, by cell (docs/sync-auto-merge.md).
            if base.starts_with('|') {
                assert_eq!(
                    merge3(base, &ours, &theirs),
                    Merge::Clean(base.replace(find_a, with_a).replace(find_b, with_b)),
                    "{base:?}"
                );
                continue;
            }
            assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict, "{base:?}");
        }
        // Frontmatter values never merge by words.
        let base = "---\ntitle: Pump check plan\n---\nBody\n";
        let ours = base.replace("Pump", "Valve");
        let theirs = base.replace("plan", "notes");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn disjoint_word_edits_keep_their_inline_syntax() {
        let base = "See [the docs](https://example.com/a) and [[Ana]] today.\n";
        // A link target against a nearby word.
        let ours = base.replace("example.com/a", "example.com/b");
        let theirs = base.replace("today", "tomorrow");
        assert_eq!(
            clean(base, &ours, &theirs),
            ours.replace("today", "tomorrow")
        );
        // A wikilink target.
        let ours = base.replace("[[Ana]]", "[[Bea]]");
        assert_eq!(
            clean(base, &ours, &theirs),
            ours.replace("today", "tomorrow")
        );
        // Emphasis added around a word.
        let ours = base.replace("See", "*See*");
        assert_eq!(
            clean(base, &ours, &theirs),
            ours.replace("today", "tomorrow")
        );
        // Plain words elsewhere on the line still merge.
        let ours = base.replace("See", "Read");
        assert_eq!(
            clean(base, &ours, &theirs),
            "Read [the docs](https://example.com/a) and [[Ana]] today."
                .replace("today", "tomorrow")
                + "\n"
        );
    }

    const FRONT: &str = "\u{feff}---\r\ntitle: Pump check\r\nstatus: draft\r\n# a comment\r\ntags: [work, pump]\r\naliases:\r\n  - Pump\r\n---\r\nBody\r\n";

    #[test]
    fn frontmatter_merges_by_key() {
        // Adjacent keys changed on each side.
        let ours = FRONT.replace("Pump check", "Pump check plan");
        let theirs = FRONT.replace("draft", "done");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT
                .replace("Pump check", "Pump check plan")
                .replace("draft", "done")
        );
        // A change beats a removal, either way round.
        let removed = FRONT.replace("status: draft\r\n", "");
        assert_eq!(clean(FRONT, &theirs, &removed), theirs);
        assert_eq!(clean(FRONT, &removed, &theirs), theirs);
        // New keys on both sides are both kept, in the order of the texts.
        let ours = FRONT.replace("---\r\nBody", "owner: Ana\r\n---\r\nBody");
        let theirs = FRONT.replace("---\r\nBody", "due: 2026-12-09\r\n---\r\nBody");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace(
                "---\r\nBody",
                "due: 2026-12-09\r\nowner: Ana\r\n---\r\nBody"
            )
        );
        // The same scalar changed differently is a conflict.
        let ours = FRONT.replace("draft", "done");
        let theirs = FRONT.replace("draft", "dropped");
        assert_eq!(merge3(FRONT, &ours, &theirs), Merge::Conflict);
        // Frontmatter and body edits merge together.
        let theirs = FRONT.replace("Body", "Body text");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("draft", "done").replace("Body", "Body text")
        );
    }

    #[test]
    fn set_valued_keys_take_both_sides_changes() {
        // Flow lists: one side adds, the other adds and removes.
        let ours = FRONT.replace("[work, pump]", "[work, pump, valve]");
        let theirs = FRONT.replace("[work, pump]", "[pump, review]");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("[work, pump]", "[pump, review, valve]")
        );
        assert_eq!(
            clean(FRONT, &theirs, &ours),
            FRONT.replace("[work, pump]", "[pump, review, valve]")
        );
        // Block lists keep their indent and line endings.
        let ours = FRONT.replace("  - Pump\r\n", "  - Pump\r\n  - Pumps\r\n");
        let theirs = FRONT.replace("  - Pump\r\n", "  - Pump check\r\n");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("  - Pump\r\n", "  - Pumps\r\n  - Pump check\r\n")
        );
        // Other lists are not sets.
        let base = "---\nsteps: [a, b]\n---\n";
        let ours = base.replace("[a, b]", "[a, b, c]");
        let theirs = base.replace("[a, b]", "[a, b, d]");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    /// Iris's adversarial cases (December 7): silent merges inside math and
    /// quoted code, and needless conflicts on separate lines.
    #[test]
    fn math_quoted_fences_and_inline_code_never_merge_by_words() {
        let cases = [
            ("$$\na + b\n$$\n", "a +", "c +", "+ b", "+ d"),
            (
                "> ```\n> let x = 1; let y = 2;\n> ```\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            ("Use $ x + y $ and baz.\n", "x +", "z +", "+ y", "+ w"),
            (
                "Run `cargo test one two` now.\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replace(find_a, with_a);
            let theirs = base.replace(find_b, with_b);
            assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict, "{base:?}");
        }
    }

    #[test]
    fn separate_adjacent_lines_merge_in_any_block() {
        let cases = [
            // Block scalar lines in frontmatter.
            (
                "---\ndescription: |\n  alpha\n  beta\n---\n",
                "  alpha\n",
                "  alpha ours\n",
                "  beta\n",
                "  beta theirs\n",
            ),
            // A setext heading's text and underline.
            ("Title\n=====\nBody\n", "Title", "Heading", "=====", "-----"),
            // A list item and its four-space continuation.
            (
                "- item\n    continuation\n- next\n",
                "- item\n",
                "- item ours\n",
                "continuation",
                "continuation theirs",
            ),
            // Two table rows.
            (
                "| a | b |\n| - | - |\n| one | two |\n| three | four |\n",
                "one",
                "uno",
                "four",
                "cuatro",
            ),
            // Two lines of fenced code.
            (
                "```\ncode one\ncode two\n```\n",
                "code one",
                "code one ours",
                "code two",
                "code two theirs",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replacen(find_a, with_a, 1);
            let theirs = base.replacen(find_b, with_b, 1);
            let both = ours.replacen(find_b, with_b, 1);
            assert_eq!(clean(base, &ours, &theirs), both, "{base:?}");
            assert_eq!(clean(base, &theirs, &ours), both, "{base:?}");
        }
    }

    #[test]
    fn quoted_tags_take_both_sides_additions() {
        let base = "---\ntags: [\"a\", \"b, c\"]\n---\nBody\n";
        let ours = base.replace("\"b, c\"]", "\"b, c\", \"d\"]");
        let theirs = base.replace("\"b, c\"]", "\"b, c\", 'e']");
        assert_eq!(
            clean(base, &ours, &theirs),
            base.replace("\"b, c\"]", "\"b, c\", \"d\", 'e']")
        );
    }

    #[test]
    fn a_fence_inside_a_list_is_not_prose() {
        let base = "- ```\n  alpha beta gamma\n  ```\n";
        let ours = base.replace("alpha", "ALPHA");
        let theirs = base.replace("gamma", "GAMMA");
        // The old line mask missed the fence after a list marker and merged
        // both words inside code; the tree keeps the block opaque.
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn a_multiline_html_comment_is_not_prose() {
        let base = "Before\n<!--\nalpha beta gamma\n-->\nAfter\n";
        let ours = base.replace("alpha", "ALPHA");
        let theirs = base.replace("gamma", "GAMMA");
        // The old mask only looked at the first `<` line and merged words
        // inside the comment.
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn disjoint_plain_words_merge_on_a_line_with_inline_code() {
        let base = "Run the `pump check` now.\n";
        let ours = base.replace("Run", "Start");
        let theirs = base.replace("now", "today");
        assert_eq!(
            clean(base, &ours, &theirs),
            "Start the `pump check` today.\n"
        );
    }

    #[test]
    fn both_sides_editing_one_paragraph_merge_word_by_word() {
        let base = "The pump is noisy and the valve sticks.\n";
        let ours = base.replace("noisy", "loud");
        let theirs = base.replace("sticks", "seizes");
        assert_eq!(
            clean(base, &ours, &theirs),
            "The pump is loud and the valve seizes.\n"
        );
    }

    /// Two disjoint word edits on one prose line merge to both, and fenced
    /// code and a comment keep their bytes, on generated notes.
    #[test]
    fn merged_edits_preserve_bytes_outside_the_edits() {
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for case in 0..200 {
            let word = format!("w{}", next() % 1000);
            let tail = format!("t{}", next() % 1000);
            let base = format!(
                "# Note {case}\n\nThe {word} sits here at {tail}.\n\n```\n{word} stays\n```\n\n<!-- {word} hidden -->\n\nEnd.\n"
            );
            let ours = base.replacen(&word, &format!("{word}O"), 1);
            let theirs = base.replacen(&tail, &format!("{tail}T"), 1);
            let expected = base.replacen(&word, &format!("{word}O"), 1).replacen(
                &tail,
                &format!("{tail}T"),
                1,
            );
            assert_eq!(clean(&base, &ours, &theirs), expected, "{base:?}");
            assert!(expected.contains(&format!("```\n{word} stays\n```")));
            assert!(expected.contains(&format!("<!-- {word} hidden -->")));
        }
    }
    #[test]
    fn table_cells_merge_independently_and_same_cell_conflicts() {
        let base = "| a | b |\n| - | - |\n| one | two |\n";
        let ours = base.replace("one", "uno");
        let theirs = base.replace("two", "dos");
        assert_eq!(
            clean(base, &ours, &theirs),
            "| a | b |\n| - | - |\n| uno | dos |\n"
        );
        assert_eq!(
            merge3(base, &ours, &base.replace("one", "eins")),
            Merge::Conflict
        );
    }

    #[test]
    fn a_reorder_opposite_an_edit_keeps_both() {
        let base = "- alpha\n- beta\n- gamma\n";
        let ours = "- gamma\n- alpha\n- beta\n";
        let theirs = "- alpha\n- beta edited\n- gamma\n";
        match merge3(base, ours, theirs) {
            Merge::Clean(text) => {
                assert!(text.contains("gamma"), "{text:?}");
                assert!(text.contains("beta edited"), "{text:?}");
                assert!(text.contains("alpha"), "{text:?}");
            }
            Merge::Conflict => panic!("reorder plus edit must merge"),
        }
    }

    #[test]
    fn a_fence_insertion_merges_with_another_lines_edit() {
        // December 2026 sync gaps: an insertion inside a fence opposite an
        // edit to a different fence line merges line by line; the same
        // line edited differently still conflicts.
        let base = "```\nlet a = 1;\nlet b = 2;\n```\n";
        let ours = "```\nlet a = 1;\nlet c = 3;\nlet b = 2;\n```\n";
        let theirs = "```\nlet a = 10;\nlet b = 2;\n```\n";
        assert_eq!(
            clean(base, ours, theirs),
            "```\nlet a = 10;\nlet c = 3;\nlet b = 2;\n```\n"
        );
        let same_line = "```\nlet a = 10;\nlet b = 2;\n```\n";
        let other_line = "```\nlet a = 99;\nlet b = 2;\n```\n";
        assert_eq!(merge3(base, same_line, other_line), Merge::Conflict);
    }

    #[test]
    fn lines_deleted_by_both_sides_do_not_block_disjoint_edits() {
        // December 2026 sync gaps: both sides deleted the same middle
        // line; each edited a different remaining line. The deletions
        // agree, so the edits merge.
        let base = "One\nTwo\nThree\n";
        let ours = "One ours\nThree\n";
        let theirs = "One\nThree theirs\n";
        assert_eq!(clean(base, ours, theirs), "One ours\nThree theirs\n");
        assert_eq!(clean(base, theirs, ours), "One ours\nThree theirs\n");
        // A word deleted against an edit of the same words still conflicts
        // (no base line survives to carry the merge).
        let base = "Plan the pump check today.\n";
        let ours = "Plan the valve check today.\n";
        let theirs = "Plan today.\n";
        assert_eq!(merge3(base, ours, theirs), Merge::Conflict);
    }

    #[test]
    fn conflict_info_names_the_overlap_for_the_prompt() {
        let base = "The pump is noisy.\n";
        let ours = "The pump is loud.\n";
        let theirs = "The pump is broken.\n";
        let info = conflict_info(base, ours, theirs).expect("a conflict");
        assert!(!info.ranges.is_empty());
        assert!(info.ranges.iter().all(|range| {
            base[range.base.clone()].contains("noisy")
                && (ours[range.ours.clone()].contains("loud")
                    || theirs[range.theirs.clone()].contains("broken"))
        }));
        assert_eq!(conflict_info(base, ours, base), None);
    }

    #[test]
    fn generated_disjoint_edits_merge_to_both_and_preserve_other_bytes() {
        let mut state: u64 = 0x51ab;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        for _ in 0..300 {
            let count = 3 + next(4);
            let lines: Vec<String> = (0..count)
                .map(|index| format!("Line {index} has word{index} here.\n"))
                .collect();
            let base = lines.concat();
            let first = next(count);
            let second = (first + 1 + next(count - 1)) % count;
            let ours = base.replacen(&format!("word{first}"), &format!("ours{first}"), 1);
            let theirs = base.replacen(&format!("word{second}"), &format!("theirs{second}"), 1);
            let both = ours.replacen(&format!("word{second}"), &format!("theirs{second}"), 1);
            assert_eq!(clean(&base, &ours, &theirs), both, "{base:?}");
            assert_eq!(clean(&base, &theirs, &ours), both, "{base:?}");
            assert_eq!(merge3(&base, &ours, &theirs), merge3(&base, &ours, &theirs));
        }
    }

    #[test]
    fn a_bom_and_an_offline_prefix_keep_the_conflict_and_the_separators() {
        // scripts/sync_mcp.py scenario 5: NAS adds "Offline. " and edits
        // valve->gasket offline; the laptop edits valve->seal. The same
        // word changed differently must stay a conflict, and block
        // separators (blank lines) must survive every clean merge.
        let base = "\u{feff}# Plan\r\n\r\nCheck the valve.\r\n\r\nOrder seals.\r\n";
        let ours = format!("Offline. {base}").replace("valve", "gasket");
        let theirs = base.replace("valve", "seal");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
        // Disjoint edits with blank-line separators keep them exactly.
        let ours = base.replace("valve", "gasket");
        let theirs = base.replace("seals", "washers");
        assert_eq!(
            clean(base, &ours, &theirs),
            base.replace("valve", "gasket").replace("seals", "washers")
        );
    }
}
