//! The note graph on a synthetic vault: resolved links, ghosts, attachments,
//! duplicates, the neighbourhood of a note, and the node limit.

use pkm_retrieval::graph::{Edge, GraphNote, GraphOptions, build, graph_json};

fn note(path: &str, text: &str) -> GraphNote {
    GraphNote {
        path: path.into(),
        text: text.into(),
    }
}

fn vault() -> Vec<GraphNote> {
    vec![
        note(
            "Projects/Pump.md",
            "# Pump\nSee [[Valve]] and [[Valve|the valve]], [[Ana N.]], ![[map.png]], [[Missing idea]].\n#work\n",
        ),
        note(
            "Projects/Valve.md",
            "Back to [[Pump#Parts]]. [spec](../Specs/Spec.md) and [[Valve]].\n",
        ),
        note("Specs/Spec.md", "Nothing links out.\n"),
        note("People/Ana N..md", "Works on [[Projects/Pump]].\n"),
        note("Inbox/Alone.md", "No links.\n"),
        note("Data/Parts.csv", "[[Pump]]\n"),
    ]
}

fn edges(graph: &pkm_retrieval::graph::Graph) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = graph
        .edges
        .iter()
        .map(|edge| {
            (
                graph.nodes[edge.source].id.clone(),
                graph.nodes[edge.target].id.clone(),
            )
        })
        .collect();
    out.sort();
    out.dedup();
    out
}

#[test]
fn links_become_edges_once_and_missing_notes_are_ghosts() {
    let graph = build(&vault(), &GraphOptions::default());
    let ids: Vec<&str> = graph.nodes.iter().map(|node| node.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "Projects/Pump.md",
            "Projects/Valve.md",
            "Specs/Spec.md",
            "People/Ana N..md",
            "Inbox/Alone.md",
            "Missing idea"
        ]
    );
    assert_eq!(graph.total, 6);
    let ghost = graph.nodes.iter().find(|node| node.ghost).unwrap();
    assert_eq!((ghost.name.as_str(), ghost.degree), ("Missing idea", 1));
    assert_eq!(graph.nodes[0].name, "Pump");
    assert_eq!(graph.nodes[0].tags, ["work"]);
    // A heading link, an alias, and a relative Markdown link resolve; the
    // image, the self-link, and the CSV file add nothing.
    assert_eq!(
        edges(&graph),
        [
            ("People/Ana N..md".into(), "Projects/Pump.md".into()),
            ("Projects/Pump.md".into(), "Missing idea".into()),
            ("Projects/Pump.md".into(), "People/Ana N..md".into()),
            ("Projects/Pump.md".into(), "Projects/Valve.md".into()),
            ("Projects/Valve.md".into(), "Projects/Pump.md".into()),
            ("Projects/Valve.md".into(), "Specs/Spec.md".into()),
        ]
    );
    assert_eq!(graph.nodes[0].degree, 5);
    let without = build(
        &vault(),
        &GraphOptions {
            ghosts: false,
            ..GraphOptions::default()
        },
    );
    assert!(without.nodes.iter().all(|node| !node.ghost));
}

