//! The packed, paged evaluator against the one that held every row.

use proptest::prelude::*;
use serde_json::json;

use super::*;

const NOW: i64 = 1_767_000_000_000;

fn note(path: &str, text: &str) -> NoteInput {
    NoteInput {
        path: path.into(),
        size: text.len() as u64,
        mtime_ms: Some(NOW - 86_400_000 * (path.len() as i64 % 40)),
        ctime_ms: (!path.len().is_multiple_of(3)).then_some(NOW - 86_400_000 * 50),
        text: text.into(),
    }
}

/// The order rows are in: notes first, each by path.
fn in_order(mut notes: Vec<NoteInput>) -> Vec<NoteInput> {
    notes.sort_by_key(|note| {
        (
            !note.path.to_ascii_lowercase().ends_with(".md"),
            note.path.clone(),
        )
    });
    notes.dedup_by(|a, b| a.path == b.path);
    notes
}

fn same(source: &str, notes: &[NoteInput]) -> Result<(), TestCaseError> {
    let base = Base::parse(source).unwrap().with_path("Folder/a.md");
    for view in 0..base.views.len() {
        let now = base.query(view, notes, NOW);
        let before = reference::query(&base, view, notes, NOW);
        prop_assert_eq!(&now, &before, "view {} of\n{}", view, source);
        paged_alike(source, view, notes, &now)?;
    }
    Ok(())
}

/// The rows taken a few at a time are the rows given all at once.
fn paged_alike(
    source: &str,
    view: usize,
    notes: &[NoteInput],
    whole: &QueryResult,
) -> Result<(), TestCaseError> {
    let rows = Rows::of_notes(notes);
    let views = Views::default();
    let asked = Asked {
        source: Some(source),
        this: Some("Folder/a.md"),
    };
    let moment = Moment {
        now_ms: NOW,
        offset_ms: 0,
    };
    let ask = Ask {
        view,
        rows: 3,
        properties: true,
        groups: 2,
        ..Ask::default()
    };
    let answer = views.ask(asked, &rows, &ask, moment, &|| false).unwrap();
    prop_assert_eq!(answer.total, whole.total);
    prop_assert_eq!(&answer.summaries, &whole.summaries);
    prop_assert_eq!(&answer.unsupported, &whole.unsupported);
    prop_assert_eq!(&answer.properties, &whole.properties);
    prop_assert_eq!(answer.group_count, whole.groups.len());
    let id = answer.id.unwrap();
    let heads = views
        .page(
            &id,
            &PageAsk {
                groups: Some(Span {
                    from: 0,
                    count: 1000,
                }),
                ..PageAsk::default()
            },
        )
        .unwrap()
        .groups;
    let mut paths = Vec::new();
    for (at, group) in whole.groups.iter().enumerate() {
        prop_assert_eq!(&heads[at].key, &group.key);
        prop_assert_eq!(heads[at].count, group.rows.len());
        let mut got = Vec::new();
        for from in (0..group.rows.len()).step_by(2) {
            let ask = PageAsk {
                windows: vec![Window {
                    group: at,
                    from,
                    count: 2,
                }],
                ..PageAsk::default()
            };
            got.extend(views.page(&id, &ask).unwrap().windows.remove(0).rows);
        }
        prop_assert_eq!(&got, &group.rows);
        for (place, row) in group.rows.iter().enumerate() {
            paths.push(row.path.clone());
            let ask = PageAsk {
                row: Some(row.path.clone()),
                ..PageAsk::default()
            };
            let found = views.page(&id, &ask).unwrap().row.unwrap();
            // A note in the groups of several links is found where it stands first.
            let first = whole.groups.iter().enumerate().find_map(|(at, group)| {
                let place = group.rows.iter().position(|other| other.path == row.path)?;
                Some((at, place))
            });
            prop_assert!(first <= Some((at, place)));
            prop_assert_eq!(Some((found.group, found.at)), first);
            prop_assert_eq!(&found.row, row);
        }
    }
    let ask = PageAsk {
        paths: Some(Span {
            from: 0,
            count: 1000,
        }),
        ..PageAsk::default()
    };
    prop_assert_eq!(views.page(&id, &ask).unwrap().paths, paths);
    let every: Vec<_> = whole
        .groups
        .iter()
        .enumerate()
        .flat_map(|(at, group)| {
            group
                .rows
                .iter()
                .enumerate()
                .map(move |(place, row)| (at, place, &group.key, row))
        })
        .collect();
    let uses = views
        .page(
            &id,
            &PageAsk {
                uses: true,
                ..PageAsk::default()
            },
        )
        .unwrap()
        .uses;
    for (at, column) in whole.columns.iter().enumerate() {
        let mut counted: std::collections::BTreeMap<String, usize> = Default::default();
        let mut filled = 0;
        for (_, _, _, row) in &every {
            let items = match &row.cells[at] {
                serde_json::Value::Null => vec![],
                serde_json::Value::Array(items) => items.clone(),
                value if value == "" => vec![],
                value => vec![value.clone()],
            };
            filled += usize::from(!items.is_empty());
            let texts = items.iter().map(|item| {
                item.as_str()
                    .map_or_else(|| item.to_string(), str::to_owned)
            });
            for text in texts.collect::<std::collections::BTreeSet<_>>() {
                *counted.entry(text).or_default() += 1;
            }
        }
        let mut values: Vec<_> = counted.into_iter().collect();
        values.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        prop_assert_eq!(
            (&uses[at].column, uses[at].filled, &uses[at].values),
            (&column.id, filled, &values)
        );
    }
    for from in 0..every.len() {
        let ask = PageAsk {
            rows: Some(Span { from, count: 3 }),
            ..PageAsk::default()
        };
        let parts = views.page(&id, &ask).unwrap().rows;
        let got: Vec<_> = parts
            .iter()
            .flat_map(|part| {
                part.rows
                    .iter()
                    .enumerate()
                    .map(move |(at, row)| (part.group, part.from + at, &part.key, row))
            })
            .collect();
        prop_assert_eq!(&got[..], &every[from..every.len().min(from + 3)]);
    }
    Ok(())
}

