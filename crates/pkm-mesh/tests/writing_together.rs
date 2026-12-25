//! Several people (or one, on several devices) writing in one note at once,
//! each in a place of their own, meeting whenever chance has it: nothing may
//! be lost, doubled, or shown as a conflict.

use pkm_mesh::Replica;

/// A small deterministic generator, so a failure names its seed.
struct Chance(u64);

impl Chance {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) as usize) % limit
    }
}

const NOTE: &str = "Plan.md";

fn shown(device: &Replica) -> String {
    String::from_utf8(device.view()[NOTE].clone()).unwrap()
}

fn meet(a: &mut Replica, b: &mut Replica) {
    let to_b = a.missing_for(&b.frontier());
    b.receive(&to_b).unwrap();
    let to_a = b.missing_for(&a.frontier());
    a.receive(&to_a).unwrap();
}

/// Each device writes `steps` words after its own mark in `note`.
fn write_together(seed: u64, note: &str, marks: &[&str], steps: usize) -> Result<(), String> {
    let mut chance = Chance(seed);
    let mut devices: Vec<Replica> = marks.iter().map(|mark| Replica::new(mark)).collect();
    devices[0].write(NOTE, Some(note.as_bytes().to_vec()));
    for other in 1..devices.len() {
        let (first, rest) = devices.split_at_mut(other);
        meet(&mut first[0], &mut rest[0]);
    }
    // Marks the note does not have yet are lines each device adds at its end.
    for (device, mark) in devices.iter_mut().zip(marks) {
        if !note.contains(mark) {
            let next = format!("{}- {mark}\n", shown(device));
            device.write(NOTE, Some(next.into_bytes()));
        }
    }
    let mut written = vec![0; marks.len()];
    while written.iter().any(|count| *count < steps) {
        let who = chance.below(marks.len());
        if chance.below(3) > 0 && written[who] < steps {
            let text = shown(&devices[who]);
            let word = format!(" {}{}", marks[who][..1].to_lowercase(), written[who]);
            // Behind the last word this device wrote, or its mark.
            let after = match written[who] {
                0 => marks[who].to_owned(),
                count => format!(" {}{}", marks[who][..1].to_lowercase(), count - 1),
            };
            let at = text
                .find(&after)
                .ok_or_else(|| format!("seed {seed}: {after:?} is gone from\n{text}"))?
                + after.len();
            let next = format!("{}{word}{}", &text[..at], &text[at..]);
            devices[who].write(NOTE, Some(next.into_bytes()));
            written[who] += 1;
        } else {
            let with = (who + 1 + chance.below(marks.len() - 1)) % marks.len();
            let (low, high) = (who.min(with), who.max(with));
            let (first, rest) = devices.split_at_mut(high);
            meet(&mut first[low], &mut rest[0]);
            for device in [&first[low], &rest[0]] {
                if let Some(record) = device.pending_conflict(NOTE) {
                    return Err(format!(
                        "seed {seed}: a conflict after {written:?}\nbase {:?}\nshown {:?}\nother {:?}",
                        record.base, record.shown, record.other
                    ));
                }
            }
        }
    }
    for _ in 0..2 {
        for other in 1..devices.len() {
            let (first, rest) = devices.split_at_mut(other);
            meet(&mut first[0], &mut rest[0]);
        }
    }
    let text = shown(&devices[0]);
    for device in &devices {
        if shown(device) != text {
            return Err(format!("seed {seed}: two devices show different notes"));
        }
    }
    let words: Vec<&str> = text.split_whitespace().collect();
    for mark in marks {
        for step in 0..steps {
            let word = format!("{}{step}", mark[..1].to_lowercase());
            let count = words.iter().filter(|found| **found == word).count();
            if count != 1 {
                return Err(format!(
                    "seed {seed}: {word} is there {count} times in\n{text}"
                ));
            }
        }
    }
    Ok(())
}

fn never_conflicts(note: &str, marks: &[&str]) {
    let failed: Vec<String> = (0..40)
        .filter_map(|seed| write_together(seed, note, marks, 25).err())
        .collect();
    assert!(
        failed.is_empty(),
        "{} of 40 runs: {}",
        failed.len(),
        failed[0]
    );
}

#[test]
fn in_paragraphs_of_their_own() {
    never_conflicts("# Plan\n\nAnna\n\nBen\n", &["Anna", "Ben"]);
}

