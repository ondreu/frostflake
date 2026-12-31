//! A property under another name, written where it is used: as the key in a
//! note, and in a base in every place that reads it. Only the name's own bytes
//! change. The result is read back and compared; a text that cannot be
//! written this way is left alone and said so.

use serde_json::Value;
use yaml_rust2::{
    Event, Yaml, YamlLoader,
    parser::{MarkedEventReceiver, Parser},
    scanner::{Marker, TScalarStyle},
};

use crate::{
    frontmatter_block, line_spans, offset_in,
    schema::{ByteSplice, RESERVED, read_mapping, starts_entry},
};

/// Whether a property can be called this. Wider than the names of a type's
/// own properties: a vault that was made elsewhere has `Due date` and `Termín`.
pub fn usable_name(name: &str) -> bool {
    let mut characters = name.chars();
    name.trim() == name
        && name.len() <= 200
        && characters
            .next()
            .is_some_and(|first| first.is_alphanumeric() || first == '_')
        && characters.all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | ' '))
}

/// A name as YAML: bare, as a person would write it, unless it would then read
/// as something else (`2027`, `yes`).
fn bare(name: &str) -> String {
    let reads = YamlLoader::load_from_str(name)
        .is_ok_and(|read| matches!(read.as_slice(), [Yaml::String(text)] if text == name));
    let ambiguous = matches!(
        name.to_ascii_lowercase().as_str(),
        "yes" | "no" | "on" | "off" | "y" | "n"
    );
    if reads && !ambiguous && usable_name(name.strip_prefix("note.").unwrap_or(name)) {
        name.to_owned()
    } else {
        // A JSON string is a double-quoted YAML one.
        Value::from(name).to_string()
    }
}

/// The key of a frontmatter line, quoted or not, and how many bytes it takes.
fn written_key(line: &str) -> Option<(String, usize)> {
    if !starts_entry(line) {
        return None;
    }
    let width = if line.starts_with(['"', '\'']) {
        crate::schema::quoted_end(line)?
    } else {
        let mut colons = line.match_indices(':');
        let ends = |at: usize| line[at + 1..].starts_with([' ', '\t', '\r', '\n']);
        let at = colons.find(|(at, _)| at + 1 == line.len() || ends(*at))?.0;
        line[..at].trim_end().len()
    };
    line[width..].trim_start().starts_with(':').then_some(())?;
    let read = YamlLoader::load_from_str(&line[..width]).ok()?;
    match read.first()? {
        Yaml::String(key) => Some((key.clone(), width)),
        _ => None,
    }
}

/// The edit that gives the property of a note another name. `None` when the
/// note does not have it.
pub fn rename_in_note(
    source: &str,
    key: &str,
    to: &str,
) -> Result<Option<ByteSplice>, &'static str> {
    let Some((_, _, inner)) = frontmatter_block(source) else {
        return Ok(None);
    };
    let mut expected = read_mapping(inner)?;
    let Some(value) = expected.remove(&Yaml::String(key.to_owned())) else {
        return Ok(None);
    };
    if expected
        .insert(Yaml::String(to.to_owned()), value)
        .is_some()
    {
        return Err("property_exists");
    }
    let found: Vec<_> = line_spans(inner)
        .into_iter()
        .filter_map(|(start, end)| Some((start, written_key(&inner[start..end])?)))
        .filter(|(_, (name, _))| name == key)
        .map(|(start, (_, width))| start..start + width)
        .collect();
    let [place] = found.as_slice() else {
        return Err("unsupported_frontmatter_layout");
    };
    let replacement = bare(to);
    let mut next = inner.to_owned();
    next.replace_range(place.clone(), &replacement);
    let read = read_mapping(&next)?;
    if read.len() != expected.len()
        || read
            .iter()
            .any(|(key, value)| expected.get(key) != Some(value))
    {
        return Err("unsupported_frontmatter_layout");
    }
    let offset = offset_in(source, inner);
    Ok(Some(ByteSplice {
        start_byte: offset + place.start,
        end_byte: offset + place.end,
        replacement,
    }))
}

/// How far a new name goes in the expressions of a base.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Reach {
    /// `this.status`: the note the base stands in has the new name too.
    pub this: bool,
    /// `other.file.properties.status`: every note has it.
    pub others: bool,
    /// The label the base has for the property was for the old name.
    pub label: bool,
}

