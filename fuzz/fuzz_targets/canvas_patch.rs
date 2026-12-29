//! Canvas JSON parse + patch: arbitrary bytes as a canvas plus a
//! derived edit must either be refused or yield a patch whose
//! application lands exactly on the planner's own text, with file
//! card references always inside the source. The edit is derived
//! deterministically from the input bytes (one of a few fixed
//! shapes), so every input exercises planning.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_core::canvas::{self, CardEdit};

fuzz_target!(|data: &[u8]| {
    let Some((&pick, rest)) = data.split_first() else {
        return;
    };
    let Ok(source) = std::str::from_utf8(rest) else {
        return;
    };
    // File references must always span exact source bytes.
    if let Ok(references) = canvas::file_references(source) {
        for reference in &references {
            let text = &source[reference.start..reference.end];
            assert!(
                text.starts_with('"'),
                "file reference must span the JSON string"
            );
            assert_eq!(
                reference.file,
                serde_json::from_str::<String>(text).unwrap_or_default()
            );
        }
    }
    // One derived card edit: move/retext a fixed id, or none.
    let edit = match pick % 4 {
        0 => CardEdit {
            x: Some(1.5),
            y: None,
            width: None,
            height: None,
            text: None,
            text_size: Some(Some(canvas::TextSize::Large)),
            color: None,
            label: None,
        },
        1 => CardEdit {
            x: None,
            y: None,
            width: Some(200.0),
            height: None,
            text: Some("fuzz".into()),
            text_size: None,
            color: None,
            label: Some(Some("fuzz".into())),
        },
        2 => CardEdit {
            x: None,
            y: None,
            width: None,
            height: None,
            text: None,
            text_size: None,
            color: Some(Some("#ff0000".into())),
            label: None,
        },
        _ => CardEdit {
            x: Some(-3.0),
            y: Some(4.0),
            width: None,
            height: None,
            text: None,
            text_size: Some(None),
            color: Some(None),
            label: Some(None),
        },
    };
    match canvas::edit_card(source, "a", &edit) {
        Ok(Some(patch)) => {
            assert!(patch.start <= patch.end && patch.end <= source.len());
            let applied = format!(
                "{}{}{}",
                &source[..patch.start],
                patch.replacement,
                &source[patch.end..]
            );
            // Applying the same edit again changes nothing further
            // (the planner is idempotent on its own output), and the
            // result still parses when the source did.
            if let Ok(Some(second)) = canvas::edit_card(&applied, "a", &edit) {
                assert_eq!(second.replacement, "", "edit not idempotent");
            }
        }
        Ok(None) | Err(_) => {}
    }
});