fn value() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "",
        "Done",
        "done",
        "doing",
        "3",
        "-7",
        "2.5",
        "true",
        "false",
        "2026-01-05",
        "2026-01-05T10:30",
        "\"[[a]]\"",
        "\"[[A]]\"",
        "\"[[Folder/a|x]]\"",
        "[one, two]",
        "[two]",
        "[]",
        "{x: 1}",
        "\"[[b#h]]\"",
        "Émile",
        "émile",
        "\"2026-01-05 \"",
        "18446744073709551615",
        "\"[[2026-01-05]]\"",
    ])
}

fn notes() -> impl Strategy<Value = Vec<NoteInput>> {
    let path = prop::sample::select(vec![
        "a.md",
        "b.md",
        "B.md",
        "Folder/a.md",
        "Folder/Deep/c.md",
        "Émile.md",
        "émile.md",
        "zoo/A.md",
        "2026-01-05.md",
        "202612240905.md",
        "pic.png",
        "zoo/data.csv",
        "x.MD",
        "noext",
    ]);
    let property = (
        prop::sample::select(vec![
            "status", "due", "n", "tags", "aliases", "type", "title",
        ]),
        value(),
    );
    let one = (
        path,
        prop::collection::vec(property, 0..6),
        prop::sample::select(vec![
            "",
            "See [[a]] and ![[pic.png]].",
            "#work [[Folder/a]] [[nick]]",
            "[[b.md]] #work/deep",
            "[[É]] [[2026-01-05]]",
        ]),
    );
    prop::collection::vec(one, 0..14).prop_map(|all| {
        in_order(
            all.into_iter()
                .map(|(path, properties, body)| {
                    let mut seen = std::collections::BTreeSet::new();
                    let head: String = properties
                        .into_iter()
                        .filter(|(key, _)| seen.insert(*key))
                        .map(|(key, value)| format!("{key}: {value}\n"))
                        .collect();
                    note(
                        path,
                        &if head.is_empty() {
                            body.to_owned()
                        } else {
                            format!("---\n{head}---\n{body}\n")
                        },
                    )
                })
                .collect(),
        )
    })
}