/// What a scalar of a base is.
#[derive(Clone, Copy, PartialEq)]
enum Part {
    /// The name of a property: `status` or `note.status`.
    Name,
    /// Only `note.status`: a setting this app does not know.
    FullName,
    /// What a base calls the property named last.
    Label,
    Expression,
    Other,
}

struct Scalar {
    text: String,
    style: TScalarStyle,
    at: usize,
    part: Part,
}

#[derive(Default)]
struct Reader {
    /// Each open list or mapping by the key it stands under; a mapping also
    /// has the key whose value comes next.
    open: Vec<(Option<String>, bool)>,
    path: Vec<String>,
    scalars: Vec<Scalar>,
    documents: usize,
    aliases: bool,
}

impl Reader {
    fn part(&self, is_key: bool) -> Part {
        let path: Vec<&str> = self.path.iter().map(String::as_str).collect();
        match (path.as_slice(), is_key) {
            (["properties"] | ["views", "", "summaries" | "columnSize"], true) => Part::Name,
            (_, true) => Part::Other,
            (["properties", _, "displayName"], _) => Part::Label,
            (["filters", ..] | ["formulas", _] | ["views", "", "filters", ..], _) => {
                Part::Expression
            }
            (
                ["views", "", "order", ""]
                | ["views", "", "sort", "", "property" | "column"]
                | ["views", "", "groupBy" | "image"]
                | ["views", "", "groupBy", "property"]
                | [
                    "views",
                    "",
                    "frostflake" | "plainva",
                    "groupBy" | "dateField" | "endField" | "coverImage",
                ],
                _,
            ) => Part::Name,
            (["views", "", "name"], _) => Part::Other,
            (["views", ..], _) => Part::FullName,
            _ => Part::Other,
        }
    }

    /// A value was read: the next scalar of a mapping is a key again.
    fn done(&mut self) {
        if let Some((key, true)) = self.open.last_mut()
            && key.take().is_some()
        {
            self.path.pop();
        }
    }
}

impl MarkedEventReceiver for Reader {
    fn on_event(&mut self, event: Event, mark: Marker) {
        match event {
            Event::DocumentStart => self.documents += 1,
            Event::Alias(_) => {
                self.aliases = true;
                self.done();
            }
            Event::Scalar(text, style, ..) => {
                let is_key = matches!(self.open.last(), Some((None, true)));
                let part = self.part(is_key);
                if is_key {
                    self.path.push(text.clone());
                    if let Some((key, _)) = self.open.last_mut() {
                        *key = Some(text.clone());
                    }
                } else {
                    self.done();
                }
                self.scalars.push(Scalar {
                    text,
                    style,
                    at: mark.index(),
                    part,
                });
            }
            Event::SequenceStart(..) => {
                self.path.push(String::new());
                self.open.push((None, false));
            }
            Event::SequenceEnd => {
                self.path.pop();
                self.open.pop();
                self.done();
            }
            Event::MappingStart(..) => self.open.push((None, true)),
            Event::MappingEnd => {
                self.open.pop();
                self.done();
            }
            _ => {}
        }
    }
}

fn read(source: &str) -> Option<Reader> {
    let mut reader = Reader::default();
    Parser::new_from_str(source).load(&mut reader, true).ok()?;
    (reader.documents <= 1 && !reader.aliases).then_some(reader)
}

