//! Moving tasks out of a note, the finished ones or a single one: pure
//! planners. A moved task goes with
//! everything indented under it, byte for byte; the only change is that a
//! task which stood indented loses that indent in its new place. What would
//! lose its context stays: a done task with an open task under it, and a done
//! step under a task that is still open.

use pkm_core::blocks::{Block, BlockKind, blocks};

use crate::metadata::{self, Task};

/// What moving the done tasks of one note takes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MoveDone {
    /// Byte ranges of the note to remove, sorted and apart.
    pub removals: Vec<(usize, usize)>,
    /// The removed lines, ready for the end of another note.
    pub text: String,
    /// Done tasks among the removed lines.
    pub moved: usize,
    /// Done tasks that stay, because of an open task above or below them.
    pub kept: usize,
}

fn finished(task: &Task) -> bool {
    task.state == "done" || task.state == "cancelled"
}

fn columns(line: &str) -> usize {
    let mut columns = 0;
    for byte in line.bytes() {
        match byte {
            b' ' => columns += 1,
            b'\t' => columns += 4 - columns % 4,
            _ => break,
        }
    }
    columns
}

/// The first byte of a unit's first line (a byte order mark is not part of it).
fn line_start(source: &str, at: usize) -> usize {
    if at == 0 && source.starts_with('\u{feff}') {
        3
    } else {
        at
    }
}

/// The index after the last unit that belongs under the list item at `at`.
fn subtree_end(source: &str, units: &[Block], at: usize, indent: usize) -> usize {
    let mut end = at + 1;
    for (index, unit) in units.iter().enumerate().skip(at + 1) {
        if unit.kind == BlockKind::Blank {
            continue;
        }
        if columns(&source[unit.start..unit.end]) <= indent {
            break;
        }
        end = index + 1;
    }
    end
}

/// Plans taking the done tasks out of `source`. `filter` is the tag that makes
/// a checkbox a task (`None` or empty: every checkbox).
pub fn plan_move_done(source: &str, filter: Option<&str>) -> MoveDone {
    let units = blocks(source);
    let every = metadata::tasks(source);
    let wanted: Vec<usize> =
        metadata::tasks_filtered(source, filter.filter(|filter| !filter.is_empty()))
            .into_iter()
            .filter(|task| task.state == "done")
            .map(|task| line_start(source, task.start_byte))
            .collect();
    let mut plan = MoveDone::default();
    // The list items above the one looked at: their indent, and whether they
    // are a task that is still open.
    let mut above: Vec<(usize, bool)> = Vec::new();
    let mut index = 0;
    while index < units.len() {
        let unit = &units[index];
        if unit.kind != BlockKind::ListItem {
            if unit.kind != BlockKind::Blank && columns(&source[unit.start..unit.end]) == 0 {
                above.clear();
            }
            index += 1;
            continue;
        }
        let start = line_start(source, unit.start);
        let indent = columns(&source[start..unit.end]);
        while above.last().is_some_and(|(column, _)| *column >= indent) {
            above.pop();
        }
        let own = every
            .iter()
            .find(|task| line_start(source, task.start_byte) == start);
        let under_open = above.iter().any(|(_, open)| *open);
        above.push((indent, own.is_some_and(|task| !finished(task))));
        if !wanted.contains(&start) {
            index += 1;
            continue;
        }
        let end = subtree_end(source, &units, index, indent);
        let stop = units[end - 1].end;
        let inside = |task: &&Task| {
            let at = line_start(source, task.start_byte);
            at >= start && at < stop
        };
        let open_below = every.iter().filter(inside).any(|task| !finished(task));
        if under_open || open_below {
            plan.kept += 1;
            index += 1;
            continue;
        }
        plan.moved += wanted
            .iter()
            .filter(|at| **at >= start && **at < stop)
            .count();
        plan.text.push_str(&outdented(&source[start..stop]));
        match plan.removals.last_mut() {
            Some(last) if last.1 == start => last.1 = stop,
            _ => plan.removals.push((start, stop)),
        }
        index = end;
    }
    plan
}

/// Taking one task to another place: the same note or another one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MoveOne {
    /// The bytes of the source to remove.
    pub removal: (usize, usize),
    /// Where the lines go in the target (the source itself when there is no
    /// other note), and the text to insert there.
    pub at: usize,
    pub text: String,
    /// The tasks that go: the one asked for and those under it.
    pub moved: usize,
}

