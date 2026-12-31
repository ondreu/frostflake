//! The search people use: what it finds, in which order, and what it shows.

use pkm_retrieval::find::{FindFile, FindIndex, FindPage, FindRequest, FoundBy, NoteHit, Place};
use pkm_retrieval::search::{SearchCriteria, SearchError};

const NOTES: &[(&str, &str)] = &[
    (
        "Projects/Glacier.md",
        "---\ntype: Project\nstatus: in progress\nauthor: \"[[Ada Lovelace]]\"\ntags: [research/ice]\ncreated: 2026-11-02\nupdated: 2026-12-20T08:15\n---\n# Glacier\n\nThe drill reached the old ice.\n\n## Costs\n\n- [ ] Pay for the **pump** and see [[Pump manual|the manual]]\n",
    ),
    (
        "Pump manual.md",
        "---\ntype: Source\nstatus: done\n---\n# Pump manual\n\nPumps are noisy at 10:30.\nA second line about the pump.\n",
    ),
    (
        "Café sources.md",
        "# Where to read\n\nZoë met Ada at the café. #reading\n",
    ),
    (
        "Daily/2026-12-05.md",
        "Bought a glacier print and stories.\n",
    ),
];

fn index(files: &[(&str, &str)]) -> FindIndex {
    let mut index = FindIndex::new();
    for (path, source) in files {
        index.upsert(FindFile {
            path,
            source: Some(source),
            modified: None,
        });
    }
    index
}

fn ask(index: &FindIndex, query: &str) -> FindPage {
    index
        .find(
            &FindRequest {
                query: query.into(),
                ..FindRequest::default()
            },
            |_| true,
        )
        .unwrap()
}

fn paths(page: &FindPage) -> Vec<&str> {
    page.hits.iter().map(|hit| hit.path.as_str()).collect()
}

/// The marked parts of an excerpt, cut the way a browser does.
fn marked(hit: &NoteHit) -> Vec<String> {
    let units: Vec<u16> = hit.excerpt.encode_utf16().collect();
    hit.marks
        .iter()
        .map(|(from, to)| String::from_utf16(&units[*from..*to]).unwrap())
        .collect()
}

#[test]
fn a_note_is_found_by_text_name_heading_tag_property_and_folder() {
    let index = index(NOTES);
    for (query, path, place) in [
        ("drill", "Projects/Glacier.md", Place::Text),
        ("costs", "Projects/Glacier.md", Place::Heading),
        ("research", "Projects/Glacier.md", Place::Property),
        ("lovelace", "Projects/Glacier.md", Place::Property),
        ("where read", "Café sources.md", Place::Heading),
        ("daily", "Daily/2026-12-05.md", Place::Name),
        ("2026-12-05", "Daily/2026-12-05.md", Place::Name),
    ] {
        let page = ask(&index, query);
        assert_eq!(page.hits[0].path, path, "{query}");
        assert_eq!(page.hits[0].place, place, "{query}");
        assert_eq!(page.hits[0].by, FoundBy::Words);
    }
}

#[test]
fn a_word_is_found_while_it_is_typed_in_any_case_accent_or_form() {
    let index = index(NOTES);
    for query in ["dri", "DRILL", "drills"] {
        assert_eq!(
            paths(&ask(&index, query)),
            ["Projects/Glacier.md"],
            "{query}"
        );
    }
    assert_eq!(paths(&ask(&index, "cafe zoe")), ["Café sources.md"]);
    assert_eq!(paths(&ask(&index, "story")), ["Daily/2026-12-05.md"]);
    // The rare form of a word finds the common one and the other way round.
    assert_eq!(ask(&index, "pumps").total, 2);
}