fn base() -> impl Strategy<Value = String> {
    let filter = prop::sample::select(vec![
        "",
        "status == \"done\"",
        "status != \"done\"",
        "file.hasTag(\"work\")",
        "file.hasLink(\"a\")",
        "n > 2",
        "due < today()",
        "file.ext == \"md\"",
        "file.inFolder(\"Folder\")",
        "file.backlinks.length > 0",
        "nonsense(1)",
        "note[\"status\"]",
        "formula.twice > 3",
        "this.file.hasLink(file)",
        "file.hasProperty(\"n\")",
        "status.length > 2 &&",
        "file(\"nick\").name == file.name",
        "link(\"b\").asFile().properties.n == 3",
    ]);
    let id = || {
        prop::sample::select(vec![
            "file.name",
            "status",
            "note.due",
            "n",
            "file.mtime",
            "formula.twice",
            "formula.bad",
            "file.links",
            "file.backlinks",
            "tags",
            "file.file",
            "formula.other",
            "file.tags",
            "file.folder",
            "file.embeds",
            "file.what",
            "type",
        ])
    };
    let ways = prop::sample::select(vec!["ASC", "DESC"]);
    let summary = prop::sample::select(vec![
        "Average", "Unique", "Filled", "own", "wrong", "Nope", "Earliest",
    ]);
    let layout = prop::sample::select(vec!["table", "kanban", "calendar", "timeline", "strange"]);
    let view = (
        layout, filter.clone(), prop::collection::vec(id(), 0..5), prop::collection::vec((id(), ways.clone()), 0..3),
        prop::option::of((id(), ways)), prop::option::of(0usize..6), prop::option::of((id(), summary)), 0..4,
    ).prop_map(|(layout, filter, order, sort, group, limit, summary, extra)| {
        let mut out = format!("  - type: {layout}\n    name: V\n");
        if !filter.is_empty() { out += &format!("    filters:\n      or:\n        - {}\n        - n == 3\n", yaml_scalar(filter)); }
        if !order.is_empty() { out += "    order:\n"; for id in order { out += &format!("      - {id}\n"); } }
        if !sort.is_empty() { out += "    sort:\n"; for (id, way) in sort { out += &format!("      - property: {id}\n        direction: {way}\n"); } }
        if let Some((id, way)) = group { out += &format!("    groupBy:\n      property: {id}\n      direction: {way}\n"); }
        if let Some(limit) = limit { out += &format!("    limit: {limit}\n"); }
        if let Some((id, name)) = summary { out += &format!("    summaries:\n      {id}: {name}\n"); }
        if extra == 1 { out += "    groupOrder:\n      - done\n      - 3\n      - Missing\n"; }
        if extra == 2 { out += "    frostflake:\n      dateField: due\n      endField: file.mtime\n      boardColumnOrder: [doing, __UNGROUPED__, 3]\n"; }
        out
    });
    (filter, prop::collection::vec(view, 1..3)).prop_map(|(filter, views)| {
        let mut out = String::new();
        if !filter.is_empty() { out += &format!("filters:\n  and:\n    - {}\n", yaml_scalar(filter)); }
        out += "formulas:\n  twice: n * 2\n  bad: status.nothing()\n  other: file.backlinks.map(value.asFile().name)\n";
        out += "summaries:\n  own: values.length\n  wrong: values.nothing()\nviews:\n";
        out + &views.concat()
    })
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 1500, ..ProptestConfig::default() })]

    #[test]
    fn a_view_is_what_it_was_when_every_row_was_held(notes in notes(), base in base()) {
        same(&base, &notes)?;
    }

    #[test]
    fn the_automatic_base_is_what_it_was(notes in notes()) {
        let mut owned = ParsedRows::with_capacity(notes.len());
        let before = reference::automatic(&RowRef::from_inputs(&notes, &mut owned));
        let now = Base::automatic(&Rows::of_notes(&notes));
        prop_assert_eq!(format!("{now:?}"), format!("{before:?}"));
    }

    /// Rows that were changed one after another are the rows of what is there now.
    #[test]
    fn changed_rows_are_as_good_as_new(steps in prop::collection::vec((notes(), prop::sample::select(vec!["a.md", "b.md", "pic.png", ""])), 1..6), base in base()) {
        let mut rows = Rows::default();
        let mut there: BTreeMap<String, NoteInput> = BTreeMap::new();
        for (new, gone) in steps {
            let _ = rows.by_name();
            let mut packer = Packer::default();
            for note in &new { packer.add_text(note, 7); there.insert(note.path.clone(), note.clone()); }
            let gone: Vec<&str> = if new.iter().any(|note| note.path == gone) { vec![] } else { vec![gone] };
            for path in &gone { there.remove(*path); }
            rows.change(&gone, [packer]);
        }
        let notes = in_order(there.into_values().collect());
        prop_assert_eq!(rows.paths().collect::<Vec<_>>(), notes.iter().map(|note| note.path.as_str()).collect::<Vec<_>>());
        let base = Base::parse(&base).unwrap();
        prop_assert_eq!(base.query_rows(0, &rows, NOW, 0), base.query(0, &notes, NOW));
        prop_assert!(rows.slots() <= 3 * 1024, "{} slots for {} rows", rows.slots(), rows.len());
    }
}

