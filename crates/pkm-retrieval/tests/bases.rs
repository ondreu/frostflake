//! Bases on a synthetic vault: filters, columns, sorting, grouping, dates,
//! unsupported parts, and the automatic base.

use pkm_retrieval::bases::{Base, NoteInput, QueryResult, Rows, query_json};
use serde_json::{Value, json};

const DAY: i64 = 86_400_000;
/// 2026-12-07 10:00 local wall clock.
const NOW: i64 = 20_794 * DAY + 10 * 3_600_000;

fn note(path: &str, mtime_days_ago: i64, text: &str) -> NoteInput {
    NoteInput {
        path: path.into(),
        size: text.len() as u64,
        mtime_ms: Some(NOW - mtime_days_ago * DAY),
        ctime_ms: Some(NOW - 30 * DAY),
        text: text.into(),
    }
}

fn vault() -> Vec<NoteInput> {
    vec![
        note(
            "Projects/Pump.md",
            1,
            "---\ntype: project\nstatus: active\npriority: 10\ndue: 2026-12-01\ntags: [work, work/maintenance]\n---\n# Pump\nSee [[Ana N.]].\n",
        ),
        note(
            "Projects/Valve.md",
            9,
            "---\ntype: project\nstatus: done\npriority: 2\ndue: 2026-12-20\n---\n# Valve\n#work\n",
        ),
        note(
            "Projects/Archive/Filter.md",
            40,
            "---\ntype: project\nstatus: done\n---\nOld [[Pump]] notes.\n",
        ),
        note(
            "People/Ana.md",
            3,
            "---\ntype: person\nrole: Engineer\naliases: [Ana N.]\n---\nWorks on [[Pump]].\n",
        ),
        note("Inbox/Idea.md", 0, "Just text, #idea/later.\n"),
        note(
            "Attachments/map.png",
            0,
            "---\nstatus: open\n---\n#idea [[Pump]]\n",
        ),
    ]
}

fn paths(result: &QueryResult) -> Vec<Vec<&str>> {
    result
        .groups
        .iter()
        .map(|group| group.rows.iter().map(|row| row.path.as_str()).collect())
        .collect()
}

fn query(base: &str, view: usize) -> QueryResult {
    Base::parse(base).unwrap().query(view, &vault(), NOW)
}

#[test]
fn filters_combine_and_or_not() {
    let base = r#"
filters:
  and:
    - 'type == "project"'
    - not:
        - file.inFolder("Projects/Archive")
views:
  - type: table
    name: Active work
    filters:
      or:
        - status == "active"
        - file.hasTag("work")
    order: [file.name, status, priority]
"#;
    let result = query(base, 0);
    assert_eq!(paths(&result), [["Projects/Pump.md", "Projects/Valve.md"]]);
    assert_eq!(result.total, 2);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    let names: Vec<&str> = result.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Name", "status", "priority"]);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!("Pump.md"), json!("active"), json!(10)]
    );
}