/// Plans moving the task whose line starts at `start`, with everything under
/// it, to the end of `target` or to the end of what stands under `heading`.
/// Without a `target` it moves inside its own note. A plan that would not
/// leave exactly the same tasks in the two notes together is refused.
pub fn plan_move_one(
    source: &str,
    start: usize,
    target: Option<&str>,
    heading: Option<&str>,
) -> Result<MoveOne, &'static str> {
    let units = blocks(source);
    let start = line_start(source, start);
    let index = units
        .iter()
        .position(|unit| {
            unit.kind == BlockKind::ListItem && line_start(source, unit.start) == start
        })
        .filter(|_| {
            metadata::tasks(source)
                .iter()
                .any(|task| line_start(source, task.start_byte) == start)
        })
        .ok_or("task_not_a_list_line")?;
    let indent = columns(&source[start..units[index].end]);
    let end = subtree_end(source, &units, index, indent);
    let stop = units[end - 1].end;
    let lines = outdented(&source[start..stop]);
    let into = target.unwrap_or(source);
    let place = match heading {
        Some(name) => under_heading(into, name).ok_or("heading_not_found")?,
        None => into.len(),
    };
    if target.is_none() && place > start && place < stop {
        return Err("task_already_there");
    }
    let (_, mut text) = append_moved(&into[..place], &lines);
    if into.contains("\r\n") && !text.contains("\r\n") {
        text = text.replace('\n', "\r\n");
    }
    let plan = MoveOne {
        removal: (start, stop),
        at: place,
        text,
        moved: metadata::tasks(&lines).len(),
    };
    let (left, filled) = applied(source, target, &plan);
    if target.is_none() && filled == source {
        return Err("task_already_there");
    }
    // Code left open at the end of a note, for one, would swallow the line.
    let mut before = marks(source);
    let mut after = marks(&filled);
    if let Some(target) = target {
        before.extend(marks(target));
        after.extend(marks(&left));
    }
    before.sort();
    after.sort();
    if before != after {
        return Err("task_place_unfit");
    }
    Ok(plan)
}

/// The source without the task, and the text that has it.
fn applied(source: &str, target: Option<&str>, plan: &MoveOne) -> (String, String) {
    let (start, stop) = plan.removal;
    let without = format!("{}{}", &source[..start], &source[stop..]);
    if let Some(target) = target {
        let filled = format!("{}{}{}", &target[..plan.at], plan.text, &target[plan.at..]);
        return (without, filled);
    }
    let filled = if plan.at <= start {
        [
            &source[..plan.at],
            &plan.text,
            &source[plan.at..start],
            &source[stop..],
        ]
        .concat()
    } else {
        [
            &source[..start],
            &source[stop..plan.at],
            &plan.text,
            &source[plan.at..],
        ]
        .concat()
    };
    (String::new(), filled)
}

/// Every task of a text as its state and words, to count what a move keeps.
fn marks(source: &str) -> Vec<(String, String)> {
    metadata::tasks(source)
        .into_iter()
        .map(|task| (task.state, task.text))
        .collect()
}

/// The end of what stands directly under a heading, before the next one.
fn under_heading(source: &str, name: &str) -> Option<usize> {
    let wanted = name.trim().trim_start_matches('#').trim().to_lowercase();
    let headings = pkm_syntax::Parsed::new(source).headings();
    let at = headings
        .iter()
        .position(|heading| heading.text.trim().to_lowercase() == wanted)?;
    let from = headings[at].range.start;
    let next = headings
        .get(at + 1)
        .map_or(source.len(), |heading| heading.range.start);
    blocks(source)
        .iter()
        .filter(|unit| unit.end > from && unit.start < next && unit.kind != BlockKind::Blank)
        .map(|unit| unit.end)
        .next_back()
}

/// Lines without the indent of the first of them.
fn outdented(lines: &str) -> String {
    let prefix: String = lines
        .chars()
        .take_while(|c| *c == ' ' || *c == '\t')
        .collect();
    let mut text: String = lines
        .split_inclusive('\n')
        .map(|line| line.strip_prefix(prefix.as_str()).unwrap_or(line))
        .collect();
    if !text.ends_with('\n') {
        text.push('\n');
    }
    text
}

