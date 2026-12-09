//! Daily notes, shared by every host: a note per day at a path rendered from
//! a moment-style format, created from a template, with the unfinished tasks
//! of the latest earlier daily note carried over.
//!
//! Nothing here touches the file system: the hosts read the template and the
//! earlier notes and write the result through their shared write path.

use serde::{Deserialize, Serialize};

use pkm_retrieval::metadata;

/// Where daily notes live when the settings name no folder.
pub const DEFAULT_FOLDER: &str = "Daily";
/// The date format the daily notes view, the desktop, and the MCP tools use
/// when the settings name none: one note per day at `YYYY-MM-DD.md`.
pub const DEFAULT_FORMAT: &str = "YYYY-MM-DD";
/// The heading the carried-over tasks go under.
pub const CARRIED_OVER_HEADING: &str = "## Carried over";

const MONTHS_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_LONG: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
/// Sunday first, as moment numbers its weekdays.
const WEEKDAYS_SHORT: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// The daily-notes settings, as the UI stores and passes them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct DailySettings {
    /// Vault-relative folder; `""` is the vault root.
    pub folder: String,
    /// Moment-style date format: `YYYY`, `MM`, `DD`, `ddd`, `dddd`, `MMM`,
    /// and `MMMM`, with `/` creating subfolders. Other letters are refused,
    /// so a typo cannot become text in the path.
    pub format: String,
    /// Vault path of the template note, or `null` for an empty note.
    pub template: Option<String>,
    /// Whether the unfinished tasks of the latest earlier daily note are
    /// copied into a new note.
    pub carry_over: bool,
}

impl Default for DailySettings {
    fn default() -> Self {
        Self {
            folder: DEFAULT_FOLDER.to_owned(),
            format: DEFAULT_FORMAT.to_owned(),
            template: None,
            carry_over: false,
        }
    }
}

/// Why a daily-note operation cannot run. Every case is a code the hosts
/// and the MCP tools return as is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DailyError {
    /// The folder, format, template path, or a rendered path is unusable.
    InvalidSettings(String),
    /// Not a calendar date in `YYYY-MM-DD` form.
    InvalidDate(String),
    /// The template's folder is not in the vault.
    TemplateFolderMissing(String),
    /// The template file is not in the vault.
    TemplateFileMissing(String),
}

impl DailyError {
    /// The error code the hosts return: `invalid_settings`, `invalid_date`,
    /// `template_folder_missing`, or `template_missing`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidSettings(_) => "invalid_settings",
            Self::InvalidDate(_) => "invalid_date",
            Self::TemplateFolderMissing(_) => "template_folder_missing",
            Self::TemplateFileMissing(_) => "template_missing",
        }
    }
}

impl std::fmt::Display for DailyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidSettings(message) => formatter.write_str(message),
            Self::InvalidDate(date) => {
                write!(
                    formatter,
                    "{date:?} is not a calendar date in YYYY-MM-DD form"
                )
            }
            Self::TemplateFolderMissing(folder) => {
                write!(
                    formatter,
                    "the template folder {folder:?} is not in the vault"
                )
            }
            Self::TemplateFileMissing(path) => {
                write!(formatter, "the template note {path:?} is not in the vault")
            }
        }
    }
}

impl std::error::Error for DailyError {}

/// A daily note the caller should write: its vault path and rendered source.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DailyPlan {
    pub path: String,
    pub source: String,
    /// How many tasks were carried over.
    pub carried: usize,
}

/// One piece of a format: a literal character run or one date token.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Part {
    Literal(String),
    Year,
    Month,
    Day,
    WeekdayShort,
    WeekdayLong,
    MonthShort,
    MonthLong,
}

/// The date tokens, longest first, so `MMMM` wins over `MMM` and `MM`.
const TOKENS: [&str; 7] = ["YYYY", "MMMM", "dddd", "MMM", "ddd", "MM", "DD"];

fn part_of(token: &str) -> Part {
    match token {
        "YYYY" => Part::Year,
        "MMMM" => Part::MonthLong,
        "dddd" => Part::WeekdayLong,
        "MMM" => Part::MonthShort,
        "ddd" => Part::WeekdayShort,
        "MM" => Part::Month,
        "DD" => Part::Day,
        _ => unreachable!("only tokens are passed"),
    }
}

