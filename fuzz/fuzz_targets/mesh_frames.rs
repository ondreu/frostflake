//! Mesh announcement / session frames: the `Reader` decoders behind
//! `parse_hello`, `parse_ops` and `parse_history`, plus the store
//! record reader. Any bytes in, no panic out; a frame that parses
//! must re-encode and parse again identically.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_mesh::session::{parse_hello, parse_history, parse_ops};
use pkm_mesh::store;

fuzz_target!(|data: &[u8]| {
    if let Some(h) = parse_hello(data) {
        let encoded = pkm_mesh::session::hello(&h);
        let again = parse_hello(&encoded).expect("own hello encoding must re-parse");
        assert_eq!(again.create, h.create);
        assert_eq!(again.merge, h.merge);
        assert_eq!(again.key, h.key);
        assert_eq!(again.challenge, h.challenge);
    }
    // ops/history need a re-encode closure over the parsed tuple.
    if let Some((have, ops)) = parse_ops(data) {
        let encoded = pkm_mesh::session::ops_message(have.as_ref(), &ops);
        let (have2, ops2) = parse_ops(&encoded).expect("own ops encoding must re-parse");
        assert_eq!(have2, have);
        assert_eq!(ops2.len(), ops.len());
    }
    if let Some((frontier, entries)) = parse_history(data) {
        let encoded = pkm_mesh::session::history_message(frontier.as_ref(), &entries);
        let (f2, e2) = parse_history(&encoded).expect("own history encoding must re-parse");
        assert_eq!(f2, frontier);
        assert_eq!(e2.len(), entries.len());
    }
    // Store records: read must stop at a damaged record, never panic,
    // and the kept prefix must itself re-read to the same records.
    let (records, kept) = store::read(data);
    assert!(kept <= data.len());
    if kept > 0 {
        let (again, kept2) = store::read(&data[..kept]);
        assert_eq!(kept2, kept);
        assert_eq!(again.len(), records.len());
        for record in &records {
            let framed = store::frame(record);
            let (one, used) = store::read(&framed);
            assert_eq!(used, framed.len());
            assert_eq!(one.len(), 1);
        }
    }
});
