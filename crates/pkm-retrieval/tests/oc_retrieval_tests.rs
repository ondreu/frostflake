//! Focused tests for public helpers in pkm-retrieval that had no direct
//! integration test: link path joining, text folding/stemming edges,
//! tag matching combination, search-criteria validation, and vector codec
//! boundary values.

use pkm_retrieval::links::{folder, join};
use pkm_retrieval::metadata::{TagMatch, tags_pass};
use pkm_retrieval::search::{SearchCriteria, SearchError};
use pkm_retrieval::vector_codec::{decode_header, encode_header, record_size};
use pkm_retrieval::{fold, stem, tokens};

#[test]
fn link_folder_and_join_resolve_dot_segments_and_refuse_escapes() {
    assert_eq!(folder("a/b.md"), "a");
    assert_eq!(folder("Note.md"), "");
    assert_eq!(folder(""), "");
    assert_eq!(folder("a/"), "a");
    assert_eq!(folder("/Note.md"), "");

    assert_eq!(join("a/b", "c.md").as_deref(), Some("a/b/c.md"));
    assert_eq!(join("a/b", "../c.md").as_deref(), Some("a/c.md"));
    assert_eq!(join("a/b", "../../c.md").as_deref(), Some("c.md"));
    assert_eq!(join("a/b", "../../../c.md"), None);
    assert_eq!(join("", "../c.md"), None);
    assert_eq!(join("a", "/abs.md").as_deref(), Some("abs.md"));
    assert_eq!(join("a/b", "./c.md").as_deref(), Some("a/b/c.md"));
    assert_eq!(join("a/b", "x/./y/../z.md").as_deref(), Some("a/b/x/z.md"));
    assert_eq!(join("a/b", "").as_deref(), Some("a/b"));
    assert_eq!(join("", "").as_deref(), Some(""));
}

#[test]
fn fold_and_stem_handle_unicode_and_short_words() {
    assert_eq!(fold(""), "");
    assert_eq!(fold("CAFÉ"), "cafe");
    assert_eq!(fold("Straße"), "strasse");
    assert_eq!(fold("ẞ"), "ss");
    assert_eq!(fold("Cafe\u{301}"), "cafe");
    assert_eq!(fold("ﬀ"), "ff");
    // İ lowercases to i + combining dot above; fold strips the mark.
    assert_eq!(fold("İ"), "i");

    assert_eq!(stem(""), "");
    assert_eq!(stem("a"), "a");
    assert_eq!(stem("ies"), "ies");
    assert_eq!(stem("flies"), "fly");
    assert_eq!(stem("classes"), "class");
    assert_eq!(stem("glass"), "glass");
    assert_eq!(stem("running"), "runn");
    assert_eq!(stem("heated"), "heat");
    assert_eq!(stem("house"), "hous");
    assert_eq!(tokens(""), Vec::<String>::new());
    assert_eq!(tokens("the and of"), Vec::<String>::new());
    assert_eq!(tokens("Unit-42 ready"), ["unit-42", "ready"]);
}

#[test]
fn tags_pass_requires_every_filter() {
    let tags = vec!["project/alpha".to_string(), "area/home".to_string()];
    assert!(tags_pass(&tags, &["project".into()], TagMatch::Descendants));
    assert!(tags_pass(
        &tags,
        &["project".into(), "area".into()],
        TagMatch::Descendants
    ));
    assert!(!tags_pass(
        &tags,
        &["project".into(), "missing".into()],
        TagMatch::Descendants
    ));
    assert!(!tags_pass(&tags, &["project".into()], TagMatch::Exact));
    assert!(tags_pass(&tags, &["project/alpha".into()], TagMatch::Exact));
    // No filters passes vacuously; no tags fails a real filter.
    assert!(tags_pass(&tags, &[], TagMatch::Descendants));
    assert!(!tags_pass(&[], &["project".into()], TagMatch::Descendants));
}

#[test]
fn search_criteria_validate_dates_shape_and_order() {
    let ok = SearchCriteria {
        updated_from: Some("2026-01-01".into()),
        updated_to: Some("2026-01-01".into()),
        ..Default::default()
    };
    assert_eq!(ok.validate(), Ok(()));
    for bad in [
        SearchCriteria {
            updated_from: Some("2026-1-01".into()),
            ..Default::default()
        },
        SearchCriteria {
            updated_from: Some("2026/01/01".into()),
            ..Default::default()
        },
        SearchCriteria {
            created_to: Some("2026-01-0x".into()),
            ..Default::default()
        },
        SearchCriteria {
            updated_from: Some("2026-02-01".into()),
            updated_to: Some("2026-01-01".into()),
            ..Default::default()
        },
        SearchCriteria {
            created_from: Some("2026-02-01".into()),
            created_to: Some("2026-01-31".into()),
            ..Default::default()
        },
    ] {
        assert_eq!(bad.validate(), Err(SearchError::InvalidCriteria), "{bad:?}");
    }
    assert_eq!(SearchCriteria::default().validate(), Ok(()));
}

#[test]
fn vector_codec_boundaries_reject_zero_dim_and_truncation() {
    assert_eq!(record_size(0), 24);
    assert_eq!(record_size(3), 27);
    // Zero dimension header is damaged on decode (resealed CRC not needed:
    // encode_header writes a valid CRC, decode rejects dim==0).
    let zero = encode_header("model", 0, 1);
    assert_eq!(
        decode_header(&zero, "model"),
        Err(pkm_retrieval::vector_codec::HeaderError::Damaged)
    );
    let good = encode_header("model", 4, 1);
    assert!(decode_header(&good, "model").is_ok());
    assert_eq!(
        decode_header(&good, "other"),
        Err(pkm_retrieval::vector_codec::HeaderError::OtherModel)
    );
    // Truncated by one byte: length check fails before CRC.
    let truncated = &good[..good.len() - 1];
    assert_eq!(
        decode_header(truncated, "model"),
        Err(pkm_retrieval::vector_codec::HeaderError::Damaged)
    );
    assert_eq!(
        decode_header(b"", "model"),
        Err(pkm_retrieval::vector_codec::HeaderError::Damaged)
    );
    assert_eq!(
        decode_header(b"PKMVEC\0\0xxxx", "model"),
        Err(pkm_retrieval::vector_codec::HeaderError::Damaged)
    );
}