/// Enough rows for several pieces and threads.
fn many(count: usize) -> Vec<NoteInput> {
    in_order(
        (0..count)
            .map(|n| {
                note(
                    &format!("n/{} {n}.md", ["b", "A", "c", "É"][n % 4]),
                    &format!(
                        "---\nstatus: {}\nn: {}\ndue: 2026-{:02}-{:02}\nid: v{n}\n---\n[[b {}]]\n",
                        ["done", "todo", "Doing"][n % 3],
                        n % 17,
                        n % 12 + 1,
                        n % 28 + 1,
                        (n / 4) * 4,
                    ),
                )
            })
            .collect(),
    )
}

const WIDE: &str = "views:\n  - type: table\n    name: T\n    order: [file.name, status, n, file.backlinks]\n    sort:\n      - property: n\n        direction: DESC\n    groupBy: status\n    summaries:\n      n: Sum\n  - type: table\n    name: N\n    sort:\n      - property: file.name\n        direction: DESC\n  - type: table\n    name: C\n    frostflake: {render: calendar, dateField: due}\n";

#[test]
fn many_rows_on_many_threads_are_the_same() {
    let notes = many(9_000);
    let base = Base::parse(WIDE).unwrap();
    for view in [1, 2] {
        assert_eq!(
            base.query(view, &notes, NOW),
            reference::query(&base, view, &notes, NOW)
        );
    }
    let few = many(2_500);
    assert_eq!(
        base.query(0, &few, NOW),
        reference::query(&base, 0, &few, NOW)
    );
}

fn ask(views: &Views, rows: &Rows, ask: &Ask) -> Answer {
    let moment = Moment {
        now_ms: NOW,
        offset_ms: 0,
    };
    views
        .ask(
            Asked {
                source: Some(WIDE),
                this: None,
            },
            rows,
            ask,
            moment,
            &|| false,
        )
        .unwrap()
}

