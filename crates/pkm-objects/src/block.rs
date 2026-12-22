//! Line edits of a template's `frostflake:` block. Comments, order and fields
//! this version does not know stay byte for byte.

use yaml_rust2::{Yaml, YamlLoader};

use crate::{frontmatter_block, line_spans, schema::entry_key, schema::inline_comment, yaml_key};

const UNSUPPORTED: &str = "unsupported_frontmatter_layout";

struct Line {
    start: usize,
    end: usize,
    indent: usize,
    /// Blank lines and comments belong to no entry of their own.
    quiet: bool,
}

fn read(inner: &str) -> Result<Yaml, &'static str> {
    let documents = YamlLoader::load_from_str(inner).map_err(|_| "invalid_frontmatter")?;
    match documents.into_iter().next() {
        None | Some(Yaml::Null) => Ok(Yaml::Hash(Default::default())),
        Some(root @ Yaml::Hash(_)) => Ok(root),
        Some(_) => Err("invalid_frontmatter"),
    }
}

/// The parsed frontmatter without one block value; an emptied map counts as absent.
fn others(mut root: Yaml, section: Option<&str>, key: &str) -> Yaml {
    fn drop_at(yaml: &mut Yaml, path: &[&str]) {
        let (Yaml::Hash(map), Some((first, rest))) = (yaml, path.split_first()) else {
            return;
        };
        let name = Yaml::String((*first).to_owned());
        if rest.is_empty() {
            map.remove(&name);
            return;
        }
        let Some(child) = map.get_mut(&name) else {
            return;
        };
        drop_at(child, rest);
        if child.is_null() || child.as_hash().is_some_and(|child| child.is_empty()) {
            map.remove(&name);
        }
    }
    match section {
        Some(section) => drop_at(&mut root, &["frostflake", section, key]),
        None => drop_at(&mut root, &["frostflake", key]),
    }
    root
}

/// Lines `from..` that belong to an entry indented by `parent`.
fn children(lines: &[Line], from: usize, parent: usize) -> usize {
    let mut end = from;
    for (index, line) in lines.iter().enumerate().skip(from) {
        if line.quiet {
            continue;
        }
        if line.indent <= parent {
            break;
        }
        end = index + 1;
    }
    end
}

fn find(
    inner: &str,
    lines: &[Line],
    range: std::ops::Range<usize>,
    indent: usize,
    key: &str,
) -> Option<usize> {
    range.into_iter().find(|&index| {
        let line = &lines[index];
        !line.quiet
            && line.indent == indent
            && entry_key(&inner[line.start + indent..line.end]).is_some_and(|(name, _)| name == key)
    })
}

/// Whether the entry on this line opens a nested block (`key:` and nothing else).
fn opens(inner: &str, line: &Line) -> bool {
    let text = inner[line.start..line.end].trim_end();
    let text = inline_comment(text).map_or(text, |comment| &text[..text.len() - comment.len()]);
    text.trim_end().ends_with(':')
}

/// Sets (`Some`, inline YAML) or removes (`None`) `frostflake.<section>.<key>`,
/// or `frostflake.<key>` without a section.
pub(crate) fn set(
    source: &str,
    section: Option<&str>,
    key: &str,
    value: Option<&str>,
) -> Result<String, &'static str> {
    let (bom, _, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let eol = if source[bom..].starts_with("---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let before = read(inner)?;
    let current = match section {
        Some(section) => &before["frostflake"][section][key],
        None => &before["frostflake"][key],
    };
    let wanted = value.map(read_value).transpose()?;
    if match &wanted {
        Some(wanted) => current == wanted,
        None => current.is_badvalue(),
    } {
        return Ok(source.to_owned());
    }

    let lines: Vec<Line> = line_spans(inner)
        .into_iter()
        .map(|(start, end)| {
            let text = &inner[start..end];
            let indent = text.len() - text.trim_start_matches(' ').len();
            let rest = text.trim();
            Line {
                start,
                end,
                indent,
                quiet: rest.is_empty() || rest.starts_with('#'),
            }
        })
        .collect();
    let mut edit: (usize, usize, String) = (inner.len(), inner.len(), String::new());
    let entry = |indent: usize| {
        value.map_or_else(String::new, |value| {
            format!("{}{}: {value}", " ".repeat(indent), yaml_key(key))
        })
    };
    match find(inner, &lines, 0..lines.len(), 0, "frostflake") {
        None => {
            edit.2 = format!("frostflake:{eol}");
            if let Some(section) = section {
                edit.2
                    .push_str(&format!("  {section}:{eol}{}{eol}", entry(4)));
            } else {
                edit.2.push_str(&format!("{}{eol}", entry(2)));
            }
        }
        Some(root) => {
            if !opens(inner, &lines[root]) {
                return Err(UNSUPPORTED);
            }
            let end = children(&lines, root + 1, 0);
            let first = |from: usize, end: usize, fallback: usize| {
                lines[from..end]
                    .iter()
                    .find(|line| !line.quiet)
                    .map_or(fallback, |line| line.indent)
            };
            let indent = first(root + 1, end, 2);
            let (mut from, mut to, mut depth) = (root + 1, end, indent);
            let mut header = None;
            let mut missing = String::new();
            if let Some(section) = section {
                match find(inner, &lines, from..to, indent, section) {
                    Some(at) => {
                        if !opens(inner, &lines[at]) {
                            return Err(UNSUPPORTED);
                        }
                        from = at + 1;
                        to = children(&lines, at + 1, indent);
                        depth = first(from, to, indent + 2);
                        header = Some(at);
                    }
                    None => {
                        missing = format!("{}{section}:{eol}", " ".repeat(indent));
                        depth = indent + 2;
                        from = to;
                    }
                }
            }
            match find(inner, &lines, from..to, depth, key) {
                Some(at) => {
                    let after = children(&lines, at + 1, depth);
                    let line = inner[lines[at].start..lines[at].end].trim_end();
                    let comment = inline_comment(line);
                    let own_line = |comment: &str| format!("{}{comment}{eol}", " ".repeat(depth));
                    let text = match (value, comment) {
                        (Some(_), Some(comment)) => format!("{} {comment}{eol}", entry(depth)),
                        (Some(_), None) => format!("{}{eol}", entry(depth)),
                        (None, Some(comment)) => own_line(comment),
                        (None, None) => String::new(),
                    };
                    // The last entry takes its empty section header along.
                    let alone = value.is_none()
                        && comment.is_none()
                        && header.is_some_and(|at| {
                            let text = inner[lines[at].start..lines[at].end].trim_end();
                            inline_comment(text).is_none()
                        })
                        && at == from
                        && after == to;
                    let start = match header {
                        Some(header) if alone => lines[header].start,
                        _ => lines[at].start,
                    };
                    let end = lines[at + 1..after]
                        .last()
                        .map_or(lines[at].end, |line| line.end);
                    edit = (start, end, text);
                }
                None => {
                    let at = if to == 0 { 0 } else { lines[to - 1].end };
                    edit = (at, at, format!("{missing}{}{eol}", entry(depth)));
                }
            }
        }
    }
    let mut next = inner.to_owned();
    next.replace_range(edit.0..edit.1, &edit.2);
    let after = read(&next)?;
    let written = match section {
        Some(section) => &after["frostflake"][section][key],
        None => &after["frostflake"][key],
    };
    let landed = match &wanted {
        Some(wanted) => written == wanted,
        None => written.is_badvalue(),
    };
    if !landed || others(before.clone(), section, key) != others(after.clone(), section, key) {
        return Err(UNSUPPORTED);
    }
    let offset = inner.as_ptr() as usize - source.as_ptr() as usize;
    Ok(format!(
        "{}{next}{}",
        &source[..offset],
        &source[offset + inner.len()..]
    ))
}

fn read_value(value: &str) -> Result<Yaml, &'static str> {
    let root = YamlLoader::load_from_str(&format!("v: {value}")).map_err(|_| "invalid_value")?;
    root.into_iter()
        .next()
        .map(|root| root["v"].clone())
        .ok_or("invalid_value")
}