#[test]
fn the_passage_is_in_reading_form_with_its_words_marked_and_its_place() {
    let index = index(NOTES);
    let page = ask(&index, "pump pay");
    let hit = &page.hits[0];
    assert_eq!(hit.excerpt, "Pay for the pump and see the manual");
    assert_eq!(marked(hit), ["Pay", "pump"]);
    assert_eq!(hit.headings, ["Costs"]);
    assert_eq!(hit.start_byte, NOTES[0].1.find("- [ ] Pay").unwrap());
    // UTF-16 ranges: an emoji before the word counts as two.
    let emoji = [("A.md", "👋🏽 Zoë waves\n")];
    let page = ask(&self::index(&emoji), "zoe");
    assert_eq!(marked(&page.hits[0]), ["Zoë"]);
}

#[test]
fn a_long_line_is_cut_around_the_first_marked_word() {
    let long = format!(
        "{} needle {}\n",
        "filler ".repeat(200),
        "after ".repeat(200)
    );
    let page = ask(&index(&[("Long.md", &long)]), "needle");
    let hit = &page.hits[0];
    assert!(hit.excerpt.chars().count() <= 224, "{}", hit.excerpt.len());
    assert!(hit.excerpt.starts_with('…') && hit.excerpt.ends_with('…'));
    assert_eq!(marked(hit), ["needle"]);
}

#[test]
fn a_link_in_a_passage_shows_the_name_and_not_the_folder() {
    let hit = |note, words| {
        ask(&index(&[("A.md", note)]), words).hits[0]
            .excerpt
            .clone()
    };
    assert_eq!(
        hit("See [[Projects/Old/Vega]] first\n", "vega"),
        "See Vega first"
    );
    assert_eq!(
        hit("See [[/Vega#a/b]] first\n", "vega"),
        "See Vega › a/b first"
    );
    assert_eq!(
        hit("See [[Projects/Vega|the plan]] first\n", "plan"),
        "See the plan first"
    );
}

#[test]
fn a_match_hidden_by_reading_form_shows_the_line_as_written() {
    let page = ask(
        &index(&[("A.md", "See [the site](https://zebra.example/)\n")]),
        "zebra",
    );
    assert_eq!(marked(&page.hits[0]), ["zebra"]);
}

#[test]
fn properties_and_tags_in_the_query_narrow_it() {
    let index = index(NOTES);
    assert_eq!(paths(&ask(&index, "status:done")), ["Pump manual.md"]);
    assert_eq!(
        paths(&ask(&index, "status:\"in progress\"")),
        ["Projects/Glacier.md"]
    );
    assert_eq!(
        paths(&ask(&index, "status:prog pump")),
        ["Projects/Glacier.md"]
    );
    assert_eq!(paths(&ask(&index, "Author:ada")), ["Projects/Glacier.md"]);
    assert_eq!(paths(&ask(&index, "#research")), ["Projects/Glacier.md"]);
    assert_eq!(paths(&ask(&index, "tag:reading zoe")), ["Café sources.md"]);
    // A key alone asks which notes have it.
    assert_eq!(ask(&index, "status:").total, 2);
    let page = ask(&index, "status:done");
    assert_eq!(page.hits[0].excerpt, "status: done");
    assert_eq!(marked(&page.hits[0]), ["status", "done"]);
    // No note has the key "10", so a time is only words.
    assert_eq!(paths(&ask(&index, "10:30")), ["Pump manual.md"]);
}

#[test]
fn names_come_first_then_the_better_text() {
    let index = index(NOTES);
    assert_eq!(
        paths(&ask(&index, "glacier")),
        ["Projects/Glacier.md", "Daily/2026-12-05.md"]
    );
    assert_eq!(paths(&ask(&index, "pump"))[0], "Pump manual.md");
    // Equal names: the one opened last is first.
    let twins = self::index(&[("A/Plan.md", "x"), ("B/Plan.md", "x")]);
    let request = FindRequest {
        query: "plan".into(),
        recent: vec!["B/Plan.md".into()],
        ..FindRequest::default()
    };
    assert_eq!(
        twins.find(&request, |_| true).unwrap().hits[0].path,
        "B/Plan.md"
    );
}