#[test]
fn a_search_keeps_the_rows_a_person_sees_the_words_in() {
    let notes = vec![
        note("202612240905.md", "---\ntitle: Skating\n---\n"),
        note("a.md", "---\nstatus: \"[[202612240905]]\"\n---\n"),
        note("b.md", "---\nstatus: \"[[c|Rink]]\"\nn: 12\n---\n"),
        note("c.md", "---\nstatus: ÉTÉ\n---\n"),
    ];
    let rows = Rows::of_notes(&notes);
    let views = Views::default();
    for (words, found) in [
        ("skating", vec!["a.md"]),
        ("rink", vec!["b.md"]),
        ("[[", vec![]),
        ("été", vec!["c.md"]),
        ("12", vec!["b.md", "202612240905.md"]),
        (" ", vec!["b.md", "a.md", "202612240905.md", "c.md"]),
    ] {
        let answer = ask(
            &views,
            &rows,
            &Ask {
                search: words.into(),
                rows: 10,
                ..Ask::default()
            },
        );
        let mut paths: Vec<String> = answer
            .groups
            .iter()
            .flat_map(|group| &group.rows)
            .map(|row| row.path.clone())
            .collect();
        paths.sort();
        let mut found: Vec<String> = found.into_iter().map(str::to_owned).collect();
        found.sort();
        assert_eq!(
            (paths, answer.shown, answer.total),
            (found.clone(), found.len(), 4),
            "{words}"
        );
        assert!(answer.groups.iter().all(|group| group.count > 0));
    }
}

#[test]
fn a_calendar_gives_days_and_a_count_for_each() {
    let rows = Rows::of_notes(&many(3_000));
    let views = Views::default();
    let answer = ask(
        &views,
        &rows,
        &Ask {
            view: 2,
            ..Ask::default()
        },
    );
    let dates = answer.dates.unwrap();
    assert_eq!((dates.dated, dates.undated), (3_000, 0));
    assert_eq!(
        (dates.first.as_deref(), dates.last.as_deref()),
        (Some("2026-01-01"), Some("2026-12-28"))
    );
    let days = Days {
        from: "2026-03-01".into(),
        to: "2026-03-31".into(),
        each: 2,
    };
    let page = views
        .page(
            &answer.id.unwrap(),
            &PageAsk {
                days: Some(days),
                ..PageAsk::default()
            },
        )
        .unwrap();
    assert!(
        page.days
            .iter()
            .all(|day| day.rows.len() == 2 && day.count > 2)
    );
    let march = many(3_000)
        .iter()
        .filter(|note| note.text.contains("due: 2026-03-"))
        .count();
    assert_eq!(page.days.iter().map(|day| day.count).sum::<usize>(), march);
}

#[test]
fn an_answer_stays_as_it_was_while_the_notes_change() {
    let mut rows = Rows::of_notes(&many(2_000));
    let views = Views::default();
    let first = ask(
        &views,
        &rows,
        &Ask {
            view: 1,
            rows: 1,
            ..Ask::default()
        },
    );
    let top = first.groups[0].rows[0].path.clone();
    rows.change(&[&top], []);
    let second = ask(
        &views,
        &rows,
        &Ask {
            view: 1,
            rows: 1,
            ..Ask::default()
        },
    );
    assert_eq!((first.total, second.total), (2_000, 1_999));
    assert_ne!(second.groups[0].rows[0].path, top);
    let again = views.page(
        &first.id.unwrap(),
        &PageAsk {
            windows: vec![Window {
                group: 0,
                from: 0,
                count: 1,
            }],
            ..PageAsk::default()
        },
    );
    assert_eq!(again.unwrap().windows[0].rows[0].path, top);
    assert_eq!(views.page("none", &PageAsk::default()), None);
}

