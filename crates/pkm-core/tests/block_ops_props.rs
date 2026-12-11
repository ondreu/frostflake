//! Random sequences of block-handle operations (T8): after each operation
//! the note still parses (units tile it) and every unit the operation did
//! not touch keeps its bytes.

use pkm_core::blocks::{BlockKind, blocks, unit_hash};
use pkm_core::blocks_edit::{
    BlockId, BlockKindTarget, MoveTarget, plan_block_delete, plan_block_duplicate, plan_block_move,
    plan_block_transform,
};
use pkm_core::transaction::{apply_patches, plan_transaction};
use proptest::prelude::*;

const PIECES: &[&str] = &[
    "Alpha **bold** paragraph.\n\n",
    "## Heading two\n\n",
    "- bullet one\n- bullet two\n\n",
    "- [ ] a task\n- [x] done task\n\n",
    "> quoted **text**\n\n",
    "```\ncode line\n```\n\n",
    "1. first\n2. second\n\n",
    "Plain text here.\n\n",
];

fn apply_steps(source: &str, steps: &[pkm_core::transaction::Step]) -> Option<String> {
    let patches = plan_transaction(source, steps).ok()?;
    apply_patches(source, &patches).ok()
}

/// Units' bytes of a source, keyed by (hash, occurrence index).
fn unit_bytes(source: &str) -> Vec<(String, String)> {
    blocks(source)
        .iter()
        .filter(|u| u.kind != BlockKind::Blank)
        .map(|u| (unit_hash(source, u), source[u.start..u.end].to_owned()))
        .collect()
}

fn tiles(source: &str) -> bool {
    let units = blocks(source);
    let mut at = 0;
    for unit in &units {
        if unit.start != at || unit.end <= unit.start {
            return false;
        }
        at = unit.end;
    }
    at == source.len()
}

fn op_pick<'a>(ops: &'a [usize], index: usize) -> usize {
    ops[index % ops.len()]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 600, max_shrink_iters: 128, ..ProptestConfig::default() })]

    #[test]
    fn random_block_operations_keep_the_note_well_formed(
        pieces in proptest::collection::vec(prop::sample::select(PIECES.to_vec()), 2..7),
        ops in proptest::collection::vec(any::<usize>(), 1..6),
        picks in proptest::collection::vec(any::<usize>(), 1..6),
        crlf in any::<bool>(),
    ) {
        let mut source = pieces.concat();
        if crlf {
            source = source.replace('\n', "\r\n");
        }
        for (step_index, op) in ops.iter().enumerate() {
            let units: Vec<_> = blocks(&source)
                .into_iter()
                .filter(|u| !matches!(u.kind, BlockKind::Blank | BlockKind::Frontmatter | BlockKind::Bom))
                .collect();
            prop_assume!(!units.is_empty());
            let pick = picks[step_index % picks.len()];
            let unit = &units[pick % units.len()];
            let id = BlockId::of(&source, unit);
            let before = unit_bytes(&source);
            let result = match op % 5 {
                0 => {
                    let dest = units[(pick / 3 + 1) % units.len()].clone();
                    let target = if dest.start == unit.start {
                        MoveTarget::End
                    } else {
                        MoveTarget::Before(BlockId::of(&source, &dest))
                    };
                    plan_block_move(&source, &[id], &target)
                }
                1 => plan_block_duplicate(&source, &[id]),
                2 => plan_block_delete(&source, &[id]),
                3 => {
                    let kinds = [
                        BlockKindTarget::Paragraph,
                        BlockKindTarget::BulletList,
                        BlockKindTarget::NumberedList,
                        BlockKindTarget::Task,
                        BlockKindTarget::Quote,
                        BlockKindTarget::Heading(3),
                        BlockKindTarget::CodeFence,
                    ];
                    plan_block_transform(&source, &id, kinds[pick % kinds.len()])
                }
                _ => plan_block_move(&source, &[id], &MoveTarget::End),
            };
            let steps = match result {
                Ok(steps) => steps,
                Err(_) => continue,
            };
            let edited = match apply_steps(&source, &steps) {
                Some(edited) => edited,
                None => continue,
            };
            prop_assert!(tiles(&edited), "note no longer tiles after op {op} on {source:?} -> {edited:?}");
            // Every untouched unit's bytes appear unchanged.
            let touched: std::collections::HashSet<String> = steps.iter().map(|s| s.unit_hash.clone()).collect();
            for (hash, bytes) in &before {
                if touched.contains(hash) || bytes.trim().is_empty() {
                    continue;
                }
                prop_assert!(
                    edited.contains(bytes.as_str()),
                    "untouched unit bytes vanished: {bytes:?} (op {op}) in {edited:?}"
                );
            }
            source = edited;
            let _ = op_pick(&ops, step_index);
        }
    }
}