#[test]
fn the_passage_says_what_the_name_does_not() {
    let index = index(&[(
        "Glacier report.md",
        "# Glacier report\n\nThe hut was the base camp.\n\nThe glacier is thinner.\n",
    )]);
    assert_eq!(
        ask(&index, "glacier hut").hits[0].excerpt,
        "The hut was the base camp."
    );
    assert_eq!(
        ask(&index, "glacier").hits[0].excerpt,
        "The glacier is thinner."
    );
}

#[test]
fn every_word_must_be_in_a_note_unless_no_note_has_them_all() {
    let index = index(NOTES);
    let page = ask(&index, "ice pump");
    assert_eq!(paths(&page), ["Projects/Glacier.md"]);
    assert!(!page.partial);
    let page = ask(&index, "how noisy is the unicorn");
    assert_eq!(paths(&page), ["Pump manual.md"]);
    assert!(page.partial, "says that no note has every word");
    assert_eq!(ask(&index, "unicorn").total, 0);
}

#[test]
fn a_file_that_is_no_note_is_found_by_name_and_letters_in_order_are_a_last_resort() {
    let mut index = index(NOTES);
    index.upsert(FindFile {
        path: "Data/Budget 2026.csv",
        source: None,
        modified: None,
    });
    assert_eq!(paths(&ask(&index, "budget")), ["Data/Budget 2026.csv"]);
    assert_eq!(paths(&ask(&index, "udge")), ["Data/Budget 2026.csv"]);
    assert_eq!(paths(&ask(&index, "prjglcr")), ["Projects/Glacier.md"]);
    // A filter only notes can meet leaves it out.
    let page = index
        .find(
            &FindRequest {
                query: "budget".into(),
                criteria: SearchCriteria {
                    note_type: Some("Project".into()),
                    ..SearchCriteria::default()
                },
                ..FindRequest::default()
            },
            |_| true,
        )
        .unwrap();
    assert_eq!(page.total, 0);
}

