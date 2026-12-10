//! Pure task rules shared by the native and web cores: the vault's global
//! filter and the one-line append that adds a task without rewriting any
//! other byte of the note.

use serde::Deserialize;

/// The vault's task-filter setting file.
pub const TASKS_SETTINGS_PATH: &str = ".frostflake/tasks.json";
/// The filter of a vault without that setting.
pub const DEFAULT_GLOBAL_FILTER: &str = "#task";

#[derive(Debug, Deserialize)]
struct Settings {
    #[serde(default = "default_filter")]
    filter: String,
}

fn default_filter() -> String {
    DEFAULT_GLOBAL_FILTER.to_owned()
}

/// Reads the filter from the setting file's text. A missing file uses the
/// default; an empty `filter` makes every checkbox a task.
pub fn task_filter(config: Option<&str>) -> Result<String, String> {
    let Some(config) = config else {
        return Ok(DEFAULT_GLOBAL_FILTER.to_owned());
    };
    let settings: Settings = serde_json::from_str(config).map_err(|error| {
        format!("{TASKS_SETTINGS_PATH} must be an object with a filter string: {error}")
    })?;
    Ok(settings.filter)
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
