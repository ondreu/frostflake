use crate::{Candidate, Dialect, check_ranges};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct CommonMarkExample {
    pub example: usize,
    pub section: String,
    pub markdown: String,
    pub html: String,
}

#[derive(Debug)]
pub struct Example {
    pub id: String,
    pub section: String,
    pub dialect: Dialect,
    pub source: String,
    pub html: String,
    pub exclusion: Option<&'static str>,
}

pub fn commonmark(json: &str) -> Result<Vec<Example>, serde_json::Error> {
    Ok(serde_json::from_str::<Vec<CommonMarkExample>>(json)?
        .into_iter()
        .map(|case| Example {
            id: format!("CommonMark {}", case.example),
            section: case.section,
            dialect: Dialect::CommonMark,
            source: case.markdown,
            html: case.html,
            exclusion: None,
        })
        .collect())
}

pub fn gfm(document: &str) -> Result<Vec<Example>, String> {
    let fence = "````````````````````````````````";
    let header = format!("{fence} example");
    let mut lines = document.split_inclusive('\n');
    let mut section = "";
    let mut example = 0;
    let mut cases = Vec::new();
    while let Some(line) = lines.next() {
        let text = line.trim_end_matches(['\r', '\n']);
        if let Some(heading) = text.strip_prefix("## ") {
            section = heading;
        }
        if !text.starts_with(&header) {
            continue;
        }
        example += 1;
        let mut source = String::new();
        let mut html = String::new();
        let mut separator = false;
        let mut closed = false;
        for content in lines.by_ref() {
            match content.trim_end_matches(['\r', '\n']) {
                "." if !separator => separator = true,
                delimiter if delimiter == fence => {
                    closed = true;
                    break;
                }
                _ if separator => html.push_str(content),
                _ => source.push_str(content),
            }
        }
        if !closed || !separator {
            return Err(format!("GFM example {example}: missing delimiter"));
        }
        if section.ends_with(" (extension)") {
            cases.push(Example {
                id: format!("GFM {example}"),
                section: section.to_owned(),
                dialect: Dialect::Gfm,
                source: source.replace('→', "\t"),
                html: html.replace('→', "\t"),
                exclusion: (section == "Autolinks (extension)")
                    .then_some("The app renderer owns bare URLs in notes."),
            });
        }
    }
    Ok(cases)
}

#[derive(Debug, Default)]
pub struct Report {
    pub passed: usize,
    pub excluded: Vec<String>,
    pub failed: Vec<String>,
}

pub fn run<C: Candidate>(candidate: &C, cases: &[Example]) -> Report {
    let mut report = Report::default();
    for case in cases {
        if let Some(reason) = case.exclusion {
            report
                .excluded
                .push(format!("{} ({}): {reason}", case.id, case.section));
            continue;
        }
        let tree = candidate.parse_for_html(&case.source, case.dialect);
        if let Err(error) = check_ranges(&case.source, &candidate.snapshot(&tree)) {
            report
                .failed
                .push(format!("{} ({}): {error}", case.id, case.section));
            continue;
        }
        let actual = candidate.render_html(&case.source, &tree, case.dialect);
        if actual == case.html {
            report.passed += 1;
        } else {
            report.failed.push(format!(
                "{} ({}):\nsource: {:?}\nexpected: {:?}\nactual: {:?}",
                case.id, case.section, case.source, case.html, actual
            ));
        }
    }
    report
}
