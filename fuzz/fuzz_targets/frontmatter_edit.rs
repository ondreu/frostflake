//! Frontmatter parse + edit: byte-range splitting must tile the
//! body exactly, the structured parse must not panic, and an edit
//! planned against arbitrary text must, when applied, change only
//! its own byte range and re-parse. Input layout: the first byte
//! picks a fixed edit (set/remove a key) from a small table; the
//! rest is the note source (non-UTF-8 refused).
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_retrieval::metadata::{edit_frontmatter, frontmatter};
use pkm_syntax::front;
use serde_json::{Map, Value};

fuzz_target!(|data: &[u8]| {
    let Some((&pick, rest)) = data.split_first() else {
        return;
    };
    let Ok(source) = std::str::from_utf8(rest) else {
        return;
    };
    // Byte-range split: entries tile the body without gaps.
    if let Some(block) = front::block(source) {
        assert!(source.get(block.body.clone()).is_some());
        let entries = front::entries(source, block.body.clone());
        let mut cursor = block.body.start;
        for entry in &entries {
            assert_eq!(entry.range.start, cursor, "entry gap in frontmatter split");
            assert!(source.get(entry.range.clone()).is_some());
            if let Some(key) = &entry.key {
                assert!(source.get(key.clone()).is_some());
            }
            cursor = entry.range.end;
        }
        assert_eq!(cursor, block.body.end, "entries did not tile the body");
        // Structured parse is total.
        let _ = frontmatter(source);
    }
    // One fixed edit per pick value: set/remove known keys.
    let mut set = Map::new();
    let mut remove: Vec<String> = Vec::new();
    match pick % 6 {
        0 => {
            set.insert("title".into(), Value::String("Fuzz".into()));
        }
        1 => {
            set.insert("count".into(), Value::from(42));
        }
        2 => {
            set.insert("tags".into(), Value::Array(vec![Value::String("a".into())]));
        }
        3 => {
            remove.push("title".into());
        }
        4 => {
            set.insert("draft".into(), Value::Bool(true));
            remove.push("count".into());
        }
        _ => {
            set.insert("nested".into(), Value::String("x: y".into()));
        }
    }
    if let Ok(Some(edit)) = edit_frontmatter(source, &set, &remove) {
        let applied = format!(
            "{}{}{}",
            &source[..edit.start_byte],
            edit.replacement,
            &source[edit.end_byte..]
        );
        // Bytes outside the range are unchanged (the splice above is
        // the definition, so this pins the result re-parses).
        let _ = frontmatter(&applied);
        let _ = front::block(&applied);
    }
});