#[test]
fn the_order_is_another_one_only_when_rows_are_or_move() {
    let mut notes = many(3_000);
    let source = "views:\n  - type: table\n    order: [file.name, n]\n    sort:\n      - property: n\n        direction: ASC\n";
    let order = |notes: &[NoteInput]| {
        let asked = Asked {
            source: Some(source),
            this: None,
        };
        let views = Views::default();
        views
            .ask(
                asked,
                &Rows::of_notes(notes),
                &Ask::default(),
                Moment {
                    now_ms: NOW,
                    offset_ms: 0,
                },
                &|| false,
            )
            .unwrap()
            .order
    };
    let first = order(&notes);
    notes[7].text.push_str("\nmore words\n");
    assert_eq!(order(&notes), first);
    let last = notes.len() - 1;
    let texts = (notes[0].text.clone(), notes[last].text.clone());
    (notes[0].text, notes[last].text) = (texts.1, texts.0);
    assert_ne!(order(&notes), first);
}

#[test]
fn the_clock_makes_a_new_answer_only_where_it_is_asked() {
    let rows = Rows::of_notes(&many(200));
    let views = Views::default();
    for (filter, minute, day) in [
        ("n > 2", true, true),
        ("due < today()", true, false),
        ("file.mtime < now()", false, false),
    ] {
        let source = format!("filters: {filter}\n");
        let id = |now_ms| {
            let asked = Asked {
                source: Some(&source),
                this: None,
            };
            views
                .ask(
                    asked,
                    &rows,
                    &Ask::default(),
                    Moment {
                        now_ms,
                        offset_ms: 0,
                    },
                    &|| false,
                )
                .unwrap()
                .id
        };
        let first = id(NOW);
        assert_eq!(
            (id(NOW + 60_000) == first, id(NOW + 86_400_000) == first),
            (minute, day),
            "{filter}"
        );
    }
}

#[test]
fn a_question_that_is_withdrawn_ends() {
    let rows = Rows::of_notes(&many(6_000));
    let views = Views::default();
    let looks = std::sync::atomic::AtomicUsize::new(0);
    let moment = Moment {
        now_ms: NOW,
        offset_ms: 0,
    };
    let asked = Asked {
        source: Some(WIDE),
        this: None,
    };
    let refused = views
        .ask(asked, &rows, &Ask::default(), moment, &|| {
            looks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) > 2
        })
        .unwrap_err();
    assert_eq!(refused, Refused::Stopped);
    // Not every piece was looked at, and the next question is not in its way.
    assert!(looks.into_inner() < 20);
    assert_eq!(
        ask(
            &views,
            &rows,
            &Ask {
                rows: 5,
                ..Ask::default()
            }
        )
        .total,
        6_000
    );
}

#[test]
fn values_come_back_as_they_were_packed() {
    let text = "---\na: 18446744073709551615\nb: -9223372036854775808\nc: 1.5e300\nd: [1, [2, {e: null}], \"\"]\nf: {g: true}\nh: ~\n---\n";
    let notes = [note("a.md", text)];
    let mut owned = ParsedRows::with_capacity(1);
    let was = RowRef::from_inputs(&notes, &mut owned)[0]
        .properties
        .clone();
    let rows = Rows::of_notes(&notes);
    rows.with(0, 0, |row| assert_eq!(row.properties, &was));
    assert_eq!(was["d"], json!([1, [2, {"e": null}], ""]));
}

#[test]
fn values_that_are_equal_are_looked_for_together() {
    let texts = [
        "a",
        "A",
        "[[a]]",
        "[[A]]",
        "[[a|x]]",
        "[[F/a#h]]",
        "F/a",
        "f/A.md",
        "a.MD.md",
        "2026-01-05",
        "[[2026-01-05]]",
        " 2026-01-05",
        "2026-01-05T00:00",
        "[[2026-01-05t00:00]]",
        "É",
        "[[é]]",
        "",
        "3",
        "a/",
        "![[a]]",
    ];
    let mut values: Vec<Value> = texts
        .iter()
        .map(|text| Value::Text((*text).to_owned()))
        .collect();
    values.extend(
        [
            "a.md",
            "F/a.md",
            "f/A.MD",
            "2026-01-05.md",
            "F/2026-01-05T00:00.md",
            "É.md",
            "pic.png",
        ]
        .map(|path| Value::File(path.to_owned())),
    );
    values.extend(
        ["2026-01-05", "2026-01-05T00:00", "2026-01-05T09:00"]
            .map(|text| parse_date(text).unwrap()),
    );
    values.extend([
        Value::Null,
        Value::Bool(true),
        Value::Number(3.0),
        Value::Number(0.0),
        Value::Number(-0.0),
    ]);
    let lists: Vec<Value> = values
        .iter()
        .map(|value| Value::List(vec![value.clone()]))
        .collect();
    values.extend(lists);
    let mut pairs = 0;
    for a in &values {
        for b in &values {
            if equal(a, b) {
                pairs += 1;
                assert_eq!(window::group_mark(a), window::group_mark(b), "{a:?} {b:?}");
            }
        }
    }
    assert!(pairs > values.len() + 40, "{pairs}");
}