/// Where the moved lines go at the end of `archive`, in its line endings:
/// the byte to insert at and the text to insert.
pub fn append_moved(archive: &str, moved: &str) -> (usize, String) {
    let crlf = if archive.is_empty() {
        moved.contains("\r\n")
    } else {
        archive.contains("\r\n")
    };
    let unix = moved.replace("\r\n", "\n");
    let text = if crlf {
        unix.replace('\n', "\r\n")
    } else {
        unix
    };
    let eol = if crlf { "\r\n" } else { "\n" };
    let lead = if archive.is_empty() || archive == "\u{feff}" || archive.ends_with('\n') {
        ""
    } else {
        eol
    };
    (archive.len(), format!("{lead}{text}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn left(source: &str, plan: &MoveDone) -> String {
        let mut out = source.to_owned();
        for (start, end) in plan.removals.iter().rev() {
            out.replace_range(*start..*end, "");
        }
        out
    }

    #[test]
    fn done_tasks_go_with_what_is_under_them() {
        let source = "# Plan\n\n- [x] Book\n  the hut\n  - [x] pay\n  - note\n- [ ] Wax\n\nEnd\n";
        let plan = plan_move_done(source, None);
        assert_eq!(plan.text, "- [x] Book\n  the hut\n  - [x] pay\n  - note\n");
        assert_eq!((plan.moved, plan.kept), (2, 0));
        assert_eq!(left(source, &plan), "# Plan\n\n- [ ] Wax\n\nEnd\n");
    }

    #[test]
    fn a_task_with_open_work_around_it_stays() {
        let source = "- [x] A\n  - [ ] B\n- [ ] C\n  - [x] D\n- [x] E\n";
        let plan = plan_move_done(source, None);
        assert_eq!(plan.text, "- [x] E\n");
        assert_eq!((plan.moved, plan.kept), (1, 2));
        assert_eq!(
            left(source, &plan),
            "- [x] A\n  - [ ] B\n- [ ] C\n  - [x] D\n"
        );
    }

    #[test]
    fn the_filter_bom_crlf_and_indent_are_respected() {
        let source = "\u{feff}- [x] one #task\r\n- [x] shopping\r\n- list\r\n\t- [x] two #task\r\n";
        let plan = plan_move_done(source, Some("#task"));
        assert_eq!(plan.text, "- [x] one #task\r\n- [x] two #task\r\n");
        assert_eq!(left(source, &plan), "\u{feff}- [x] shopping\r\n- list\r\n");
        assert_eq!(
            append_moved("Old", &plan.text),
            (3, "\n- [x] one #task\n- [x] two #task\n".into())
        );
        assert_eq!(append_moved("", &plan.text), (0, plan.text.clone()));
        assert_eq!(
            append_moved("a\r\n", "- [x] b\n"),
            (3, "- [x] b\r\n".into())
        );
    }

    /// The two notes after the move; the second is empty for a move in place.
    fn moved(
        source: &str,
        task: &str,
        target: Option<&str>,
        heading: Option<&str>,
    ) -> (String, String) {
        let start = source.find(task).unwrap();
        let start = source[..start].rfind('\n').map_or(0, |at| at + 1);
        applied(
            source,
            target,
            &plan_move_one(source, start, target, heading).unwrap(),
        )
    }

    #[test]
    fn one_task_goes_with_its_sub_items_and_everything_else_stays() {
        let boat = "# Boat\n\n- [ ] Sand hull #task\n  80 grit\n\n  - [x] buy paper\n\t- deep\n- [ ] Paint\n\nEnd";
        let (left, filled) = moved(boat, "Sand", Some("# House\n\n- [ ] Roof"), None);
        assert_eq!(left, "# Boat\n\n- [ ] Paint\n\nEnd");
        assert_eq!(
            filled,
            "# House\n\n- [ ] Roof\n- [ ] Sand hull #task\n  80 grit\n\n  - [x] buy paper\n\t- deep\n"
        );
        // A nested one loses the indent of its old parent, and takes the line endings of its new note.
        let (left, filled) = moved(
            "\u{feff}- [ ] A\n    - [ ] B\n        - [ ] C\n- [ ] D\n",
            "B",
            Some("x\r\n"),
            None,
        );
        assert_eq!(left, "\u{feff}- [ ] A\n- [ ] D\n");
        assert_eq!(filled, "x\r\n- [ ] B\r\n    - [ ] C\r\n");
        let (left, _) = moved("\u{feff}- [ ] A\n", "A", Some(""), None);
        assert_eq!(left, "\u{feff}");
    }

    #[test]
    fn a_heading_names_the_place_also_in_the_same_note() {
        let note = "## Now\n- [ ] A\n  - [ ] a\n\n## Later\n\nText\n\n## Done\n";
        let (_, filled) = moved(note, "A", None, Some("later"));
        assert_eq!(
            filled,
            "## Now\n\n## Later\n\nText\n- [ ] A\n  - [ ] a\n\n## Done\n"
        );
        let (_, back) = moved(&filled, "A", None, Some("Now"));
        assert_eq!(
            back,
            "## Now\n- [ ] A\n  - [ ] a\n\n## Later\n\nText\n\n## Done\n"
        );
        let (_, filled) = moved(note, "A", Some("# P\r\n## Done"), Some("Done"));
        assert_eq!(filled, "# P\r\n## Done\r\n- [ ] A\r\n  - [ ] a\r\n");
        assert_eq!(
            plan_move_one(note, 7, None, Some("Never")),
            Err("heading_not_found")
        );
        assert_eq!(
            plan_move_one("- [ ] A\n", 0, None, None),
            Err("task_already_there")
        );
    }

    #[test]
    fn a_place_that_would_swallow_the_task_is_refused() {
        assert_eq!(
            plan_move_one("- [ ] A\n", 0, Some("```\ncode"), None),
            Err("task_place_unfit")
        );
        assert_eq!(
            plan_move_one("> - [ ] A\n", 0, Some(""), None),
            Err("task_not_a_list_line")
        );
        assert_eq!(
            plan_move_one("text\n", 0, Some(""), None),
            Err("task_not_a_list_line")
        );
    }

    #[test]
    fn code_that_looks_like_a_task_stays() {
        let source = "```\n- [x] not a task\n```\n> - [x] quoted\n";
        assert_eq!(plan_move_done(source, None), MoveDone::default());
    }

    #[test]
    fn a_deeply_indented_task_counts_what_moves_with_it() {
        let source = "- [ ] a #task\n    - [ ] b #task\n        - [ ] c #task\n";
        let start = source.find("    - [ ] b").unwrap();
        let plan = plan_move_one(source, start, Some("# Other\n"), None).unwrap();
        assert_eq!(plan.moved, 2);
    }
}
