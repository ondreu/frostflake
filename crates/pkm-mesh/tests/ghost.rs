//! A file that stood in the folder for a moment with a note's bytes, as a
//! save's temporary file once did, and was synced as a note and its rename.
use pkm_mesh::Replica;

const NOTE: &str = "Plan.md";
const GHOST: &str = "c699faab-376b-45aa-8da8-55fdd07bc20d";

fn meet(a: &mut Replica, b: &mut Replica) {
    let to_b = a.missing_for(&b.frontier());
    b.receive(&to_b).unwrap();
    let to_a = b.missing_for(&a.frontier());
    a.receive(&to_a).unwrap();
}

fn view(device: &Replica) -> String {
    String::from_utf8(device.view()[NOTE].clone()).unwrap()
}

fn next(text: &str, mark: &str, n: usize) -> Vec<u8> {
    let at = text.find(mark).unwrap();
    let end = text[at..].find('\n').map_or(text.len(), |end| at + end);
    format!("{} {mark}{n};{}", &text[..end], &text[end..]).into_bytes()
}

#[test]
fn the_note_keeps_every_line_written_on_both_devices_after_it() {
    let start = "# Plan\n\nOne:\n\nmiddle\n\nTwo:\n";
    let (mut a, mut b) = (Replica::new("a"), Replica::new("b"));
    a.write(NOTE, Some(start.into()));
    meet(&mut a, &mut b);
    let ghost = b.write_based(GHOST, Some(start.into()), &[]).unwrap();
    b.write_based(GHOST, None, &[ghost]);
    meet(&mut a, &mut b);
    for n in 0..12 {
        a.write(NOTE, Some(next(&view(&a), "One:", n)));
        b.write(NOTE, Some(next(&view(&b), "Two:", n)));
        meet(&mut a, &mut b);
    }
    let text = view(&a);
    assert_eq!(text, view(&b));
    assert!(a.pending_conflict(NOTE).is_none());
    for n in 0..12 {
        for mark in ["One:", "Two:"] {
            assert!(text.contains(&format!(" {mark}{n};")), "{mark}{n}\n{text}");
        }
    }
}