#[test]
fn three_devices_in_paragraphs_of_their_own() {
    never_conflicts(
        "# Plan\n\nAnna\n\nBen\n\nCyril\n",
        &["Anna", "Ben", "Cyril"],
    );
}

#[test]
fn in_neighbouring_items_of_a_list() {
    never_conflicts(
        "# Plan\n\n- Anna\n- Ben\n- [ ] Cyril\n",
        &["Anna", "Ben", "Cyril"],
    );
}

#[test]
fn in_neighbouring_lines_of_a_paragraph() {
    never_conflicts("Anna\nBen\n", &["Anna", "Ben"]);
}

#[test]
fn in_two_sentences_of_a_paragraph() {
    never_conflicts(
        "So Anna said this, and then Ben said that.\n",
        &["Anna", "Ben"],
    );
}

#[test]
fn in_two_cells_of_a_table_row() {
    never_conflicts(
        "| one | two |\n| --- | --- |\n| Anna | Ben |\n",
        &["Anna", "Ben"],
    );
}

#[test]
fn in_the_first_lines_of_an_empty_note() {
    never_conflicts("", &["Anna", "Ben"]);
}

#[test]
fn in_new_lines_at_the_end_of_the_note() {
    never_conflicts("# Today\n\n- Breakfast\n", &["Anna", "Ben"]);
}

/// Both go on from the very same place, a few letters at a time.
#[test]
fn at_one_and_the_same_place() {
    const WORD: &str = "pump";
    let mut failed = Vec::new();
    for seed in 0..40 {
        let mut chance = Chance(seed);
        let [mut a, mut b] = ["a", "b"].map(Replica::new);
        a.write(NOTE, Some(b"# Plan\n\nWe write here.\n\nEnd.\n".to_vec()));
        meet(&mut a, &mut b);
        let whole = |who: usize| -> String {
            let names = ["a", "b"];
            (10..30)
                .map(|step| format!(" {}{step}{WORD}", names[who]))
                .collect()
        };
        let texts = [whole(0), whole(1)];
        let mut typed = [0, 0];
        let mut devices = [a, b];
        while typed[0] < texts[0].len() || typed[1] < texts[1].len() {
            let who = chance.below(2);
            if chance.below(3) > 0 && typed[who] < texts[who].len() {
                let note = shown(&devices[who]);
                // Behind the last word begun, wherever the merge has put it.
                let done = &texts[who][..typed[who]];
                let begun = done.rfind(' ').map_or(" here.", |at| &done[at..]);
                let Some((at, _)) = note
                    .match_indices(begun)
                    .find(|(at, _)| note[at + begun.len()..].starts_with([' ', '\n']))
                else {
                    failed.push(format!("seed {seed}: {begun:?} is gone from {note:?}"));
                    break;
                };
                let next = (typed[who] + 1 + chance.below(6)).min(texts[who].len());
                // A lone space at the end is not written: the editor trims it.
                let next = if texts[who][..next].ends_with(' ') {
                    next - 1
                } else {
                    next
                };
                let at = at + begun.len();
                let text = format!(
                    "{}{}{}",
                    &note[..at],
                    &texts[who][typed[who]..next],
                    &note[at..]
                );
                devices[who].write(NOTE, Some(text.into_bytes()));
                typed[who] = next;
            } else {
                let [a, b] = &mut devices;
                meet(a, b);
                if let Some(record) = a.pending_conflict(NOTE) {
                    failed.push(format!(
                        "seed {seed}: base {:?}\nshown {:?}\nother {:?}",
                        record.base, record.shown, record.other
                    ));
                    break;
                }
            }
        }
        let [a, b] = &mut devices;
        meet(a, b);
        let note = shown(a);
        assert_eq!(note, shown(b), "seed {seed}");
        if a.pending_conflict(NOTE).is_none() {
            for word in texts.iter().flat_map(|text| text.split_whitespace()) {
                if note
                    .split_whitespace()
                    .filter(|found| *found == word)
                    .count()
                    != 1
                    && typed
                        .iter()
                        .zip(&texts)
                        .all(|(done, text)| *done == text.len())
                {
                    failed.push(format!("seed {seed}: {word} in {note:?}"));
                }
            }
        }
    }
    assert!(
        failed.is_empty(),
        "{} failures: {:#?}",
        failed.len(),
        &failed[..failed.len().min(4)]
    );
}