/// Splits a moment-style format into literal runs and date tokens, longest
/// token first at every position. A letter that starts no token is refused,
/// and so are brackets: moment reads `[text]` as a literal, and a format that
/// means something else there would silently write the wrong path.
fn tokenize(format: &str) -> Result<Vec<Part>, DailyError> {
    if format.is_empty() {
        return Err(DailyError::InvalidSettings(
            "the date format is empty".into(),
        ));
    }
    let mut parts = Vec::new();
    let mut literal = String::new();
    let mut rest = format;
    while let Some(character) = rest.chars().next() {
        if let Some(token) = TOKENS.iter().find(|token| rest.starts_with(**token)) {
            if !literal.is_empty() {
                parts.push(Part::Literal(std::mem::take(&mut literal)));
            }
            parts.push(part_of(token));
            rest = &rest[token.len()..];
        } else if character.is_ascii_alphabetic() {
            return Err(DailyError::InvalidSettings(format!(
                "the date format has {rest:?}; only YYYY, MM, DD, ddd, dddd, MMM, and MMMM are supported"
            )));
        } else if character == '[' || character == ']' {
            return Err(DailyError::InvalidSettings(format!(
                "the date format has {rest:?}; bracketed literals are not supported"
            )));
        } else {
            literal.push(character);
            rest = &rest[character.len_utf8()..];
        }
    }
    if !literal.is_empty() {
        parts.push(Part::Literal(literal));
    }
    Ok(parts)
}

/// A format that names one note per day: a year, a month, and a day.
fn parse_format(format: &str) -> Result<Vec<Part>, DailyError> {
    let parts = tokenize(format)?;
    let has = |wanted: &Part| parts.contains(wanted);
    if !(has(&Part::Year) && has(&Part::Month) && has(&Part::Day)) {
        return Err(DailyError::InvalidSettings(format!(
            "{format:?} must name a year (YYYY), a month (MM), and a day (DD)"
        )));
    }
    Ok(parts)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

/// The date as `(year, month, day)`, or `None` when it is not a real date
/// written as `YYYY-MM-DD`.
fn parse_date(date: &str) -> Option<(i32, u32, u32)> {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let number = |range: std::ops::Range<usize>| -> Option<u32> {
        let text = date.get(range)?;
        if !text.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        text.parse().ok()
    };
    let year = number(0..4)?;
    let month = number(5..7)?;
    let day = number(8..10)?;
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year as i32, month) {
        return None;
    }
    Some((year as i32, month, day))
}

/// The weekday of a date, 0 for Sunday (moment numbers its weekdays so).
fn weekday(year: i32, month: u32, day: u32) -> usize {
    const SHIFT: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let year = if month < 3 { year - 1 } else { year };
    let index =
        (year + year / 4 - year / 100 + year / 400 + SHIFT[(month - 1) as usize] + day as i32) % 7;
    usize::try_from(index).expect("the remainder is not negative")
}

fn format_parts(date: (i32, u32, u32), parts: &[Part]) -> String {
    let (year, month, day) = date;
    let mut output = String::with_capacity(24);
    for part in parts {
        match part {
            Part::Literal(text) => output.push_str(text),
            Part::Year => output.push_str(&format!("{year:04}")),
            Part::Month => output.push_str(&format!("{month:02}")),
            Part::Day => output.push_str(&format!("{day:02}")),
            Part::WeekdayShort => output.push_str(WEEKDAYS_SHORT[weekday(year, month, day)]),
            Part::WeekdayLong => output.push_str(WEEKDAYS_LONG[weekday(year, month, day)]),
            Part::MonthShort => output.push_str(MONTHS_SHORT[(month - 1) as usize]),
            Part::MonthLong => output.push_str(MONTHS_LONG[(month - 1) as usize]),
        }
    }
    output
}

fn take_digits(text: &str, count: usize) -> Option<(&str, u32)> {
    let head = text.get(..count)?;
    if !head.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((&text[count..], head.parse().ok()?))
}