#[test]
fn a_local_graph_keeps_the_neighbourhood_and_the_limit_keeps_hubs() {
    let local = |center: &str, depth: usize| {
        let graph = build(
            &vault(),
            &GraphOptions {
                center: Some(center.into()),
                depth,
                ..GraphOptions::default()
            },
        );
        let mut ids: Vec<String> = graph.nodes.into_iter().map(|node| node.id).collect();
        ids.sort();
        ids
    };
    assert_eq!(
        local("Specs/Spec.md", 1),
        ["Projects/Valve.md", "Specs/Spec.md"]
    );
    assert_eq!(
        local("Specs/Spec.md", 2),
        ["Projects/Pump.md", "Projects/Valve.md", "Specs/Spec.md"]
    );
    assert_eq!(local("Inbox/Alone.md", 2), ["Inbox/Alone.md"]);
    assert!(local("Nowhere.md", 1).is_empty());
    // The limit keeps the best connected nodes, and the center always.
    let small = build(
        &vault(),
        &GraphOptions {
            limit: 2,
            ..GraphOptions::default()
        },
    );
    assert_eq!(small.total, 6);
    let ids: Vec<&str> = small.nodes.iter().map(|node| node.id.as_str()).collect();
    assert_eq!(ids, ["Projects/Pump.md", "Projects/Valve.md"]);
    assert_eq!(small.edges.len(), 3);
    let centered = build(
        &vault(),
        &GraphOptions {
            center: Some("Specs/Spec.md".into()),
            depth: 2,
            limit: 1,
            ..GraphOptions::default()
        },
    );
    assert_eq!(centered.nodes[0].id, "Specs/Spec.md");
    // JSON for the apps.
    let json = graph_json(r#"{"notes":[{"path":"A.md","text":"[[B]]"}],"center":"A.md"}"#).unwrap();
    assert_eq!(
        json,
        r#"{"nodes":[{"id":"A.md","name":"A","ghost":false,"tags":[],"degree":1},{"id":"B","name":"B","ghost":true,"tags":[],"degree":1}],"edges":[{"source":0,"target":1,"context":{"context":"[[B]]","highlight":{"utf16_start":0,"utf16_end":5,"byte_start":0,"byte_end":5},"block_start_byte":0,"block_end_byte":5}}],"total":2}"#
    );
    assert!(
        graph_json("{}")
            .unwrap_err()
            .starts_with("The graph request is invalid")
    );
}

#[test]
fn the_app_shows_a_large_vault_whole_and_without_sentences() {
    let mut notes = vec![note("Hub.md", "")];
    notes.extend((0..1_000).map(|i| note(&format!("Note {i}.md"), "To [[Hub]].")));
    let whole = build(&notes, &GraphOptions::for_app(None, 1));
    assert_eq!((whole.nodes.len(), whole.total), (1_001, 1_001));
    assert_eq!(whole.edges.len(), 1_000);
    assert!(whole.edges.iter().all(|e| e.context.context.is_empty()));
    let near = build(&notes, &GraphOptions::for_app(Some("Hub.md".into()), 1));
    assert_eq!((near.nodes.len(), near.total), (400, 1_001));
    assert_eq!(near.edges[0].context.context, "To [[Hub]].");
    // Other callers keep the sentences and set their own limit.
    let asked = build(&notes, &GraphOptions::default());
    assert_eq!((asked.nodes.len(), asked.total), (400, 1_001));
    assert_eq!(asked.edges[0].context.context, "To [[Hub]].");
    let wide = GraphOptions {
        limit: 2_000,
        ..GraphOptions::for_app(Some("Hub.md".into()), 1)
    };
    assert_eq!(build(&notes, &wide).nodes.len(), 1_001);
}

#[test]
fn edges_carry_the_link_context() {
    let graph = build(
        &vault(),
        &GraphOptions {
            center: Some("Projects/Pump.md".into()),
            ..GraphOptions::default()
        },
    );
    let from_pump = graph
        .edges
        .iter()
        .filter(|e| graph.nodes[e.source].id == "Projects/Pump.md")
        .collect::<Vec<_>>();
    assert!(!from_pump.is_empty());
    let valve: &Edge = from_pump
        .iter()
        .find(|e| graph.nodes[e.target].id == "Projects/Valve.md")
        .copied()
        .unwrap();
    assert_eq!(
        valve.context.context,
        "See [[Valve]] and [[Valve|the valve]], [[Ana N.]], ![[map.png]], [[Missing idea]]. #work"
    );
    assert_eq!(
        &valve.context.context
            [valve.context.highlight.byte_start..valve.context.highlight.byte_end],
        "[[Valve]]"
    );
    // One hit per link: the paragraph above links to Valve twice (plain and
    // alias), to Ana N., and to the missing note — four edges out of Pump
    // into that paragraph alone. The embed to an image is not a note edge.
    let contexts: Vec<&str> = from_pump
        .iter()
        .map(|e| e.context.context.as_str())
        .collect();
    assert_eq!(contexts.len(), 4, "{contexts:?}");
    assert!(
        contexts.iter().all(|c| c.contains("[[Valve]]")),
        "{contexts:?}"
    );
}

#[test]
fn graph_json_carries_context_fields() {
    let json = graph_json(r#"{"notes":[{"path":"A.md","text":"See [[B]] here."},{"path":"B.md","text":""}],"center":"A.md"}"#).unwrap();
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    let edge = &value["edges"][0];
    assert_eq!(edge["context"]["context"], "See [[B]] here.");
    assert_eq!(edge["context"]["highlight"]["utf16_start"], 4);
    assert_eq!(edge["context"]["highlight"]["byte_start"], 4);
    assert_eq!(edge["context"]["block_start_byte"], 0);
    assert_eq!(edge["context"]["block_end_byte"], 15);
}

/// A meeting names its people in a property, alone or in a list.
#[test]
fn links_in_properties_connect_notes_and_say_which_property() {
    let notes = [
        note(
            "Meetings/Start.md",
            "---\nattendees:\n  - \"[[Jana]]\"\n  - Petr\n  - \"[[Eva|Evička]]\"\nproject: \"[[Pump]]\"\n---\nWith [[Jana]].\n",
        ),
        note("People/Jana.md", "J\n"),
        note("People/Eva.md", "E\n"),
        note("Projects/Pump.md", "P\n"),
    ];
    let graph = build(
        &notes,
        &GraphOptions {
            center: Some("People/Eva.md".into()),
            ..GraphOptions::default()
        },
    );
    assert_eq!(
        edges(&graph),
        [("Meetings/Start.md".into(), "People/Eva.md".into())]
    );
    let context = &graph.edges[0].context;
    assert_eq!(context.context, "attendees: [[Eva|Evička]]");
    let mark = context.highlight;
    assert_eq!(
        &context.context[mark.byte_start..mark.byte_end],
        "[[Eva|Evička]]"
    );
    let whole = build(&notes, &GraphOptions::default());
    assert_eq!(
        whole.edges.len(),
        4,
        "the text and the property both name Jana"
    );
    let degree = |id: &str| {
        whole
            .nodes
            .iter()
            .find(|node| node.id == id)
            .unwrap()
            .degree
    };
    assert_eq!(degree("People/Jana.md"), 1);
    assert_eq!(degree("Meetings/Start.md"), 3);
    assert!(whole.nodes.iter().all(|node| !node.ghost));
}

#[test]
fn an_embedded_page_or_table_is_no_missing_note() {
    let notes = [note(
        "Home.md",
        "![[Dial.artifact.html]] ![[Old.htm]] ![[Costs.tsv]] [[Node.js]]\n",
    )];
    let ids: Vec<String> = build(&notes, &GraphOptions::default())
        .nodes
        .into_iter()
        .map(|node| node.id)
        .collect();
    assert_eq!(ids, ["Home.md", "Node.js"]);
}