#[test]
fn file_fields_tags_folders_and_links() {
    let one = |filter: &str| {
        let base = format!("filters: '{filter}'\nviews:\n  - type: table\n    name: T\n");
        let result = query(&base, 0);
        assert!(
            result.unsupported.is_empty(),
            "{filter}: {:?}",
            result.unsupported
        );
        paths(&result)
            .concat()
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    // Nested tags count for their parent, inline tags too; not the other way.
    assert_eq!(
        one(r#"file.hasTag("work")"#),
        ["Projects/Pump.md", "Projects/Valve.md"]
    );
    assert_eq!(one(r##"file.hasTag("#idea")"##), ["Inbox/Idea.md"]);
    assert_eq!(
        one(r#"file.hasTag("work/maintenance")"#),
        ["Projects/Pump.md"]
    );
    // Folders include subfolders, not name prefixes.
    assert_eq!(one(r#"file.inFolder("Projects")"#).len(), 3);
    assert_eq!(one(r#"file.inFolder("Proj")"#).len(), 0);
    // Links by name; backlinks from other notes.
    assert_eq!(
        one(r#"file.hasLink("Pump")"#),
        ["People/Ana.md", "Projects/Archive/Filter.md"]
    );
    assert_eq!(one("file.backlinks.length == 2"), ["Projects/Pump.md"]);
    // A link to an alias is a backlink of the note with that alias.
    assert_eq!(
        one("file.backlinks.contains(\"Projects/Pump.md\")"),
        ["People/Ana.md"]
    );
    assert_eq!(
        one(r#"file.ext == "md" && file.folder == "Inbox""#),
        ["Inbox/Idea.md"]
    );
    assert_eq!(
        one(r#"file.basename.lower().startsWith("va")"#),
        ["Projects/Valve.md"]
    );
    // Every file is a row, as in Obsidian; other files have file facts only.
    assert!(one("true").contains(&"Attachments/map.png".to_owned()));
    assert_eq!(one(r#"file.ext == "png""#), ["Attachments/map.png"]);
    assert_eq!(
        one(r#"file.ext == "png" && status.isEmpty() && !file.hasTag("idea")"#),
        ["Attachments/map.png"]
    );
    // Missing properties are empty, and an empty value is not an error.
    assert_eq!(
        one("status.isEmpty() && !file.hasTag(\"idea\") && file.ext == \"md\""),
        ["People/Ana.md"]
    );
}

#[test]
fn dates_compare_and_add_durations() {
    let one = |filter: &str| {
        let base = format!("filters: '{filter}'\n");
        let result = query(&base, 0);
        assert!(
            result.unsupported.is_empty(),
            "{filter}: {:?}",
            result.unsupported
        );
        paths(&result)
            .concat()
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    assert_eq!(one("due < today()"), ["Projects/Pump.md"]);
    assert_eq!(one(r#"due > "2026-12-10""#), ["Projects/Valve.md"]);
    assert_eq!(one(r#"due == date("2026-12-01")"#), ["Projects/Pump.md"]);
    assert_eq!(
        one(r#"file.mtime > now() - "1 week""#),
        // Ties sort by file name, ignoring case, as in Obsidian.
        [
            "People/Ana.md",
            "Inbox/Idea.md",
            "Attachments/map.png",
            "Projects/Pump.md"
        ]
    );
    assert_eq!(one(r#"due + "1M" == "2027-01-20""#), ["Projects/Valve.md"]);
    assert_eq!(
        one("due.year == 2026 && due.day == 1"),
        ["Projects/Pump.md"]
    );
    // Month arithmetic clamps to the month's last day.
    let base = "formulas:\n  next: 'date(\"2027-01-31\") + \"1 month\"'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Ana.md\"'\n    order: [formula.next]\n";
    assert_eq!(
        query(base, 0).groups[0].rows[0].cells,
        [json!("2027-02-28")]
    );
}

#[test]
fn typed_sort_groups_and_limit() {
    let base = r#"
filters: 'type == "project"'
views:
  - type: table
    name: By priority
    order: [file.name, priority]
    sort:
      - property: priority
        direction: DESC
  - type: table
    name: By status
    groupBy:
      property: status
      direction: ASC
    sort:
      - property: file.name
        direction: ASC
  - type: list
    name: First
    limit: 1
    sort:
      - property: note.priority
        direction: ASC
"#;
    // Numbers sort as numbers (10 after 2), empty values last either way.
    assert_eq!(
        paths(&query(base, 0)),
        [[
            "Projects/Pump.md",
            "Projects/Valve.md",
            "Projects/Archive/Filter.md"
        ]]
    );
    let grouped = query(base, 1);
    let keys: Vec<&Value> = grouped.groups.iter().map(|group| &group.key).collect();
    assert_eq!(keys, [&json!("active"), &json!("done")]);
    assert_eq!(
        paths(&grouped)[1],
        ["Projects/Archive/Filter.md", "Projects/Valve.md"]
    );
    let first = query(base, 2);
    assert_eq!(paths(&first), [["Projects/Valve.md"]]);
    assert_eq!(first.total, 3);
    assert_eq!(first.views.len(), 3);
    assert_eq!(first.views[2].kind, "list");
    // A view index past the end shows the last view.
    assert_eq!(query(base, 9).view, 2);
}

#[test]
fn unsupported_parts_are_named_not_guessed() {
    let base = r#"
filters: 'mystery(status)'
summaries: {}
views:
  - type: map
    name: Places
"#;
    let result = query(base, 0);
    assert!(result.groups.is_empty(), "an unknown filter keeps no rows");
    assert_eq!(
        result.unsupported,
        [
            "the map view type",
            "filter mystery(status): mystery() is not supported"
        ]
    );
    // Errors in words for files that are not bases.
    assert!(
        Base::parse("- a\n- b\n")
            .unwrap_err()
            .contains("not a set of fields")
    );
    assert!(
        Base::parse("filters: [\n")
            .unwrap_err()
            .starts_with("The base file is not valid")
    );
    // A syntax error in one filter is reported with the filter.
    let result = query("filters: 'status == '\n", 0);
    assert_eq!(
        result.unsupported,
        ["filter status == : the expression ends early"]
    );
}

#[test]
fn formulas_and_display_names() {
    let base = r#"
formulas:
  late: 'if(due < today(), "late", "on time")'
  double: 'priority * 2'
  loop: 'formula.loop'
properties:
  formula.late:
    displayName: Schedule
views:
  - type: table
    name: T
    filters: 'type == "project" && !due.isEmpty()'
    order: [file.basename, formula.late, formula.double, formula.loop]
    sort:
      - property: file.name
"#;
    let result = query(base, 0);
    let names: Vec<&str> = result.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Name", "Schedule", "double", "loop"]);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!("Pump"), json!("late"), json!(20), Value::Null]
    );
    assert_eq!(
        result.unsupported,
        ["formula.loop: formula loop refers to itself"]
    );
}

#[test]
fn the_automatic_base_has_a_view_per_type() {
    let notes = vault();
    let base = Base::automatic(&Rows::of_notes(&notes));
    let all = base.query(0, &notes, NOW);
    let views: Vec<&str> = all.views.iter().map(|view| view.name.as_str()).collect();
    assert_eq!(views, ["All notes", "person", "project"]);
    assert_eq!(all.total, 5);
    let ids: Vec<&str> = all.columns.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids[..3], ["file.name", "note.type", "note.status"]);
    let projects = base.query(2, &notes, NOW);
    assert_eq!(projects.total, 3);
    let ids: Vec<&str> = projects.columns.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "file.name",
            "note.status",
            "note.due",
            "note.priority",
            "note.tags"
        ]
    );
    let people = base.query(1, &notes, NOW);
    assert_eq!(paths(&people), [["People/Ana.md"]]);
}

#[test]
fn json_requests_for_the_apps() {
    let notes: Vec<Value> = vault()
        .iter()
        .map(|note| json!({"path": note.path, "size": note.size, "mtime_ms": note.mtime_ms, "text": note.text}))
        .collect();
    let auto = query_json(&json!({"now_ms": NOW, "notes": notes}).to_string()).unwrap();
    let auto: Value = serde_json::from_str(&auto).unwrap();
    assert_eq!(auto["views"][0]["name"], "All notes");
    let saved = query_json(
        &json!({"base": "filters: 'status == \"done\"'\n", "view": 0, "now_ms": NOW, "notes": notes})
            .to_string(),
    )
    .unwrap();
    let saved: Value = serde_json::from_str(&saved).unwrap();
    assert_eq!(saved["total"], 2);
    assert!(query_json("{").unwrap_err().starts_with("invalid request"));
}

/// Golden requests whose results `scripts/web_core_abi.mjs` also checks
/// against the WASM build, so native and web evaluate bases alike. Set
/// `PKM_BLESS=1` to rewrite the expected file after a deliberate change.
#[test]
fn golden_requests_match_their_json() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden");
    let requests: Vec<Value> =
        serde_json::from_str(&std::fs::read_to_string(dir.join("bases_requests.json")).unwrap())
            .unwrap();
    let results: Vec<String> = requests
        .iter()
        .map(|request| query_json(&request.to_string()).unwrap())
        .collect();
    let json = results.join("\n") + "\n";
    if std::env::var_os("PKM_BLESS").is_some() {
        std::fs::write(dir.join("bases.json"), &json).unwrap();
    }
    assert_eq!(
        json,
        std::fs::read_to_string(dir.join("bases.json")).unwrap()
    );
}

/// One formula's value on Ana's note.
fn formula(expr: &str) -> Value {
    let base = format!(
        "formulas:\n  x: '{}'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Ana.md\"'\n    order: [formula.x]\n",
        expr.replace('\'', "''")
    );
    let result = query(&base, 0);
    assert!(
        result.unsupported.is_empty(),
        "{expr}: {:?}",
        result.unsupported
    );
    result.groups[0].rows[0].cells[0].clone()
}

#[test]
fn review_mismatches_with_obsidian_are_fixed() {
    // isEmpty does not trim: whitespace is a value.
    assert_eq!(formula(r#"" ".isEmpty()"#), json!(false));
    assert_eq!(formula(r#""".isEmpty()"#), json!(true));
    // if() evaluates only the branch taken.
    assert_eq!(formula("if(true, 1, nosuchfunction())"), json!(1));
    assert_eq!(formula("if(false, nosuchfunction(), 2)"), json!(2));
    // Common functions and methods.
    assert_eq!(formula("(10 / 3).round(2)"), json!(3.33));
    assert_eq!(formula("(2.5).toFixed(2)"), json!("2.50"));
    assert_eq!(formula(r#""a,b,c".split(",")"#), json!(["a", "b", "c"]));
    assert_eq!(formula(r#""a-b-c".replace("-", "+")"#), json!("a+b+c"));
    assert_eq!(formula(r#""a-b-c".replaceAll("-", "+")"#), json!("a+b+c"));
    assert_eq!(formula(r#""abcdef".slice(1, -1)"#), json!("bcde"));
    assert_eq!(formula("[3, 1, 3, 2].unique().sort()"), json!([1, 2, 3]));
    assert_eq!(formula("max(1, 5, 3) - min(4, 2)"), json!(3));
    // Compound durations, and duration() in milliseconds.
    assert_eq!(
        formula(r#"date("2026-01-31") + "1y 1M 2d""#),
        json!("2027-03-02")
    );
    assert_eq!(
        formula(r#"date("2026-01-31") + "1y1M2d""#),
        json!("2027-03-02")
    );
    assert_eq!(formula(r#"duration("1d 2h")"#), json!(DAY + 2 * 3_600_000));
    // displayName applies to a property however a column names it.
    let base = "properties:\n  note.role:\n    displayName: Job\n  status:\n    displayName: State\nviews:\n  - type: table\n    name: T\n    order: [role, note.status]\n";
    let names: Vec<String> = query(base, 0).columns.into_iter().map(|c| c.name).collect();
    assert_eq!(names, ["Job", "State"]);
}

/// A date formula on a synthetic note: 2026-03-04 07:08:09, a Wednesday.
fn formatted(pattern: &str) -> Value {
    formula(&format!(
        r#"date("2026-03-04T07:08:09").format("{pattern}")"#
    ))
}

#[test]
fn date_format_every_token() {
    let tokens = [
        ("YYYY", "2026"),
        ("YY", "26"),
        ("MM", "03"),
        ("M", "3"),
        ("DD", "04"),
        ("D", "4"),
        ("HH", "07"),
        ("H", "7"),
        ("mm", "08"),
        ("ss", "09"),
        ("ddd", "Wed"),
        ("dddd", "Wednesday"),
        ("MMM", "Mar"),
        ("MMMM", "March"),
    ];
    for (token, expected) in tokens {
        assert_eq!(formatted(token), json!(expected), "{token}");
    }
    assert_eq!(
        formatted("YYYY YY MM M DD D HH H mm ss ddd dddd MMM MMMM"),
        json!("2026 26 03 3 04 4 07 7 08 09 Wed Wednesday Mar March")
    );
}

#[test]
fn date_format_literals_and_other_characters() {
    assert_eq!(
        formula(r#"date("2026-12-07T14:05").format("YYYY-MM-DD [at] HH:mm")"#),
        json!("2026-12-07 at 14:05")
    );
    // Bracketed text is literal, even when it spells tokens.
    assert_eq!(formatted("[YYYY] YYYY"), json!("YYYY 2026"));
    // A bracket with no closing bracket is an ordinary character.
    assert_eq!(formatted("[HH"), json!("[07"));
    // Other characters are copied as they are.
    assert_eq!(formatted("x/y, 100%"), json!("x/y, 100%"));
}

#[test]
fn date_format_without_a_time_is_midnight() {
    assert_eq!(
        formula(r#"date("2026-12-07").format("YYYY-MM-DD HH:mm:ss H")"#),
        json!("2026-12-07 00:00:00 0")
    );
}

#[test]
fn date_format_all_weekdays_and_months() {
    // 2026-12-07 is a Monday, so seven days from there cover the week.
    let weekdays = [
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
        "Sunday",
    ];
    for (offset, name) in weekdays.iter().enumerate() {
        let day = 7 + offset;
        assert_eq!(
            formula(&format!(r#"date("2026-12-{day:02}").format("dddd ddd")"#)),
            json!(format!("{name} {}", &name[..3])),
            "2026-12-{day:02}"
        );
    }
    let months = [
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
    for (index, name) in months.iter().enumerate() {
        let month = index + 1;
        assert_eq!(
            formula(&format!(r#"date("2026-{month:02}-15").format("MMMM MMM")"#)),
            json!(format!("{name} {}", &name[..3])),
            "2026-{month:02}"
        );
    }
}

#[test]
fn date_format_wrong_or_missing_argument_is_text() {
    // Like startsWith() and contains(), the argument is read as text: a number
    // is its own pattern and a missing argument is the empty pattern.
    assert_eq!(formula(r#"date("2026-12-07").format(5)"#), json!("5"));
    // Without a pattern, ISO text, as before and as in Obsidian.
    assert_eq!(
        formula(r#"date("2026-12-07").format()"#),
        json!("2026-12-07")
    );
}

#[test]
fn number_to_fixed_has_digits_zero_to_twenty() {
    assert_eq!(formula("(3.14159).toFixed(0)"), json!("3"));
    assert_eq!(formula("(3.14159).toFixed(2)"), json!("3.14"));
    assert_eq!(
        formula("(0.1).toFixed(20)"),
        json!("0.10000000000000000555")
    );
    assert_eq!(
        formula("(1 / 3).toFixed(20)"),
        json!("0.33333333333333331483")
    );
    // Digits above 20 are clamped to 20, as round() clamps to its maximum.
    assert_eq!(formula("(0.1).toFixed(25)"), formula("(0.1).toFixed(20)"));
}

#[test]
fn number_to_fixed_rounds_half_away_from_zero() {
    assert_eq!(formula("(2.345).toFixed(2)"), json!("2.35"));
    assert_eq!(formula("(-2.345).toFixed(2)"), json!("-2.35"));
    assert_eq!(formula("(-2.5).toFixed(0)"), json!("-3"));
    assert_eq!(formula("(2.5).toFixed(0)"), json!("3"));
    assert_eq!(formula("(9.5).toFixed(0)"), json!("10"));
    assert_eq!(formula("(99.5).toFixed(0)"), json!("100"));
    assert_eq!(formula("(0.125).toFixed(2)"), json!("0.13"));
    assert_eq!(formula("(-0.125).toFixed(2)"), json!("-0.13"));
    // 1.005 is stored just below the half-way point, so it rounds down.
    assert_eq!(formula("(1.005).toFixed(2)"), json!("1.00"));
    assert_eq!(formula("(-0.5).toFixed(0)"), json!("-1"));
}

#[test]
fn number_to_fixed_wrong_or_missing_digits_is_zero() {
    // As with round(), a digit count that is not a number means zero digits.
    assert_eq!(formula(r#"(2.5).toFixed("2")"#), json!("3"));
    assert_eq!(formula("(2.5).toFixed()"), json!("3"));
    assert_eq!(formula(r#"(2.5).round("2")"#), json!(3));
}

#[test]
fn date_format_and_to_fixed_are_not_unsupported() {
    let base = "formulas:\n  a: 'date(\"2026-12-07T09:30\").format(\"YYYY-MM-DD HH:mm\")'\n  b: '(-2.5).toFixed(0)'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Ana.md\"'\n    order: [formula.a, formula.b]\n";
    let result = query(base, 0);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!("2026-12-07 09:30"), json!("-3")]
    );
}

#[test]
fn list_filter_keeps_truthy_elements() {
    assert_eq!(formula("[1, 2, 3].filter(value > 1)"), json!([2, 3]));
    // Truthiness is the one `if()` uses: 0, empty text, null, false, and an
    // empty list are dropped; any other text and any non-empty list are kept.
    assert_eq!(
        formula(r#"[0, "", "a", null, false, [], [0]].filter(value)"#),
        json!(["a", [0]])
    );
}

#[test]
fn list_map_returns_each_result() {
    assert_eq!(formula("[1, 2, 3].map(value * 2)"), json!([2, 4, 6]));
    assert_eq!(
        formula(r#"["a", "b"].map(value + "!")"#),
        json!(["a!", "b!"])
    );
}

#[test]
fn list_filter_and_map_have_the_index() {
    assert_eq!(formula(r#"["a", "b", "c"].map(index)"#), json!([0, 1, 2]));
    assert_eq!(
        formula(r#"["a", "b", "c"].filter(index > 0)"#),
        json!(["b", "c"])
    );
}

#[test]
fn list_reduce_sums_and_joins_text() {
    assert_eq!(formula("[1, 2, 3].reduce(acc + value, 0)"), json!(6));
    assert_eq!(
        formula(r#"["a", "b", "c"].reduce(acc + value, "")"#),
        json!("abc")
    );
    // The index is 0-based and the accumulator starts at the initial value.
    assert_eq!(
        formula(r#"["a", "b", "c"].reduce(acc + index, 10)"#),
        json!(13)
    );
}

#[test]
fn list_lambdas_nest_and_the_inner_value_shadows_the_outer() {
    assert_eq!(
        formula("[[1, 2], [3]].map(value.filter(value > 1))"),
        json!([[2], [3]])
    );
    assert_eq!(
        formula("[[1, 2], [3]].map(value.reduce(acc + value, 0))"),
        json!([3, 3])
    );
    assert_eq!(
        formula(r#"[["a"], ["b", "c"]].map(value.map(index))"#),
        json!([[0], [0, 1]])
    );
}

#[test]
fn lambda_value_shadows_a_property_only_inside_the_lambda() {
    let notes = vec![note("Lab/Gauge.md", 0, "---\nvalue: 7\n---\n# Gauge\n")];
    let base = "formulas:\n  outside: 'value'\n  inside: '[1, 2].map(value * 10)'\n  property: '[1].map(note.value)'\nviews:\n  - type: table\n    name: T\n    order: [formula.outside, formula.inside, formula.property]\n";
    let result = Base::parse(base).unwrap().query(0, &notes, NOW);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!(7), json!([10, 20]), json!([7])]
    );
}

#[test]
fn lambda_methods_on_an_empty_list() {
    assert_eq!(formula("[].filter(value)"), json!([]));
    assert_eq!(formula("[].map(value)"), json!([]));
    // Reduce over nothing returns the initial value.
    assert_eq!(
        formula(r#"[].reduce(acc + value, "start")"#),
        json!("start")
    );
}

#[test]
fn lambda_methods_on_a_non_list_are_unsupported() {
    let base = "formulas:\n  f: '\"abc\".filter(value)'\n  m: '\"abc\".map(value)'\n  r: '\"abc\".reduce(acc, 0)'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Ana.md\"'\n    order: [formula.f, formula.m, formula.r]\n";
    let result = query(base, 0);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!(null), json!(null), json!(null)]
    );
    for method in ["filter", "map", "reduce"] {
        let wanted = format!("{method}() is not supported on this value");
        assert!(
            result
                .unsupported
                .iter()
                .any(|message| message.contains(&wanted)),
            "{:?}",
            result.unsupported
        );
    }
}

#[test]
fn lambda_methods_on_a_missing_value_are_null() {
    // As with other methods, a missing (null) receiver gives null.
    assert_eq!(formula("missing.map(value)"), json!(null));
    assert_eq!(formula("missing.reduce(acc + value, 3)"), json!(null));
}

#[test]
fn lambda_methods_with_a_missing_argument() {
    // A missing argument reads as null, as it does for other methods: the
    // expression is null for every element, and a missing initial is null.
    assert_eq!(formula("[1, 2].filter()"), json!([]));
    assert_eq!(formula("[1, 2].map()"), json!([null, null]));
    assert_eq!(formula("[1, 2].reduce(acc + value)"), json!(null));
}

#[test]
fn lambda_methods_are_not_unsupported() {
    let base = "formulas:\n  a: '[1, 2, 3].filter(value > 1)'\n  b: '[1, 2, 3].map(value * 2)'\n  c: '[1, 2, 3].reduce(acc + value, 0)'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Ana.md\"'\n    order: [formula.a, formula.b, formula.c]\n";
    let result = query(base, 0);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(
        result.groups[0].rows[0].cells,
        [json!([2, 3]), json!([2, 4, 6]), json!(6)]
    );
}

/// The notes of [`vault`] plus a `Views/` folder with the base file in it.
fn views_vault() -> Vec<NoteInput> {
    let mut notes = vault();
    notes.push(note("Views/Kanban.md", 2, "# Kanban\n"));
    notes.push(note("Views/Table.md", 4, "# Table\n"));
    notes.push(note("Views/Projects.base", 1, ""));
    notes
}

/// Formulas that read `this`, shown as columns.
const THIS_FORMULAS: &str = r#"
formulas:
  here_name: 'this.file.name'
  here_path: 'this.file.path'
  here_folder: 'this.file.folder'
  here_ext: 'this.file.ext'
  here_status: 'this.status'
"#;

#[test]
fn this_is_the_base_file_for_a_saved_base() {
    let source = format!(
        "{THIS_FORMULAS}views:\n  - type: table\n    name: Here\n    filters: 'file.inFolder(this.file.folder)'\n    order: [file.name, formula.here_name, formula.here_path, formula.here_folder, formula.here_ext, formula.here_status]\n"
    );
    let base = Base::parse(&source)
        .unwrap()
        .with_path("Views/Projects.base");
    let result = base.query(0, &views_vault(), NOW);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    let rows = &result.groups[0].rows;
    let paths: Vec<&str> = rows.iter().map(|row| row.path.as_str()).collect();
    assert_eq!(
        paths,
        ["Views/Kanban.md", "Views/Projects.base", "Views/Table.md"]
    );
    // this.file.name, .path, .folder, .ext, and a property on this (null).
    assert_eq!(
        rows[1].cells[1..],
        [
            json!("Projects.base"),
            json!("Views/Projects.base"),
            json!("Views"),
            json!("base"),
            Value::Null,
        ]
    );
}

#[test]
fn this_is_null_without_a_base_file() {
    let source = format!(
        "{THIS_FORMULAS}filters: 'this == null'\nviews:\n  - type: table\n    name: Here\n    order: [file.name, formula.here_name, formula.here_folder]\n"
    );
    // The automatic view and a base with no path have no base file.
    let result = Base::parse(&source).unwrap().query(0, &views_vault(), NOW);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(result.total, views_vault().len());
    let first = &result.groups[0].rows[0];
    assert_eq!(first.cells[1..], [Value::Null, Value::Null]);
}

#[test]
fn a_property_on_this_is_null() {
    let source = format!(
        "{THIS_FORMULAS}filters: 'this.status == null'\nviews:\n  - type: table\n    name: Here\n    order: [file.name, formula.here_status]\n"
    );
    let base = Base::parse(&source)
        .unwrap()
        .with_path("Views/Projects.base");
    let result = base.query(0, &views_vault(), NOW);
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(result.total, views_vault().len());
}

#[test]
fn in_folder_of_null_matches_nothing_and_the_empty_string_is_the_root() {
    let total = |filter: &str| {
        let source = format!("filters: '{filter}'\nviews:\n  - type: table\n    name: T\n");
        let result = Base::parse(&source).unwrap().query(0, &views_vault(), NOW);
        assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
        result.total
    };
    // Null is no folder, including this.file.folder without a base file.
    assert_eq!(total("file.inFolder(null)"), 0);
    assert_eq!(total("file.inFolder(this.file.folder)"), 0);
    // Only an explicit empty string is the vault root.
    assert_eq!(total("file.inFolder(\"\")"), views_vault().len());
    assert_eq!(total("file.inFolder(\"Views\")"), 3);
}

/// One formula over notes that link and embed each other.
fn linked(expr: &str) -> Value {
    let note = |path: &str, text: &str| NoteInput {
        path: path.into(),
        size: 1,
        mtime_ms: Some(NOW - 3 * 86_400_000),
        ctime_ms: None,
        text: text.into(),
    };
    let notes = [
        note(
            "Books/Dune.md",
            "---\nauthor: \"[[Frank Herbert]]\"\nrating: 5\n---\n![[cover.png]] [[People/Frank Herbert]]\n",
        ),
        note(
            "People/Frank Herbert.md",
            "---\nborn: 1920-10-08\nrating: 4\n---\nWrote [[Dune]].\n",
        ),
    ];
    let source = format!(
        "formulas:\n  x: '{}'\nviews:\n  - type: table\n    name: T\n    filters: 'file.name == \"Dune.md\"'\n    order: [formula.x]\n",
        expr.replace('\'', "''")
    );
    // As when the base is embedded in the author's note.
    let base = Base::parse(&source)
        .unwrap()
        .with_path("People/Frank Herbert.md");
    let result = base.query(0, &notes, NOW);
    assert!(
        result.unsupported.is_empty(),
        "{expr}: {:?}",
        result.unsupported
    );
    result.groups[0].rows[0].cells[0].clone()
}

/// The functions of Obsidian's reference that were reported as unsupported,
/// with the reference's own examples where it has them.
#[test]
fn the_rest_of_obsidians_functions() {
    for (expr, expected) in [
        (r#""hello".containsAll("h", "e")"#, json!(true)),
        (r#""hello".containsAny("x", "y", "e")"#, json!(true)),
        (r#""123".repeat(2)"#, json!("123123")),
        (r#""hello".reverse()"#, json!("olleh")),
        (r#""hello world".title()"#, json!("Hello World")),
        (r#""a,b,c,d".split(",", 3)"#, json!(["a", "b", "c"])),
        (r#""a,b,c,d".split(/,/, 3)"#, json!(["a", "b", "c"])),
        (r#""a:b:c:d".replace(/:/, "-")"#, json!("a-b:c:d")),
        (r#""a:b:c:d".replace(/:/g, "-")"#, json!("a-b-c-d")),
        // Every occurrence of a text pattern, not only the first.
        (r#""a:b:c:d".replace(":", "-")"#, json!("a-b-c-d")),
        (
            r#""John Smith".replace(/(\w+) (\w+)/, "$2, $1")"#,
            json!("Smith, John"),
        ),
        (r#"/^a.c$/i.matches("ABC")"#, json!(true)),
        (r#"/a\/[/]/.matches("a//")"#, json!(true)),
        ("6 / 3 / 2", json!(1)),
        (
            r#""example".isType("string") && true.isType("boolean")"#,
            json!(true),
        ),
        (r#"[1, "a"].filter(value.isType("number"))"#, json!([1])),
        (r#"date("2025-01-02 03:04:05").time()"#, json!("03:04:05")),
        (r#"date("2025-01-02 03:04:05").minute"#, json!(4)),
        (r#"(now() - "3 days").relative()"#, json!("3 days ago")),
        (r#"(now() + "1 hour").relative()"#, json!("in 1 hour")),
        (r#"file.mtime.relative()"#, json!("3 days ago")),
        (r#"number(date("1970-01-02"))"#, json!(86_400_000)),
        (
            r#"escapeHTML("<b>&</b>")"#,
            json!("&lt;b&gt;&amp;&lt;/b&gt;"),
        ),
        // A snippet shows its text and never becomes markup.
        (r#"html("<b onclick='x'>bold</b>")"#, json!("bold")),
        ("file.properties.keys()", json!(["author", "rating"])),
        ("file.properties.values().length", json!(2)),
        ("file.embeds", json!(["cover.png"])),
        ("file.file", json!("[[Books/Dune.md|Dune]]")),
        ("file.asLink(\"Read\")", json!("[[Books/Dune.md|Read]]")),
        (r#"link("Dune", "D")"#, json!("[[Dune|D]]")),
        (
            r#"link("https://a.example", "A")"#,
            json!("[A](https://a.example)"),
        ),
        (r#"image("cover.png")"#, json!("![[cover.png]]")),
        (r#"link("[[Frank Herbert]]").linksTo(file)"#, json!(true)),
        (
            r#"file("People/Frank Herbert.md").hasLink(file.file)"#,
            json!(true),
        ),
        ("random() >= 0 && random() < 1", json!(true)),
        // `this` is the note the base is embedded in, with its properties.
        ("author == this", json!(true)),
        ("list(author).contains(this.file)", json!(true)),
        ("file.hasLink(this.file)", json!(true)),
        ("this.rating", json!(4)),
        ("this.file.folder", json!("People")),
    ] {
        assert_eq!(linked(expr), expected, "{expr}");
    }
    assert_eq!(linked("file(author).properties.born"), json!("1920-10-08"));
}

/// Obsidian's own documentation example, with every part it uses.
#[test]
fn obsidians_documentation_example_is_evaluated_in_full() {
    let base = r#"
filters:
  or:
    - file.hasTag("tag")
    - and:
        - file.hasTag("book")
        - file.hasLink("Textbook")
    - not:
        - file.hasTag("book")
        - file.inFolder("Required Reading")
formulas:
  formatted_price: 'if(price, price.toFixed(2) + " dollars")'
  ppu: "(price / age).toFixed(2)"
properties:
  status:
    displayName: Status
summaries:
  customAverage: 'values.mean().round(3)'
views:
  - type: table
    name: "My table"
    limit: 10
    groupBy:
      property: note.age
      direction: DESC
    filters:
      and:
        - 'status != "done"'
        - or:
            - "formula.ppu > 5"
            - "price > 2.1"
    order:
      - file.name
      - note.age
      - formula.ppu
      - formula.formatted_price
    summaries:
      note.age: customAverage
      note.price: Average
"#;
    let note = |path: &str, text: &str| NoteInput {
        path: path.into(),
        size: 1,
        mtime_ms: None,
        ctime_ms: None,
        text: text.into(),
    };
    let result = Base::parse(base).unwrap().query(
        0,
        &[
            note("A.md", "---\nprice: 3\nage: 1\n---\n"),
            note("B.md", "---\nprice: 5\nage: 2\n---\n"),
            note("C.md", "---\nprice: 9\nage: 2\nstatus: done\n---\n"),
        ],
        NOW,
    );
    assert!(result.unsupported.is_empty(), "{:?}", result.unsupported);
    assert_eq!(paths(&result), [vec!["B.md"], vec!["A.md"]]);
    let summaries: Vec<(&str, &Value)> = result
        .summaries
        .iter()
        .map(|summary| (summary.column.as_str(), &summary.value))
        .collect();
    assert_eq!(
        summaries,
        [("note.age", &json!(1.5)), ("note.price", &json!(4))]
    );
}

#[test]
fn group_order_shows_the_listed_groups_in_that_order() {
    let groups = |order: &str| -> Vec<(Value, usize)> {
        query(
            &format!("filters: 'type == \"project\" || type == \"person\"'\nviews:\n  - type: kanban\n    name: B\n    groupBy:\n      property: note.status\n      direction: ASC\n{order}"),
            0,
        )
        .groups
        .into_iter()
        .map(|group| (group.key, group.rows.len()))
        .collect()
    };
    let all = groups("");
    assert_eq!(all.last().unwrap().0, Value::Null);
    let count = |key: Value| all.iter().find(|group| group.0 == key).unwrap().1;
    assert_eq!(
        groups("    groupOrder: [done, null, planned]\n"),
        [
            (json!("done"), count(json!("done"))),
            (Value::Null, count(Value::Null)),
            (json!("planned"), 0),
        ]
    );
    // An empty list hides every group.
    assert_eq!(groups("    groupOrder: []\n"), []);
    // The older hint orders the groups and hides none.
    let hinted = groups("    frostflake:\n      boardColumnOrder: [__UNGROUPED__, done]\n");
    assert_eq!(hinted.len(), all.len());
    assert_eq!((&hinted[0].0, &hinted[1].0), (&Value::Null, &json!("done")));
}

#[test]
fn every_default_summary() {
    let note = |index: usize, text: &str| NoteInput {
        path: format!("{index}.md"),
        size: 1,
        mtime_ms: None,
        ctime_ms: None,
        text: format!("---\n{text}\n---\n"),
    };
    let notes = [
        note(1, "n: 1\nd: 2026-01-01\nc: true\nt: a"),
        note(2, "n: 2\nd: 2026-01-11\nc: false\nt: a"),
        note(3, "n: 6\nd: 2026-01-05\nt: b"),
        note(4, "x: 1"),
    ];
    for (column, name, expected) in [
        ("n", "Average", json!(3)),
        ("n", "Min", json!(1)),
        ("n", "Max", json!(6)),
        ("n", "Sum", json!(9)),
        ("n", "Range", json!(5)),
        ("n", "Median", json!(2)),
        ("d", "Earliest", json!("2026-01-01")),
        ("d", "Latest", json!("2026-01-11")),
        ("d", "Range", json!("10 days")),
        ("c", "Checked", json!(1)),
        ("c", "Unchecked", json!(1)),
        ("t", "Empty", json!(1)),
        ("t", "Filled", json!(3)),
        ("t", "Unique", json!(2)),
        ("x", "Average", json!(1)),
        ("t", "Average", Value::Null),
    ] {
        let base = format!(
            "views:\n  - type: table\n    name: T\n    summaries:\n      note.{column}: {name}\n"
        );
        let result = Base::parse(&base).unwrap().query(0, &notes, NOW);
        assert_eq!(result.summaries[0].value, expected, "{name} of {column}");
    }
    let base = "views:\n  - type: table\n    name: T\n    summaries:\n      note.n: Mystery\n";
    let result = Base::parse(base).unwrap().query(0, &notes, NOW);
    assert_eq!(result.unsupported, ["the summary Mystery"]);
}

#[test]
fn properties_are_listed_with_their_kind_and_values() {
    let result = query("filters: 'type == \"project\"'\n", 0);
    let status = result
        .properties
        .iter()
        .find(|p| p.id == "note.status")
        .unwrap();
    assert_eq!((status.kind, status.count), ("text", 3));
    assert_eq!(status.values, ["done", "active"]);
    let kind = |id: &str| result.properties.iter().find(|p| p.id == id).unwrap().kind;
    assert_eq!(kind("note.due"), "date");
    assert_eq!(kind("note.priority"), "number");
    assert_eq!(kind("note.tags"), "tags");
}

#[test]
fn a_calendar_keeps_its_dates_when_no_column_shows_them() {
    let base = Base::parse(
        "views:\n  - type: table\n    name: Plan\n    order:\n      - file.name\n    frostflake:\n      render: calendar\n      dateField: note.due\n",
    )
    .unwrap();
    let result = base.query(0, &[note("A.md", 0, "---\ndue: 2026-12-24\n---\n")], 0);
    assert_eq!(result.columns.len(), 1);
    let row = &result.groups[0].rows[0];
    assert_eq!(row.cells.len(), 1);
    assert_eq!(row.fields["note.due"], "2026-12-24");
}

#[test]
fn a_view_has_fifty_thousand_rows_and_counts_all() {
    let notes: Vec<NoteInput> = (0..50_003)
        .map(|at| note(&format!("{at:05}.md"), 0, ""))
        .collect();
    let shown = |limit: &str| {
        let base = Base::parse(&format!(
            "views:\n  - type: table\n    name: All\n{limit}    sort:\n      - property: file.name\n"
        ))
        .unwrap();
        let result = base.query(0, &notes, NOW);
        (
            result.total,
            result
                .groups
                .iter()
                .map(|group| group.rows.len())
                .sum::<usize>(),
        )
    };
    assert_eq!(shown(""), (50_003, 50_000));
    assert_eq!(shown("    limit: 60000\n"), (50_003, 50_000));
    assert_eq!(shown("    limit: 7\n"), (50_003, 7));
}
