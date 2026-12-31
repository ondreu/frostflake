//! `AGENTS.md` at the vault's top: the user's rules for every AI that works
//! with the vault. The app's own chat, agents connected over MCP and any
//! other tool that knows the name read the same file, and each may add a rule
//! the user gave it. It is an ordinary note.
//!
//! `packages/ui/src/ai-rules.ts` does the same; `tests/fixtures/agent-rules.json`
//! pins both.

use crate::blocks::{Block, BlockKind, blocks, unclosed_fence};
use pkm_syntax::{parse, query::words};

pub const RULES_FILE: &str = "AGENTS.md";
/// Longest rule, in characters.
pub const MAX_RULE: usize = 500;
/// How much of the file a client is given, in characters.
pub const MAX_RULES: usize = 20_000;

const HEADING: &str = "Rules";
const START: &str = "# AGENTS.md\n\nRules for every AI that works with this vault: the chat in Frostflake, connected agents and other tools.\nOne rule on a line. An AI adds a rule here when you give it one that should last.\n\n## Rules\n";

/// One rule as a line of a list, or `None` when there is nothing in it or it is too long.
pub fn rule_line(rule: &str) -> Option<String> {
    let words = rule.split_whitespace().collect::<Vec<_>>().join(" ");
    let words = words
        .strip_prefix("- ")
        .or_else(|| words.strip_prefix("* "))
        .unwrap_or(&words);
    (!words.is_empty() && words != "-" && words.chars().count() <= MAX_RULE)
        .then(|| format!("- {words}"))
}

/// The file before its first rule.
pub fn new_rules_file(line: &str) -> String {
    format!("{START}\n{line}\n")
}

/// Without the empty lines and blanks at its end.
fn kept(text: &str) -> &str {
    text.trim_end_matches([' ', '\t', '\r', '\n'])
}

/// Where `line` goes in the file and what is written there: the end of the
/// part named Rules, or a new such part at the end. `None`: it is there.
pub fn add_rule(source: &str, line: &str) -> Option<(usize, String)> {
    let eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let blocks: Vec<Block> = blocks(source)
        .into_iter()
        .filter(|block| block.kind != BlockKind::Blank)
        .collect();
    let is_there = |block: &Block| {
        block.kind == BlockKind::ListItem
            && rule_line(&source[block.start..block.end])
                .is_some_and(|rule| rule.to_lowercase() == line.to_lowercase())
    };
    if blocks.iter().any(is_there) {
        return None;
    }
    let is_part = |block: &Block| block.kind == BlockKind::Heading && block.level <= 2;
    let tree = parse(source);
    let start = blocks.iter().position(|block| {
        is_part(block)
            && block.level == 2
            && words(source, &tree, block.content_start..block.content_end) == HEADING
    });
    let part = start.map(|start| {
        let rest = &blocks[start + 1..];
        &rest[..rest.iter().position(is_part).unwrap_or(rest.len())]
    });
    let last = part.map_or(blocks.last(), |part| {
        part.last().or(start.map(|start| &blocks[start]))
    });
    let end = last.map_or(kept(source).len(), |last| kept(&source[..last.end]).len());
    // A code block nobody closed would swallow what comes after it.
    let close = last
        .and_then(|last| unclosed_fence(source, last))
        .map_or(String::new(), |mark| format!("{eol}{mark}"));
    if start.is_none() {
        let gap = if end == 0 {
            String::new()
        } else {
            format!("{eol}{eol}")
        };
        return Some((end, format!("{close}{gap}## {HEADING}{eol}{eol}{line}")));
    }
    let in_list = last.is_some_and(|last| last.kind == BlockKind::ListItem && !last.ordered);
    let gap = if in_list { "" } else { eol };
    Some((end, format!("{close}{eol}{gap}{line}")))
}

/// What a client that starts to work with the vault is told.
pub fn rules_text(source: &str) -> Option<String> {
    let text = source.trim();
    if text.is_empty() {
        return None;
    }
    let cut: String = text.chars().take(MAX_RULES).collect();
    let more = if cut.len() < text.len() {
        "\n(The file goes on: read AGENTS.md for the rest.)"
    } else {
        ""
    };
    Some(format!("{cut}{more}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_go_where_the_shared_cases_say() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/agent-rules.json")).unwrap();
        for case in cases["add"].as_array().unwrap() {
            let source = case["source"].as_str().unwrap();
            let line = rule_line(case["rule"].as_str().unwrap()).unwrap();
            let after = add_rule(source, &line)
                .map(|(at, text)| format!("{}{text}{}", &source[..at], &source[at..]));
            assert_eq!(after.as_deref(), case["after"].as_str(), "{}", case["name"]);
        }
        assert_eq!(new_rules_file("- One"), cases["new"].as_str().unwrap());
        for bad in ["", "  ", "- ", &"x".repeat(501)] {
            assert_eq!(rule_line(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_very_long_file_is_cut_and_says_so() {
        assert_eq!(rules_text(" \n"), None);
        assert_eq!(rules_text("Be kind.\n").as_deref(), Some("Be kind."));
        let long = rules_text(&"ř".repeat(MAX_RULES + 1)).unwrap();
        assert!(long.contains("read AGENTS.md"));
    }
}