/// The text of a base with every use of the property under its new name:
/// columns, filters, sorting, grouping, summaries, widths, labels and formulas
/// of every view. `None` when a use cannot be written, so nobody takes half of
/// it; the same text when there is none.
pub fn rename_in_base(source: &str, key: &str, to: &str, reach: Reach) -> Option<String> {
    let bom = source.len() - source.trim_start_matches('\u{feff}').len();
    let body = &source[bom..];
    let scalars = read(body)?.scalars;
    // The parser counts characters.
    let places: Vec<usize> = body.char_indices().map(|(at, _)| at).collect();
    let mut edits = Vec::new();
    let mut expected = Vec::with_capacity(scalars.len());
    let mut labelled = false;
    for Scalar {
        text,
        style,
        at,
        part,
    } in scalars
    {
        if part == Part::Name {
            labelled = text.strip_prefix("note.").unwrap_or(&text) == key;
        }
        let next = match part {
            Part::Label if labelled && reach.label => to.to_owned(),
            Part::Name if text == key => to.to_owned(),
            Part::Name | Part::FullName if text.strip_prefix("note.") == Some(key) => {
                format!("note.{to}")
            }
            Part::Expression => rename_in_expression(&text, key, to, reach),
            _ => text.clone(),
        };
        if next != text {
            let at = *places.get(at)?;
            let rest = &body[at..];
            let (end, written) = match style {
                TScalarStyle::Plain => {
                    rest.starts_with(text.as_str()).then_some(())?;
                    let written = if part != Part::Expression {
                        bare(&next)
                    } else if next.contains("[\"") && !text.contains("[\"") {
                        // Between brackets a bare `[` or `,` would end it.
                        format!("'{}'", next.replace('\'', "''"))
                    } else {
                        next.clone()
                    };
                    (text.len(), written)
                }
                TScalarStyle::SingleQuoted => (
                    crate::schema::quoted_end(rest)?,
                    format!("'{}'", next.replace('\'', "''")),
                ),
                TScalarStyle::DoubleQuoted => (
                    crate::schema::quoted_end(rest)?,
                    serde_json::to_string(&next).ok()?,
                ),
                // The place is that of the first word, past the indentation.
                TScalarStyle::Literal | TScalarStyle::Folded => {
                    let depth = |text: &str| text.len() - text.trim_start_matches(' ').len();
                    let inner = at - body[..at].rfind('\n').map_or(0, |end| end + 1);
                    let end = rest
                        .split_inclusive('\n')
                        .enumerate()
                        .take_while(|(line, text)| {
                            *line == 0 || text.trim().is_empty() || depth(text) >= inner
                        })
                        .map(|(_, text)| text.len())
                        .sum();
                    (end, rename_in_expression(&rest[..end], key, to, reach))
                }
            };
            edits.push((bom + at, bom + at + end, written));
        }
        expected.push(next);
    }
    let mut next = source.to_owned();
    for (start, end, written) in edits.into_iter().rev() {
        next.replace_range(start..end, &written);
    }
    // Two settings for one name would be a file nothing reads.
    YamlLoader::load_from_str(&next[bom..]).ok()?;
    let read = read(&next[bom..])?.scalars;
    (read.len() == expected.len()
        && read
            .iter()
            .zip(&expected)
            .all(|(read, wanted)| read.text == *wanted))
    .then_some(next)
}

#[derive(Clone, Copy, PartialEq)]
enum Token {
    Name,
    Text,
    Space,
    Other,
}

fn tokens(text: &str) -> Vec<(Token, &str)> {
    let word = |c: char| c.is_alphanumeric() || c == '_';
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let (token, length) = if matches!(first, '"' | '\'') {
            let mut escaped = false;
            let end = rest.char_indices().skip(1).find(|&(_, c)| {
                let closes = c == first && !escaped;
                escaped = c == '\\' && !escaped;
                closes
            });
            (Token::Text, end.map_or(rest.len(), |(at, _)| at + 1))
        } else if word(first) {
            (Token::Name, rest.find(|c| !word(c)).unwrap_or(rest.len()))
        } else if first.is_whitespace() {
            let end = rest.find(|c: char| !c.is_whitespace());
            (Token::Space, end.unwrap_or(rest.len()))
        } else {
            (Token::Other, first.len_utf8())
        };
        out.push((token, &rest[..length]));
        rest = &rest[length..];
    }
    out
}

/// Whether a quoted text of an expression says `key`.
fn says(quoted: &str, key: &str) -> bool {
    quoted.len() >= 2 && quoted[1..quoted.len() - 1] == *key
}