fn take_name<'a>(text: &'a str, names: &[&str]) -> Option<&'a str> {
    names
        .iter()
        .find(|name| text.starts_with(**name))
        .map(|name| &text[name.len()..])
}

/// The date a path's name stands for: every token and literal must match,
/// and the names have to agree with the numbers.
fn parse_parts(name: &str, parts: &[Part]) -> Option<(i32, u32, u32)> {
    let mut rest = name;
    let mut year = None;
    let mut month = None;
    let mut day = None;
    for part in parts {
        match part {
            Part::Literal(text) => rest = rest.strip_prefix(text.as_str())?,
            Part::Year => {
                let (left, value) = take_digits(rest, 4)?;
                year = Some(value as i32);
                rest = left;
            }
            Part::Month => {
                let (left, value) = take_digits(rest, 2)?;
                month = Some(value);
                rest = left;
            }
            Part::Day => {
                let (left, value) = take_digits(rest, 2)?;
                day = Some(value);
                rest = left;
            }
            Part::WeekdayShort => rest = take_name(rest, &WEEKDAYS_SHORT)?,
            Part::WeekdayLong => rest = take_name(rest, &WEEKDAYS_LONG)?,
            Part::MonthShort => rest = take_name(rest, &MONTHS_SHORT)?,
            Part::MonthLong => rest = take_name(rest, &MONTHS_LONG)?,
        }
    }
    if !rest.is_empty() {
        return None;
    }
    let date = (year?, month?, day?);
    if parse_date(&format!("{:04}-{:02}-{:02}", date.0, date.1, date.2)).is_none() {
        return None;
    }
    Some(date)
}

/// The folder of the settings, validated: `""` (the vault root) or a
/// portable, visible, vault-relative folder.
fn folder_of(settings: &DailySettings) -> Result<String, DailyError> {
    let folder = settings.folder.trim_end_matches('/');
    if folder.is_empty() {
        return Ok(String::new());
    }
    if folder.starts_with('/')
        || pkm_core::portable::check_relative_path(folder).is_err()
        || folder.split('/').any(|part| part.starts_with('.'))
    {
        return Err(DailyError::InvalidSettings(format!(
            "the daily-notes folder {folder:?} is not a portable vault-relative folder"
        )));
    }
    Ok(folder.to_owned())
}

/// Checks the settings without a date: the folder is a portable visible
/// vault-relative folder and the format names one note per day.
pub fn validate(settings: &DailySettings) -> Result<(), DailyError> {
    folder_of(settings)?;
    parse_format(&settings.format)?;
    Ok(())
}

/// The vault path of the daily note for `date` (`YYYY-MM-DD`).
pub fn daily_path(date: &str, settings: &DailySettings) -> Result<String, DailyError> {
    let Some(date) = parse_date(date) else {
        return Err(DailyError::InvalidDate(date.to_owned()));
    };
    let folder = folder_of(settings)?;
    let parts = parse_format(&settings.format)?;
    let name = format_parts(date, &parts);
    let path = if folder.is_empty() {
        name
    } else {
        format!("{folder}/{name}")
    };
    if pkm_core::portable::check_relative_path(&path).is_err() {
        return Err(DailyError::InvalidSettings(format!(
            "{path:?} is not a portable note path"
        )));
    }
    if path.split('/').any(|part| part.starts_with('.')) {
        return Err(DailyError::InvalidSettings(format!(
            "{path:?} would be hidden"
        )));
    }
    Ok(format!("{path}.md"))
}

/// The date (`YYYY-MM-DD`) a vault path names, or `None` when the path is
/// not a daily note of these settings.
pub fn daily_date(path: &str, settings: &DailySettings) -> Option<String> {
    let folder = folder_of(settings).ok()?;
    let parts = parse_format(&settings.format).ok()?;
    let relative = if folder.is_empty() {
        path
    } else {
        path.strip_prefix(folder.as_str())?.strip_prefix('/')?
    };
    let (name, extension) = relative.rsplit_once('.')?;
    if !extension.eq_ignore_ascii_case("md") {
        return None;
    }
    let date = parse_parts(name, &parts)?;
    // The names (weekday, month) and the digit widths have to agree with the
    // date, or the file is not a note of this format.
    if format_parts(date, &parts) != name {
        return None;
    }
    Some(format!("{:04}-{:02}-{:02}", date.0, date.1, date.2))
}

