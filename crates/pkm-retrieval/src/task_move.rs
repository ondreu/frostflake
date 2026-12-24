//! Moving finished tasks out of a note: a pure planner. A done task goes with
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
        let prefix: String = source[start..stop]
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .collect();
        for line in source[start..stop].split_inclusive('\n') {
            plan.text
                .push_str(line.strip_prefix(prefix.as_str()).unwrap_or(line));
        }
        if !plan.text.ends_with('\n') {
            plan.text.push('\n');
        }
        match plan.removals.last_mut() {
            Some(last) if last.1 == start => last.1 = stop,
            _ => plan.removals.push((start, stop)),
        }
        index = end;
    }
    plan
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

    #[test]
    fn code_that_looks_like_a_task_stays() {
        let source = "```\n- [x] not a task\n```\n> - [x] quoted\n";
        assert_eq!(plan_move_done(source, None), MoveDone::default());
    }
}