/// The property under its new name in a filter or formula: `key`, `note.key`,
/// `note["key"]`, `file.properties.key` and `file.hasProperty("key")`.
fn rename_in_expression(text: &str, key: &str, to: &str, reach: Reach) -> String {
    let all = tokens(text);
    // What an expression means does not depend on its spaces.
    let seen: Vec<usize> = (0..all.len())
        .filter(|at| all[*at].0 != Token::Space)
        .collect();
    let at = |place: usize| seen.get(place).map(|at| all[*at]);
    let is = |place: usize, wanted: &str| at(place).is_some_and(|(_, text)| text == wanted);
    let before = |place: usize, back: usize, wanted: &str| {
        place.checked_sub(back).is_some_and(|at| is(at, wanted))
    };
    let word = to
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c.is_alphabetic())
        && !to.starts_with(|c: char| c.is_numeric())
        && !RESERVED.contains(&to);
    let quoted = serde_json::to_string(to).expect("a string serializes");
    let mut out: Vec<String> = all.iter().map(|(_, text)| (*text).to_owned()).collect();
    for place in 0..seen.len() {
        let Some((token, own)) = at(place) else {
            continue;
        };
        // Whose properties `X.key` or `X["key"]` at this place is about.
        let owned = |object: usize| -> bool {
            let bare_word = |object: usize| !before(object, 1, ".");
            if is(object, "note") {
                bare_word(object) || (reach.this && before(object, 2, "this"))
            } else if is(object, "this") {
                reach.this && bare_word(object)
            } else if is(object, "properties") && before(object, 1, ".") {
                match object.checked_sub(2) {
                    Some(file) if is(file, "file") && bare_word(file) => true,
                    Some(file) if is(file, "file") && before(file, 2, "this") => reach.this,
                    _ => reach.others,
                }
            } else {
                false
            }
        };
        match token {
            Token::Name if own == key && !is(place + 1, "(") => {
                if before(place, 1, ".") {
                    if place >= 2 && owned(place - 2) {
                        if word {
                            to.clone_into(&mut out[seen[place]]);
                        } else {
                            out[seen[place - 1]] = String::new();
                            out[seen[place]] = format!("[{quoted}]");
                        }
                    }
                } else if !RESERVED.contains(&key)
                    && !(is(place + 1, ":") && (before(place, 1, "{") || before(place, 1, ",")))
                {
                    out[seen[place]] = if word {
                        to.to_owned()
                    } else {
                        format!("note[{quoted}]")
                    };
                }
            }
            Token::Text if says(own, key) => {
                let member = before(place, 1, "[") && place >= 2 && owned(place - 2);
                // Every name `hasProperty` asks for.
                let mut start = place;
                while start > 0
                    && at(start - 1)
                        .is_some_and(|(token, text)| token == Token::Text || text == ",")
                {
                    start -= 1;
                }
                let asked = before(start, 1, "(")
                    && before(start, 2, "hasProperty")
                    && before(start, 3, ".")
                    && start.checked_sub(4).is_some_and(|file| {
                        let bare_file = is(file, "file") && !before(file, 1, ".");
                        let of_this = is(file, "file") && before(file, 2, "this");
                        bare_file || (of_this && reach.this) || reach.others
                    });
                if member || asked {
                    let mark = &own[..1];
                    out[seen[place]] = format!("{mark}{to}{mark}");
                }
            }
            _ => {}
        }
    }
    out.concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(source: &str, key: &str, to: &str) -> Result<Option<String>, &'static str> {
        Ok(rename_in_note(source, key, to)?.map(|splice| {
            let mut text = source.to_owned();
            text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
            text
        }))
    }

    #[test]
    fn a_note_keeps_every_byte_but_the_name() {
        let source = "\u{feff}---\r\nDue date:  2027-01-02 # soon\r\n\"Termín\": x\r\nnest:\r\n  Due date: no\r\n---\r\nDue date: text\r\n";
        assert_eq!(
            note(source, "Due date", "Lhůta").unwrap().unwrap(),
            source.replacen("Due date", "Lhůta", 1)
        );
        assert_eq!(
            note(source, "Termín", "when").unwrap().unwrap(),
            source.replace("\"Termín\"", "when")
        );
        assert_eq!(note(source, "missing", "when"), Ok(None));
        assert_eq!(note("no: frontmatter\n", "no", "yes"), Ok(None));
        assert_eq!(note(source, "Termín", "Due date"), Err("property_exists"));
        // Written in one line, a name cannot be told apart safely.
        assert!(note("---\n{a: 1, b: 2}\n---\n", "a", "c").is_err());
        // A line of a longer text is no property.
        let block = "---\nwords: |\n  a\nstatus: 1\n---\n";
        assert_eq!(
            note(block, "status", "a").unwrap().unwrap(),
            block.replace("status", "a")
        );
    }

    const BASE: &str = r#"# status: mine
filters:
  and:
    - status != "status"   # status
    - 'note.status == "it''s"'
    - or: [status, "note[\"status\"] == 1", 'file.hasProperty("status")']
formulas:
  status: status + note["status"].length
  long: |
    if(status == "Done",
      "status", other.status)
summaries:
  status: values.length
properties:
  note.status:
    displayName: status
  due: { displayName: Due }