/// A meeting stands under each person it names, and is still one meeting:
/// counted, summed up and found once, with its whole value to write back.
#[test]
fn several_links_put_a_note_in_each_group() {
    let meeting = |path: &str, who: &str, minutes: u32| {
        note(path, &format!("---\nminutes: {minutes}\nwho:{who}\n---\n"))
    };
    let notes = in_order(vec![
        meeting("a.md", "\n  - \"[[People/Ada|Ada]]\"\n  - \"[[Bo]]\"", 10),
        meeting("b.md", "\n  - \"[[bo]]\"\n  - \"[[Bo]]\"\n  - Someone", 20),
        meeting("c.md", " []", 30),
        meeting("d.md", "\n  - red\n  - blue", 40),
    ]);
    let source = "views:\n  - type: table\n    name: T\n    order: [file.name]\n    groupBy: who\n    summaries:\n      minutes: Sum\n";
    let rows = Rows::of_notes(&notes);
    let views = Views::default();
    let answer = views
        .ask(
            Asked {
                source: Some(source),
                this: None,
            },
            &rows,
            &Ask {
                rows: 10,
                ..Ask::default()
            },
            Moment {
                now_ms: NOW,
                offset_ms: 0,
            },
            &|| false,
        )
        .unwrap();
    let mut groups: Vec<(Json, Vec<&str>)> = answer
        .groups
        .iter()
        .map(|group| {
            let paths = group.rows.iter().map(|row| row.path.as_str());
            (group.key.clone(), paths.collect())
        })
        .collect();
    groups.sort_by_key(|(key, _)| key.to_string());
    assert_eq!(
        groups,
        [
            (json!("Someone"), vec!["b.md"]),
            (json!("[[Bo]]"), vec!["a.md", "b.md"]),
            (json!("[[People/Ada|Ada]]"), vec!["a.md"]),
            (json!(["red", "blue"]), vec!["d.md"]),
            (Json::Null, vec!["c.md"]),
        ]
    );
    assert_eq!((answer.total, answer.shown, answer.notes), (4, 6, 4));
    assert_eq!(answer.summaries[0].value, json!(100));
    let ada = &answer
        .groups
        .iter()
        .find(|group| group.key == json!("[[People/Ada|Ada]]"));
    assert_eq!(
        ada.unwrap().rows[0].fields["who"],
        json!(["[[People/Ada|Ada]]", "[[Bo]]"])
    );
}

/// The host gives a canvas or table with the text of its properties; what is
/// in any other file is never read as such.
#[test]
fn a_canvas_or_table_shows_the_properties_it_came_with() {
    let text = "---\nstatus: open\n---\n";
    let notes = [
        note("Map.canvas", text),
        note("Data.csv", text),
        note("Paper.pdf", text),
    ];
    let source =
        "filters: status == \"open\"\nviews:\n  - type: table\n    order: [file.name, status]\n";
    let found = Base::parse(source).unwrap().query(0, &notes, 0);
    let paths: Vec<&str> = found
        .groups
        .iter()
        .flat_map(|group| &group.rows)
        .map(|row| row.path.as_str())
        .collect();
    assert_eq!(paths, ["Data.csv", "Map.canvas"]);
}