/// `date` (a calendar date in `YYYY-MM-DD` form) written with a moment-style
/// format: `YYYY`, `MM`, `DD`, `ddd`, `dddd`, `MMM`, and `MMMM`.
pub fn format_date(date: &str, format: &str) -> Result<String, DailyError> {
    let parts = tokenize(format)?;
    let Some(date) = parse_date(date) else {
        return Err(DailyError::InvalidDate(date.to_owned()));
    };
    Ok(format_parts(date, &parts))
}

/// A template with Obsidian's daily-note variables: `{{date}}`,
/// `{{date:FORMAT}}`, `{{title}}`, and `{{time}}`. Other variables stay as
/// written.
pub fn render_template(
    template: &str,
    date: &str,
    time: &str,
    title: &str,
) -> Result<String, DailyError> {
    if parse_date(date).is_none() {
        return Err(DailyError::InvalidDate(date.to_owned()));
    }
    let mut output = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            output.push_str(&rest[start..]);
            return Ok(output);
        };
        let inner = &after[..end];
        let name = inner.trim();
        let replacement = if name == "date" {
            Some(date.to_owned())
        } else if let Some(format) = name.strip_prefix("date:") {
            if format.is_empty() {
                None
            } else {
                Some(format_date(date, format)?)
            }
        } else if name == "title" {
            Some(title.to_owned())
        } else if name == "time" {
            Some(time.to_owned())
        } else {
            None
        };
        match replacement {
            Some(value) => output.push_str(&value),
            None => {
                output.push_str("{{");
                output.push_str(inner);
                output.push_str("}}");
            }
        }
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(output)
}

/// The plan for the daily note of `date`: its path, its source (the template
/// with `time` and its own title, then the unfinished tasks of the latest
/// earlier note of `earlier` when carry-over is on), and how many tasks were
/// carried over.
///
/// `earlier` holds `(path, source)` pairs; entries that are not daily notes
/// of these settings are ignored.
pub fn plan_daily_note(
    settings: &DailySettings,
    date: &str,
    time: &str,
    template: Option<&str>,
    earlier: &[(String, String)],
) -> Result<DailyPlan, DailyError> {
    let path = daily_path(date, settings)?;
    let title = path
        .rsplit_once('/')
        .map_or(path.as_str(), |(_, name)| name)
        .strip_suffix(".md")
        .unwrap_or(&path);
    let mut source = render_template(template.unwrap_or_default(), date, time, title)?;
    let mut carried = 0;
    if settings.carry_over {
        let mut latest: Option<(String, &str, &String)> = None;
        for (path, earlier_source) in earlier {
            let Some(found) = daily_date(path, settings) else {
                continue;
            };
            if found.as_str() >= date {
                continue;
            }
            let newer = latest.as_ref().is_none_or(|(best_date, best_path, _)| {
                found > *best_date || (found == *best_date && path.as_str() > *best_path)
            });
            if newer {
                latest = Some((found, path, earlier_source));
            }
        }
        if let Some((_, _, earlier_source)) = latest {
            let tasks = carried_tasks(earlier_source);
            carried = tasks.len();
            if carried > 0 {
                if !source.is_empty() {
                    if !source.ends_with('\n') {
                        source.push('\n');
                    }
                    source.push('\n');
                }
                source.push_str(CARRIED_OVER_HEADING);
                source.push_str("\n\n");
                for task in tasks {
                    source.push_str(&task);
                    source.push('\n');
                }
            }
        }
    }
    Ok(DailyPlan {
        path,
        source,
        carried,
    })
}

