//! What a client reads before a job: the facts that are too long for a tool's
//! description, so that the list of tools stays short. The texts are the files
//! in `docs/ai-help` and the formula engine's own list; the app's assistant
//! gets the same ones when it loads a group of tools.

use schemars::JsonSchema;
use serde::Deserialize;

const WRITING: &str = include_str!("../../../docs/ai-help/writing.md");
const BASES: &str = include_str!("../../../docs/ai-help/bases.md");
const DIAGRAMS: &str = include_str!("../../../docs/ai-help/diagrams.md");
const DRAWINGS: &str = include_str!("../../../docs/ai-help/drawings.md");
const ARTIFACT_PAGE: &str = include_str!("../../../docs/ai-help/artifact-page.md");
const ARTIFACT_DATA: &str = include_str!("../../../docs/ai-help/artifact-data.md");
const HEARTH: &str = include_str!("../../../docs/ai-help/hearth.md");

/// What differs from the app's assistant, and why.
const ONLY_HERE: &str = "- This server cannot run a page or see what the app runs: the sandbox, the user's \
permissions and a card's last error are in the app's window and are never written to the vault. So never \
say a card or an artifact works. Ask the user to open it, or the app's own assistant to try it (it has \
try_card and reads the state in read_home), and to tell you the text the card shows when it stops.\n";

const NOT_DRAWN: &str = "- This server has no renderer (it is part of the app), so a diagram is not tried \
here; ask the user to look at it. The app's own assistant draws it before writing.\n";

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Topic {
    Writing,
    Formulas,
    Bases,
    Diagrams,
    Drawings,
    Artifacts,
    Hearth,
}

pub(crate) fn text(topic: Topic) -> String {
    match topic {
        Topic::Writing => WRITING.to_owned(),
        Topic::Formulas => pkm_core::sheet::formula_help(),
        Topic::Bases => BASES.to_owned(),
        Topic::Diagrams => format!("{DIAGRAMS}{NOT_DRAWN}"),
        Topic::Drawings => DRAWINGS.to_owned(),
        Topic::Artifacts => format!("{ARTIFACT_PAGE}{ARTIFACT_DATA}{ONLY_HERE}"),
        Topic::Hearth => {
            format!(
                "{HEARTH}- A card's page follows the rules of the topic artifacts.\n{ONLY_HERE}"
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A TypeScript module with one constant per text.
    fn module(texts: &[(&str, &str)]) -> String {
        let mut out = "// Written from docs/ai-help by a test in crates/pkm-mcp/src/help.rs, so that the\n// app's assistant and MCP clients read the same. Change the files there, then run\n// UPDATE_AI_HELP=1 cargo test -p pkm-mcp help\n".to_owned();
        for (name, text) in texts {
            let text = text.replace("\r\n", "\n");
            let text = text
                .trim_end()
                .replace('\\', "\\\\")
                .replace('`', "\\`")
                .replace("${", "\\${");
            out.push_str(&format!("export const {name} = `{text}`;\n"));
        }
        out
    }

    #[test]
    fn the_app_has_the_same_texts() {
        for (file, texts) in [
            (
                "ai-help-texts.ts",
                vec![
                    ("WRITING", WRITING),
                    ("BASES", BASES),
                    ("DIAGRAMS", DIAGRAMS),
                    ("DRAWINGS", DRAWINGS),
                    ("HEARTH", HEARTH),
                ],
            ),
            (
                "ai-artifact-texts.ts",
                vec![
                    ("ARTIFACT_PAGE", ARTIFACT_PAGE),
                    ("ARTIFACT_DATA", ARTIFACT_DATA),
                ],
            ),
        ] {
            let path = format!(
                "{}/../../packages/ui/src/{file}",
                env!("CARGO_MANIFEST_DIR")
            );
            let ours = module(&texts);
            if std::env::var_os("UPDATE_AI_HELP").is_some() {
                std::fs::write(&path, &ours).unwrap();
            }
            let kept = std::fs::read_to_string(&path)
                .unwrap()
                .replace("\r\n", "\n");
            assert_eq!(
                kept, ours,
                "run UPDATE_AI_HELP=1 cargo test -p pkm-mcp help"
            );
        }
    }

    #[test]
    fn a_topic_is_short_enough_to_read_before_a_job() {
        for topic in [
            Topic::Writing,
            Topic::Formulas,
            Topic::Bases,
            Topic::Diagrams,
            Topic::Drawings,
            Topic::Artifacts,
            Topic::Hearth,
        ] {
            let text = text(topic);
            assert!(
                (300..9_000).contains(&text.len()),
                "{topic:?}: {}",
                text.len()
            );
        }
        // The rule the first cards got wrong, with the pattern that works.
        let artifacts = text(Topic::Artifacts);
        for said in [
            "need the user's click",
            "button.addEventListener(\"click\"",
            "data-open-note",
            "In setTimeout or as a second action it is refused",
        ] {
            assert!(
                artifacts.to_lowercase().contains(&said.to_lowercase()),
                "{said}"
            );
        }
    }
}
