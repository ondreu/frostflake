//! The note graph on a synthetic vault: resolved links, ghosts, attachments,
//! duplicates, the neighbourhood of a note, and the node limit.

use pkm_retrieval::graph::{GraphNote, GraphOptions, build, graph_json};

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
    assert_eq!(small.edges.len(), 2);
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
        r#"{"nodes":[{"id":"A.md","name":"A","ghost":false,"tags":[],"degree":1},{"id":"B","name":"B","ghost":true,"tags":[],"degree":1}],"edges":[{"source":0,"target":1}],"total":2}"#
    );
    assert!(
        graph_json("{}")
            .unwrap_err()
            .starts_with("The graph request is invalid")
    );
}