/// The raw lines of checkbox tasks that are still open (`[ ]`) or in
/// progress (`[/]`), in document order.
pub fn carried_tasks(source: &str) -> Vec<String> {
    metadata::tasks(source)
        .into_iter()
        .filter(|task| task.state == "open" || task.state == "in_progress")
        .filter_map(|task| {
            source
                .get(task.start_byte..task.end_byte)
                .map(str::to_owned)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(format: &str) -> DailySettings {
        DailySettings {
            format: format.to_owned(),
            ..DailySettings::default()
        }
    }

    fn code(error: DailyError) -> &'static str {
        error.code()
    }

    #[test]
    fn paths_follow_the_folder_and_format() {
        let plain = DailySettings::default();
        assert_eq!(
            daily_path("2026-12-09", &plain).unwrap(),
            "Daily/2026-12-09.md"
        );
        let nested = settings("YYYY/MM/MMMM/YYYY-MM-DD");
        assert_eq!(
            daily_path("2026-12-09", &nested).unwrap(),
            "Daily/2026/12/December/2026-12-09.md"
        );
        let root = DailySettings {
            folder: String::new(),
            ..DailySettings::default()
        };
        assert_eq!(daily_path("2026-12-09", &root).unwrap(), "2026-12-09.md");
    }

    #[test]
    fn the_weekday_and_month_tokens_use_english_names() {
        assert_eq!(
            format_date("2026-12-09", "ddd dddd MMM MMMM").unwrap(),
            "Wed Wednesday Dec December"
        );
        assert_eq!(format_date("2026-01-04", "ddd").unwrap(), "Sun");
        assert_eq!(format_date("2024-02-29", "MMM").unwrap(), "Feb");
    }

    #[test]
    fn a_format_needs_a_full_date_and_known_tokens() {
        assert_eq!(
            code(daily_path("2026-12-09", &settings("MM-DD")).unwrap_err()),
            "invalid_settings"
        );
        assert_eq!(
            code(daily_path("2026-12-09", &settings("YYYY-MM-DD HH")).unwrap_err()),
            "invalid_settings"
        );
        assert_eq!(
            code(daily_path("2026-12-09", &settings("YYYY-MM-DD [daily]")).unwrap_err()),
            "invalid_settings"
        );
        // Letters that are not one of the seven tokens are refused too.
        assert_eq!(
            code(daily_path("2026-12-09", &settings("[YYYY]-MM-DD")).unwrap_err()),
            "invalid_settings"
        );
    }

    #[test]
    fn an_impossible_date_is_refused() {
        for date in [
            "2026-02-30",
            "2026-13-01",
            "2026-00-10",
            "09.12.2026",
            "2026-1-9",
        ] {
            assert_eq!(
                code(daily_path(date, &DailySettings::default()).unwrap_err()),
                "invalid_date",
                "{date}"
            );
        }
        assert_eq!(
            format_date("2023-02-29", "YYYY").unwrap_err().code(),
            "invalid_date"
        );
    }

    #[test]
    fn a_daily_path_parses_back_to_its_date() {
        let settings = DailySettings::default();
        assert_eq!(
            daily_date("Daily/2026-12-09.md", &settings).as_deref(),
            Some("2026-12-09")
        );
        assert_eq!(
            daily_date("Daily/2026-12-09.MD", &settings).as_deref(),
            Some("2026-12-09")
        );
        for path in [
            "Daily/notes.md",
            "Daily/2026-12-09 extra.md",
            "Daily/2026-12-09.txt",
            "Daily/2026-13-01.md",
            "Other/2026-12-09.md",
            "Daily/2026-12-09",
        ] {
            assert_eq!(daily_date(path, &settings), None, "{path}");
        }
    }

    #[test]
    fn nested_and_named_formats_parse_back() {
        let settings = settings("YYYY/MM/MMMM/dddd/YYYY-MM-DD");
        let path = daily_path("2026-12-09", &settings).unwrap();
        assert_eq!(path, "Daily/2026/12/December/Wednesday/2026-12-09.md");
        assert_eq!(daily_date(&path, &settings).as_deref(), Some("2026-12-09"));
        // The names must agree with the numbers.
        assert_eq!(
            daily_date("Daily/2026/12/December/Thursday/2026-12-09.md", &settings),
            None
        );
    }

    #[test]
    fn a_template_renders_obsidian_variables() {
        let source = render_template(
            "# {{title}}\n\nDate: {{date}} ({{date:dddd, MMMM DD}})\nTime: {{time}}\n",
            "2026-12-09",
            "14:05",
            "2026-12-09",
        )
        .unwrap();
        assert_eq!(
            source,
            "# 2026-12-09\n\nDate: 2026-12-09 (Wednesday, December 09)\nTime: 14:05\n"
        );
        assert_eq!(
            render_template("{{ date }}", "2026-12-09", "14:05", "x").unwrap(),
            "2026-12-09"
        );
    }

    #[test]
    fn unknown_template_variables_stay_as_written() {
        assert_eq!(
            render_template("{{weather}} {{date:}}", "2026-12-09", "14:05", "x").unwrap(),
            "{{weather}} {{date:}}"
        );
    }

    #[test]
    fn carry_over_appends_unfinished_tasks_under_one_heading() {
        let earlier = "---\ntags: [daily]\n---\n\n- [ ] Open one\n- [x] Done\n- [/] Working\n- [-] Dropped\n  - [ ] Nested\n";
        let plan = plan_daily_note(
            &carry_over_settings(),
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(plan.carried, 3);
        assert!(
            plan.source
                .starts_with("# Daily\n\n## Carried over\n\n- [ ] Open one\n")
        );
        assert!(plan.source.ends_with("- [/] Working\n  - [ ] Nested\n"));
        assert!(plan.source.contains("## Carried over"));
        assert!(!plan.source.contains("- [x]"));
        assert!(!plan.source.contains("- [-] Dropped"));
    }

    #[test]
    fn carry_over_reads_crlf_and_bom_notes() {
        let earlier =
            "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\n- [ ] Pump check\r\n- [x] Done\r\n";
        let settings = carry_over_settings();
        let plan = plan_daily_note(
            &settings,
            "2026-12-09",
            "08:00",
            None,
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(plan.source, "## Carried over\n\n- [ ] Pump check\n");
        assert!(!plan.source.contains('\r'));
    }

    #[test]
    fn carry_over_uses_the_most_recent_earlier_note_only() {
        let settings = carry_over_settings();
        let earlier = [
            (
                "Daily/2026-12-07.md".to_owned(),
                "- [ ] From the seventh\n".to_owned(),
            ),
            (
                "Daily/2026-12-08.md".to_owned(),
                "- [ ] From the eighth\n".to_owned(),
            ),
            (
                "Daily/2026-12-09.md".to_owned(),
                "- [ ] From today\n".to_owned(),
            ),
            (
                "Daily/2026-12-10.md".to_owned(),
                "- [ ] From tomorrow\n".to_owned(),
            ),
            (
                "Daily/notes.md".to_owned(),
                "- [ ] Not a daily note\n".to_owned(),
            ),
        ];
        let plan = plan_daily_note(&settings, "2026-12-09", "08:00", None, &earlier).unwrap();
        assert_eq!(plan.source, "## Carried over\n\n- [ ] From the eighth\n");
    }

    #[test]
    fn carry_over_writes_no_heading_without_unfinished_tasks() {
        let settings = carry_over_settings();
        let earlier = "Only prose, and\n- [x] a finished task.\n";
        let plan = plan_daily_note(
            &settings,
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &[("Daily/2026-12-08.md".into(), earlier.into())],
        )
        .unwrap();
        assert_eq!(plan.source, "# Daily\n");
        assert_eq!(plan.carried, 0);
        // No earlier note at all is the same as an empty one.
        let plan = plan_daily_note(&settings, "2026-12-09", "08:00", None, &[]).unwrap();
        assert_eq!(plan.source, "");
    }

    #[test]
    fn carry_over_is_off_by_default() {
        let earlier = [("Daily/2026-12-08.md".to_owned(), "- [ ] Open\n".to_owned())];
        let plan = plan_daily_note(
            &DailySettings::default(),
            "2026-12-09",
            "08:00",
            Some("# Daily\n"),
            &earlier,
        )
        .unwrap();
        assert_eq!(plan.source, "# Daily\n");
        assert_eq!(plan.carried, 0);
    }

    fn carry_over_settings() -> DailySettings {
        DailySettings {
            carry_over: true,
            ..DailySettings::default()
        }
    }
}
