//! Pure task rules shared by the native and web cores: the vault's global
//! filter and the one-line append that adds a task without rewriting any
//! other byte of the note.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The vault's task-filter setting file.
pub const TASKS_SETTINGS_PATH: &str = ".frostflake/tasks.json";
/// The filter of a vault without that setting.
pub const DEFAULT_GLOBAL_FILTER: &str = "#task";

/// The vault's task settings: the internal mark that makes a checkbox a
/// task, and what a vault coming from the Tasks plugin may bring along.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct TaskSettings {
    #[serde(default = "default_filter")]
    pub filter: String,
    /// Statuses besides the four every vault has.
    #[serde(default)]
    pub statuses: Vec<CustomStatus>,
    /// Named query instructions for `preset <name>`.
    #[serde(default)]
    pub presets: BTreeMap<String, String>,
    /// Instructions every tasks query starts with.
    #[serde(default, rename = "globalQuery")]
    pub global_query: String,
}

/// One status of the vault's own.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct CustomStatus {
    /// The one character between the brackets.
    pub symbol: String,
    pub name: String,
    /// `TODO`, `IN_PROGRESS`, `ON_HOLD`, `DONE`, `CANCELLED`, `NON_TASK`.
    #[serde(rename = "type")]
    pub kind: String,
    /// The character a click moves to.
    #[serde(default)]
    pub next: String,
}

fn default_filter() -> String {
    DEFAULT_GLOBAL_FILTER.to_owned()
}

/// Reads the setting file's text. A missing file gives the defaults.
pub fn task_settings(config: Option<&str>) -> Result<TaskSettings, String> {
    let Some(config) = config else {
        return Ok(TaskSettings {
            filter: default_filter(),
            ..TaskSettings::default()
        });
    };
    serde_json::from_str(config).map_err(|error| {
        format!("{TASKS_SETTINGS_PATH} must be an object with a filter string: {error}")
    })
}

/// Reads the filter from the setting file's text. A missing file uses the
/// default; an empty `filter` makes every checkbox a task.
pub fn task_filter(config: Option<&str>) -> Result<String, String> {
    task_settings(config).map(|settings| settings.filter)
}

/// A status as `(name, type, symbol, next symbol)`: the vault's own
/// definition wins, then the four built-in ones, then an unknown mark,
/// which is still to do.
pub fn status_info(
    status: &str,
    settings: Option<&TaskSettings>,
) -> (String, String, String, String) {
    let symbol = match status {
        "open" => " ",
        "in_progress" => "/",
        "done" => "x",
        "cancelled" => "-",
        other => other,
    };
    if let Some(own) = settings.and_then(|settings| {
        settings
            .statuses
            .iter()
            .find(|own| own.symbol == symbol || own.name == status)
    }) {
        return (
            own.name.clone(),
            own.kind.clone(),
            own.symbol.clone(),
            if own.next.is_empty() {
                "x".into()
            } else {
                own.next.clone()
            },
        );
    }
    let (name, kind, next) = match symbol {
        " " => ("Todo", "TODO", "x"),
        "/" => ("In Progress", "IN_PROGRESS", "x"),
        "x" | "X" => ("Done", "DONE", " "),
        "-" => ("Cancelled", "CANCELLED", " "),
        "h" => ("On hold", "ON_HOLD", "x"),
        _ => ("Unknown", "TODO", "x"),
    };
    (name.into(), kind.into(), symbol.into(), next.into())
}

/// The insertion point and replacement that append one task line to `source`.
/// The line ending follows the note; bytes outside the insertion are kept.
pub fn append_line(
    source: &str,
    text: &str,
    filter: &str,
) -> Result<(usize, String), &'static str> {
    let text = text.trim();
    if text.is_empty() || text.contains(['\n', '\r']) {
        return Err("task text must be one non-empty line");
    }
    let mut line = format!(
        "- [ ] {}",
        text.split_whitespace().collect::<Vec<_>>().join(" ")
    );
    let filter = filter.trim();
    if !filter.is_empty() {
        line.push(' ');
        line.push_str(filter);
    }
    let eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let (start, replacement) = if source.is_empty() || source.ends_with('\n') {
        (source.len(), format!("{line}{eol}"))
    } else {
        (source.len(), format!("{eol}{line}{eol}"))
    };
    Ok((start, replacement))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_defaults_and_custom_values() {
        assert_eq!(task_filter(None).unwrap(), "#task");
        assert_eq!(
            task_filter(Some(r##"{"filter":"#todo"}"##)).unwrap(),
            "#todo"
        );
        assert_eq!(task_filter(Some("{}")).unwrap(), "#task");
        assert_eq!(task_filter(Some(r#"{"filter":""}"#)).unwrap(), "");
        assert!(task_filter(Some("{oops")).is_err());
    }

    #[test]
    fn append_keeps_the_notes_own_line_ending() {
        let (start, replacement) = append_line("A\r\nB", "Call Ada", "#task").unwrap();
        assert_eq!(start, 4);
        assert_eq!(replacement, "\r\n- [ ] Call Ada #task\r\n");
        let (start, replacement) = append_line("A\n", "Call Ada", "#task").unwrap();
        assert_eq!((start, replacement.as_str()), (2, "- [ ] Call Ada #task\n"));
        assert!(append_line("A\n", " \n ", "#task").is_err());
    }
}