views:
  - type: table
    name: status
    filters: file.properties.status != this.status
    groupBy: { property: note.status, direction: DESC }
    order: [file.name, status, formula.status, "note.status", č]
    sort:
      - property: status
        direction: ASC
    summaries: { status: Filled }
    columnSize:
      note.status: 120
    plugin: { at: note.status, word: status }
  - type: kanban
    name: Board
    groupBy: status
    image: note.status
    frostflake:
      dateField: status
"#;

    #[test]
    fn a_base_follows_wherever_it_reads_the_property() {
        let wanted = r#"# status: mine
filters:
  and:
    - stav != "status"   # status
    - 'note.stav == "it''s"'
    - or: [stav, "note[\"stav\"] == 1", 'file.hasProperty("stav")']
formulas:
  status: stav + note["stav"].length
  long: |
    if(stav == "Done",
      "status", other.status)
summaries:
  status: values.length
properties:
  note.stav:
    displayName: status
  due: { displayName: Due }
views:
  - type: table
    name: status
    filters: file.properties.stav != this.status
    groupBy: { property: note.stav, direction: DESC }
    order: [file.name, stav, formula.status, "note.stav", č]
    sort:
      - property: stav
        direction: ASC
    summaries: { stav: Filled }
    columnSize:
      note.stav: 120
    plugin: { at: note.stav, word: status }
  - type: kanban
    name: Board
    groupBy: stav
    image: note.stav
    frostflake:
      dateField: stav
"#;
        let made = rename_in_base(BASE, "status", "stav", Reach::default()).unwrap();
        assert_eq!(made, wanted);
        for source in [
            format!("\u{feff}{BASE}"),
            format!("č: ž\n{BASE}").replace('\n', "\r\n"),
        ] {
            let there = rename_in_base(&source, "status", "stav", Reach::default()).unwrap();
            assert_ne!(there, source);
            let back = rename_in_base(&there, "stav", "status", Reach::default()).unwrap();
            assert_eq!(back, source);
        }
    }

    #[test]
    fn a_name_that_is_no_word_is_written_so_that_it_reads() {
        let made = rename_in_base(BASE, "status", "Due date", Reach::default()).unwrap();
        assert!(made.contains("- 'note[\"Due date\"] != \"status\"'   # status"));
        assert!(made.contains("    if(note[\"Due date\"] == \"Done\","));
        assert!(
            made.contains("order: [file.name, Due date, formula.status, \"note.Due date\", č]")
        );
        let back = rename_in_base(&made, "Due date", "status", Reach::default()).unwrap();
        assert!(!back.contains("Due date"));
        assert_eq!(bare("2027"), "\"2027\"");
        assert_eq!(bare("Termín"), "Termín");
    }

    #[test]
    fn this_and_other_notes_follow_only_when_they_changed_too() {
        let base = "filters: a.file.properties.k == this.k && this.note.k == this.file.properties[\"k\"] && k.k\n";
        assert_eq!(
            rename_in_base(base, "k", "z", Reach::default()).unwrap(),
            base.replace("k.k", "z.k")
        );
        let all = Reach {
            this: true,
            others: true,
            label: false,
        };
        assert_eq!(
            rename_in_base(base, "k", "z", all).unwrap(),
            "filters: a.file.properties.z == this.z && this.note.z == this.file.properties[\"z\"] && z.k\n"
        );
    }

    #[test]
    fn blanks_after_the_first_line_do_not_move_the_edit() {
        let note = "\u{feff}--- \t\r\nk: 1\r\n--- \r\nText\r\n";
        let edit = rename_in_note(note, "k", "z").unwrap().unwrap();
        assert_eq!(&note[edit.start_byte..edit.end_byte], "k");
    }

    #[test]
    fn a_base_that_cannot_be_written_is_not_half_written() {
        for base in [
            "properties:\n  k: { displayName: A }\n  z: { displayName: B }\n",
            "views:\n  - &a { type: table, order: [k] }\n  - *a\n",
            "filters: [\n",
        ] {
            assert_eq!(rename_in_base(base, "k", "z", Reach::default()), None);
        }
        // Nothing to do is no failure.
        assert_eq!(
            rename_in_base("Other.base", "k", "z", Reach::default()).as_deref(),
            Some("Other.base")
        );
        assert_eq!(
            rename_in_base("", "k", "z", Reach::default()).as_deref(),
            Some("")
        );
    }
}