#[test]
fn filters_narrow_and_stand_alone() {
    let mut index = index(NOTES);
    // 23:30 UTC on December 21 is December 22 in Prague.
    index.upsert(FindFile {
        path: "Dated by file.md",
        source: Some("ice\n"),
        modified: Some(1_797_895_800_000),
    });
    let with = |criteria: SearchCriteria| {
        let request = FindRequest {
            criteria,
            offset_minutes: 60,
            ..FindRequest::default()
        };
        let page = index.find(&request, |_| true).unwrap();
        paths(&page)
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let none = SearchCriteria::default;
    assert_eq!(
        with(SearchCriteria {
            folder: Some("Projects".into()),
            ..none()
        }),
        ["Projects/Glacier.md"]
    );
    assert_eq!(
        with(SearchCriteria {
            tags: vec!["#Research".into()],
            ..none()
        }),
        ["Projects/Glacier.md"]
    );
    assert_eq!(
        with(SearchCriteria {
            note_type: Some("Source".into()),
            ..none()
        }),
        ["Pump manual.md"]
    );
    // A date with a time counts, and a note without `updated` goes by its file.
    assert_eq!(
        with(SearchCriteria {
            updated_from: Some("2026-12-20".into()),
            ..none()
        }),
        ["Dated by file.md", "Projects/Glacier.md"]
    );
    assert_eq!(
        with(SearchCriteria {
            updated_from: Some("2026-12-22".into()),
            updated_to: Some("2026-12-22".into()),
            ..none()
        }),
        ["Dated by file.md"]
    );
    assert_eq!(
        with(SearchCriteria {
            created_to: Some("2026-11-30".into()),
            ..none()
        }),
        ["Projects/Glacier.md"]
    );
    assert!(with(none()).is_empty(), "nothing asked, nothing answered");
    let bad = FindRequest {
        criteria: SearchCriteria {
            updated_from: Some("2026-02-01".into()),
            updated_to: Some("2026-01-01".into()),
            ..none()
        },
        ..FindRequest::default()
    };
    assert_eq!(
        index.find(&bad, |_| true).unwrap_err(),
        SearchError::InvalidCriteria
    );
}

#[test]
fn a_changed_moved_or_removed_note_is_never_found_by_what_it_was() {
    let mut index = index(NOTES);
    index.upsert(FindFile {
        path: "Pump manual.md",
        source: Some("Valves only.\n"),
        modified: None,
    });
    assert_eq!(paths(&ask(&index, "noisy")), [""; 0]);
    assert_eq!(paths(&ask(&index, "valves")), ["Pump manual.md"]);
    assert_eq!(ask(&index, "status:done").total, 0);
    index.remove("Projects/Glacier.md");
    assert_eq!(paths(&ask(&index, "glacier")), ["Daily/2026-12-05.md"]);
    // Changing notes in any order ends where indexing them at once does.
    let mut again = FindIndex::new();
    for (path, source) in NOTES.iter().rev() {
        again.upsert(FindFile {
            path,
            source: Some("something else entirely"),
            modified: None,
        });
        again.upsert(FindFile {
            path,
            source: Some(source),
            modified: None,
        });
    }
    let fresh = self::index(NOTES);
    for query in ["pump", "glacier", "ice pump", "status:done", "the café"] {
        assert_eq!(ask(&again, query), ask(&fresh, query), "{query}");
    }
}

#[test]
fn pages_follow_each_other_and_unreadable_notes_are_never_shown_or_counted() {
    let files: Vec<(String, String)> = (0..45)
        .map(|at| (format!("N{:02}.md", at * 7 % 45), "same word\n".to_owned()))
        .collect();
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let index = index(&borrowed);
    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let request = FindRequest {
            query: "word".into(),
            cursor: cursor.clone(),
            ..FindRequest::default()
        };
        let page = index.find(&request, |path| path != "N07.md").unwrap();
        assert_eq!(page.total, 44);
        seen.extend(page.hits.iter().map(|hit| hit.path.clone()));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    // As good as each other, so by path: sorting a page at a time gives the
    // order that sorting everything does.
    let expected: Vec<String> = (0..45)
        .filter(|at| *at != 7)
        .map(|at| format!("N{at:02}.md"))
        .collect();
    assert_eq!(seen, expected);
    let request = FindRequest {
        query: "word".into(),
        cursor: Some("x".into()),
        ..FindRequest::default()
    };
    assert_eq!(
        index.find(&request, |_| true).unwrap_err(),
        SearchError::InvalidCursor
    );
}

#[test]
fn a_drawing_shows_its_words_and_never_its_data() {
    let source = include_str!("../../pkm-excalidraw/tests/fixtures/Pump.excalidraw.md");
    let index = index(&[("Drawings/Pump.excalidraw.md", source)]);
    let page = ask(&index, "label");
    assert_eq!(page.hits.len(), 1);
    assert!(page.hits[0].excerpt.contains("Pump"));
    assert_eq!(ask(&index, "elements").total, 0);
}

#[test]
fn the_filters_offer_what_the_notes_have() {
    let choices = index(NOTES).choices(|_| true);
    let names = |list: &[pkm_retrieval::find::Choice]| {
        list.iter().map(|c| c.name.clone()).collect::<Vec<_>>()
    };
    assert_eq!(names(&choices.types), ["Project", "Source"]);
    assert_eq!(names(&choices.tags), ["reading", "research/ice"]);
    assert_eq!(names(&choices.folders), ["Daily", "Projects"]);
}

#[test]
fn a_note_finds_the_others_that_share_its_rare_words() {
    let bread = "# Bread\n\nKnead the rye dough, let it rise and bake the loaf.\n";
    let mut index = index(&[
        ("Bread.md", bread),
        (
            "Rye bread.md",
            "# Rye bread\n\nThe dough of rye rises overnight; bake it like a loaf.\n",
        ),
        (
            "Trains.md",
            "# Trains\n\nThe night train leaves the northern station at ten.\n",
        ),
        ("Secret.md", bread),
        ("Table.csv", "rye,dough,loaf"),
    ]);
    // Words are rare only among many notes.
    for other in 0..20 {
        index.upsert(FindFile {
            path: &format!("Stations/{other}.md"),
            source: Some(&format!("The station{other} has platform{other}.")),
            modified: None,
        });
    }
    let like = |index: &FindIndex, path: &str| -> Vec<(String, f64)> {
        index
            .similar_to(path, 5, |path| path != "Secret.md")
            .into_iter()
            .map(|hit| (hit.path, hit.score))
            .collect()
    };
    let found = like(&index, "Bread.md");
    assert_eq!(found.len(), 1, "{found:?}");
    assert_eq!(found[0].0, "Rye bread.md");
    assert!((0.30..1.0).contains(&found[0].1));
    assert!(like(&index, "Trains.md").is_empty());
    assert!(
        like(&index, "Secret.md").is_empty(),
        "nothing about a note one may not read"
    );
    assert!(like(&index, "Gone.md").is_empty());

    index.upsert(FindFile {
        path: "Trains.md",
        source: Some(bread),
        modified: None,
    });
    let found = like(&index, "Bread.md");
    assert!(
        found.iter().any(|(path, _)| path == "Trains.md"),
        "a change is seen at once: {found:?}"
    );
    assert_eq!(index.similar_to("Bread.md", 1, |_| true).len(), 1);
}

/// Notes are added, changed and removed in a long mixed order; the index must
/// end up as if it had been given only the last text of each.
#[test]
fn a_long_life_leaves_the_same_index_as_a_fresh_start() {
    const WORDS: [&str; 12] = [
        "ice", "snow", "hut", "ski", "wax", "tea", "lake", "map", "rope", "stove", "north", "pass",
    ];
    let mut seed = 7u64;
    let mut next = move |below: usize| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize % below
    };
    let mut living: std::collections::BTreeMap<String, Option<String>> = Default::default();
    let mut index = FindIndex::new();
    for _ in 0..3000 {
        let path = format!("{}/{} {}.md", WORDS[next(3)], WORDS[next(12)], next(6));
        if next(5) == 0 {
            index.remove(&path);
            living.remove(&path);
            continue;
        }
        let source = (next(6) > 0).then(|| {
            let body: Vec<&str> = (0..next(9)).map(|_| WORDS[next(12)]).collect();
            format!(
                "---\nkind: {}\n---\n# {}\n\n{}\n",
                WORDS[next(4)],
                WORDS[next(12)],
                body.join(" ")
            )
        });
        index.upsert(FindFile {
            path: &path,
            source: source.as_deref(),
            modified: None,
        });
        living.insert(path, source);
    }
    let mut fresh = FindIndex::new();
    for (path, source) in &living {
        fresh.upsert(FindFile {
            path,
            source: source.as_deref(),
            modified: None,
        });
    }
    for query in WORDS
        .iter()
        .map(|word| (*word).to_owned())
        .chain(["ice hut".into(), "kind:snow tea".into()])
    {
        assert_eq!(ask(&index, &query), ask(&fresh, &query), "{query}");
    }
}

#[test]
fn a_property_filter_reads_lists_and_empty_values_as_words() {
    let index = index(&[
        ("List.md", "---\nWho: [Mira Lind, Jonas]\n---\nA\n"),
        ("Empty.md", "---\nwho:\n---\nB\n"),
        ("Word.md", "---\nWHO: \"null\"\n---\nC\n"),
    ]);
    assert_eq!(paths(&ask(&index, "who:jonas")), ["List.md"]);
    assert_eq!(paths(&ask(&index, "who:null")), ["Word.md"]);
}
