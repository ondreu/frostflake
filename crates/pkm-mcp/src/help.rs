//! What a client reads before a job: the facts that are too long for a tool's
//! description, so that the list of tools stays short. The app's assistant
//! gets the same texts when it loads a group of tools.

use schemars::JsonSchema;
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Topic {
    Formulas,
}

pub(crate) fn text(topic: Topic) -> String {
    match topic {
        Topic::Formulas => pkm_core::sheet::formula_help(),
    }
}