/// The source without its whole `frostflake:` block.
pub(crate) fn without(source: &str) -> Result<String, &'static str> {
    let (_, _, inner) = frontmatter_block(source).ok_or("missing_frontmatter")?;
    let mut next = String::with_capacity(inner.len());
    let mut inside = false;
    for (start, end) in line_spans(inner) {
        let line = &inner[start..end];
        inside = entry_key(line).is_some_and(|(key, _)| key == "frostflake")
            || (inside && line.starts_with([' ', '\t']));
        if !inside {
            next.push_str(line);
        }
    }
    if !read(&next)?["frostflake"].is_badvalue() {
        return Err(UNSUPPORTED);
    }
    let offset = inner.as_ptr() as usize - source.as_ptr() as usize;
    Ok(format!(
        "{}{next}{}",
        &source[..offset],
        &source[offset + inner.len()..]
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "\u{feff}---\r\ntype: Book\r\nfrostflake:\r\n  plural: Books # shelf\r\n  # a remark\r\n  future: {a: 1}\r\n  links:\r\n    author: Person\r\nauthor:\r\n---\r\nbody\r\n";

    #[test]
    fn values_are_set_and_removed_without_touching_the_rest() {
        let with = set(SOURCE, Some("choices"), "status", Some("[a, b]")).unwrap();
        assert_eq!(
            with,
            SOURCE.replace(
                "    author: Person\r\n",
                "    author: Person\r\n  choices:\r\n    status: [a, b]\r\n"
            )
        );
        assert_eq!(set(&with, Some("choices"), "status", None).unwrap(), SOURCE);
        assert_eq!(
            set(SOURCE, None, "plural", Some("Tomes")).unwrap(),
            SOURCE.replace("Books # shelf", "Tomes # shelf")
        );
        assert_eq!(
            set(SOURCE, Some("links"), "author", None).unwrap(),
            SOURCE.replace("  links:\r\n    author: Person\r\n", "")
        );
        assert_eq!(set(SOURCE, Some("stars"), "x", None).unwrap(), SOURCE);
    }

    #[test]
    fn a_block_in_another_layout_is_refused_not_rewritten() {
        let flow = "---\ntype: Book\nfrostflake: {plural: Books}\n---\n";
        assert_eq!(set(flow, None, "icon", Some("book")), Err(UNSUPPORTED));
        let list = "---\ntype: Book\nfrostflake:\n  choices:\n    status:\n      - a\n      - b\nx: 1\n---\n";
        assert_eq!(
            set(list, Some("choices"), "status", Some("[c]")).unwrap(),
            "---\ntype: Book\nfrostflake:\n  choices:\n    status: [c]\nx: 1\n---\n"
        );
    }

    #[test]
    fn a_missing_block_is_added_and_a_whole_block_removed() {
        let plain = "---\ntype: Book\nx: 1\n---\n";
        assert_eq!(
            set(plain, Some("stars"), "x", Some("5")).unwrap(),
            "---\ntype: Book\nx: 1\nfrostflake:\n  stars:\n    x: 5\n---\n"
        );
        assert_eq!(
            without(SOURCE).unwrap(),
            "\u{feff}---\r\ntype: Book\r\nauthor:\r\n---\r\nbody\r\n"
        );
    }
}
