//! The JSON model of a diagram (and of every diagram in a note).

use serde_json::{Value, json};

use crate::flow::{self, FlowLine};
use crate::model::{Diagram, DiagramKind, Item};
use crate::seq::{self, SeqLine};

impl Diagram {
    /// The typed model as JSON: kind, and for flowcharts the nodes,
    /// edges, subgraphs, direction, classDefs and styles; for sequence
    /// diagrams the participants, messages, notes, activations and
    /// blocks. Every entry names the source line it came from.
    pub fn to_json(&self) -> Value {
        match self.kind {
            DiagramKind::Flowchart => self.flow_json(),
            DiagramKind::Sequence => self.seq_json(),
            DiagramKind::State => crate::state::model_value(&crate::state::build_model(self)),
            DiagramKind::Class => crate::class::model_value(&crate::class::build_model(self)),
            DiagramKind::Other => json!({
                "kind": "other",
                "lines": self.lines.len(),
            }),
            DiagramKind::Unknown => json!({
                "kind": "unknown",
                "lines": self.lines.len(),
            }),
        }
    }

    fn flow_json(&self) -> Value {
        let mut nodes: Vec<Value> = Vec::new();
        let mut edges: Vec<Value> = Vec::new();
        let mut subgraphs: Vec<Value> = Vec::new();
        let mut class_defs: Vec<Value> = Vec::new();
        let mut styles: Vec<Value> = Vec::new();
        let mut link_styles: Vec<Value> = Vec::new();
        let mut direction: Option<String> = None;
        let mut header_line: Option<usize> = None;
        let mut node_index: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        let mut stack: Vec<String> = Vec::new();
        let mut subgraph_dir: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();

        for (index, item) in self.items.iter().enumerate() {
            match item {
                Item::Header => {
                    header_line = Some(index);
                    direction = flow::header_direction(&self.lines[index].text);
                }
                Item::Direction(_) => {
                    if let Some(parent) = stack.last() {
                        if let FlowLine::Direction(word) =
                            flow::parse_flow_line(&self.lines[index].text)
                        {
                            subgraph_dir.insert(parent.clone(), word);
                        }
                    }
                }
                Item::SubgraphStart(_) => {
                    if let FlowLine::SubgraphStart(occ) =
                        flow::parse_flow_line(&self.lines[index].text)
                    {
                        let parent = stack.last().cloned();
                        subgraphs.push(json!({
                            "id": occ.id,
                            "label": occ.label,
                            "line": index,
                            "parent": parent,
                            "direction": null,
                        }));
                        stack.push(occ.id.clone());
                    }
                }
                Item::SubgraphEnd => {
                    stack.pop();
                }
                Item::FlowNode(_) => {
                    if let FlowLine::Node(occ) = flow::parse_flow_line(&self.lines[index].text) {
                        push_node(&mut nodes, &mut node_index, &occ, index, stack.last());
                    }
                }
                Item::FlowEdge(_) => {
                    if let FlowLine::Edge(occs, links) =
                        flow::parse_flow_line(&self.lines[index].text)
                    {
                        for occ in &occs {
                            push_node(&mut nodes, &mut node_index, occ, index, stack.last());
                        }
                        for (edge_index, link) in links.iter().enumerate() {
                            edges.push(json!({
                                "from": occs[link.from].id,
                                "to": occs[link.to].id,
                                "label": link.label,
                                "arrow": link.arrow,
                                "line": index,
                                "index": edges.len(),
                                "segment": edge_index,
                            }));
                        }
                    }
                }
                Item::ClassDef(_) => {
                    if let FlowLine::ClassDef(name) = flow::parse_flow_line(&self.lines[index].text)
                    {
                        class_defs.push(json!({"name": name, "line": index}));
                    }
                }
                Item::StyleLine => {
                    styles.push(json!({"line": index, "text": self.lines[index].text.trim()}));
                }
                Item::LinkStyle => {
                    if let FlowLine::StyleLine = flow::parse_flow_line(&self.lines[index].text) {
                        link_styles
                            .push(json!({"line": index, "text": self.lines[index].text.trim()}));
                    } else {
                        link_styles
                            .push(json!({"line": index, "text": self.lines[index].text.trim()}));
                    }
                }
                _ => {}
            }
        }
        for sg in &mut subgraphs {
            if let Some(id) = sg["id"].as_str() {
                if let Some(dir) = subgraph_dir.get(id) {
                    sg["direction"] = json!(dir);
                }
            }
        }
        json!({
            "kind": "flowchart",
            "direction": direction,
            "header_line": header_line,
            "nodes": nodes,
            "edges": edges,
            "subgraphs": subgraphs,
            "class_defs": class_defs,
            "styles": styles,
            "link_styles": link_styles,
        })
    }

    fn seq_json(&self) -> Value {
        let mut participants: Vec<Value> = Vec::new();
        let mut messages: Vec<Value> = Vec::new();
        let mut notes: Vec<Value> = Vec::new();
        let mut activations: Vec<Value> = Vec::new();
        let mut blocks: Vec<Value> = Vec::new();
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        let push_participant = |participants: &mut Vec<Value>,
                                seen: &mut std::collections::HashSet<String>,
                                occ: &seq::ParticipantOcc,
                                index: usize| {
            if seen.insert(occ.id.clone()) {
                participants.push(json!({
                    "id": occ.id,
                    "alias": occ.alias,
                    "kind": occ.kind,
                    "line": index,
                }));
            }
        };

        for (index, item) in self.items.iter().enumerate() {
            match item {
                Item::Participant(_) | Item::Create(_) => {
                    if let SeqLine::Participant(occ) | SeqLine::Create(occ) =
                        seq::parse_seq_line(&self.lines[index].text)
                    {
                        push_participant(&mut participants, &mut seen, &occ, index);
                    }
                }
                Item::Message(_) => {
                    if let SeqLine::Message(occ) = seq::parse_seq_line(&self.lines[index].text) {
                        for id in [&occ.from, &occ.to] {
                            if seen.insert(id.clone()) {
                                participants.push(json!({
                                    "id": id,
                                    "alias": null,
                                    "kind": "participant",
                                    "line": index,
                                    "implicit": true,
                                }));
                            }
                        }
                        messages.push(json!({
                            "from": occ.from,
                            "to": occ.to,
                            "arrow": occ.arrow,
                            "text": occ.text,
                            "line": index,
                            "index": messages.len(),
                            "activate": occ.activate,
                            "deactivate": occ.deactivate,
                        }));
                    }
                }
                Item::Note(_) => {
                    if let SeqLine::Note(occ) = seq::parse_seq_line(&self.lines[index].text) {
                        notes.push(json!({
                            "position": occ.position,
                            "participants": occ.participants,
                            "text": occ.text,
                            "line": index,
                            "index": notes.len(),
                        }));
                    }
                }
                Item::Activate(_) => {
                    if let SeqLine::Activate(id) = seq::parse_seq_line(&self.lines[index].text) {
                        activations
                            .push(json!({"participant": id, "line": index, "kind": "activate"}));
                    }
                }
                Item::Deactivate(_) => {
                    if let SeqLine::Deactivate(id) = seq::parse_seq_line(&self.lines[index].text) {
                        activations
                            .push(json!({"participant": id, "line": index, "kind": "deactivate"}));
                    }
                }
                Item::BlockOpen(_) => {
                    if let SeqLine::BlockOpen(occ) = seq::parse_seq_line(&self.lines[index].text) {
                        blocks.push(json!({
                            "kind": occ.kind,
                            "label": occ.label,
                            "line": index,
                            "index": blocks.len(),
                        }));
                    }
                }
                _ => {}
            }
        }
        json!({
            "kind": "sequence",
            "participants": participants,
            "messages": messages,
            "notes": notes,
            "activations": activations,
            "blocks": blocks,
        })
    }
}

fn push_node(
    nodes: &mut Vec<Value>,
    seen: &mut std::collections::HashMap<String, usize>,
    occ: &flow::NodeOcc,
    index: usize,
    subgraph: Option<&String>,
) {
    if let Some(existing) = seen.get(&occ.id) {
        // A later spelling refines the node (label/shape win when given).
        let existing = &mut nodes[*existing];
        if occ.label.is_some() {
            existing["label"] = json!(occ.label);
        }
        if occ.form != flow::NodeForm::Bare {
            existing["shape"] = json!(occ.shape);
        }
        return;
    }
    seen.insert(occ.id.clone(), nodes.len());
    nodes.push(json!({
        "id": occ.id,
        "label": occ.label,
        "shape": occ.shape,
        "line": index,
        "subgraph": subgraph,
    }));
}

/// Every ```mermaid fence in a note: its model and body span.
#[derive(Clone, Debug)]
pub struct Fence {
    pub index: usize,
    pub language: String,
    pub body_start: usize,
    pub body_end: usize,
    pub diagram: Diagram,
}

/// Finds mermaid fences (```mermaid / ~~~mermaid, info string trimmed
/// and lower-cased) in source order. An unterminated fence runs to the
/// end of the note, as in Markdown.
pub fn find_fences(source: &str) -> Vec<Fence> {
    let mut fences = Vec::new();
    let lines = crate::model::split_lines(source);
    let mut i = 0usize;
    while i < lines.len() {
        let text = &lines[i].text;
        let trimmed = text.trim_start();
        let (mark, count) = if trimmed.starts_with("```") {
            (b'`', 3usize)
        } else if trimmed.starts_with("~~~") {
            (b'~', 3usize)
        } else {
            i += 1;
            continue;
        };
        let mut run = 0usize;
        for byte in trimmed.bytes() {
            if byte == mark {
                run += 1;
            } else {
                break;
            }
        }
        let _ = count;
        let info = trimmed[run..].trim().to_lowercase();
        let language = info.split_whitespace().next().unwrap_or("").to_owned();
        let body_start = lines[i].range.end;
        // Find the closing fence: same mark, run at least as long.
        let mut j = i + 1;
        let mut body_end = source.len();
        while j < lines.len() {
            let candidate = lines[j].text.trim_start();
            if candidate.starts_with(if mark == b'`' { "```" } else { "~~~" }) {
                let mut crate_run = 0usize;
                for byte in candidate.bytes() {
                    if byte == mark {
                        crate_run += 1;
                    } else {
                        break;
                    }
                }
                if crate_run >= run {
                    body_end = lines[j].range.start;
                    break;
                }
            }
            j += 1;
        }
        if language == "mermaid" {
            let body = &source[body_start..body_end];
            fences.push(Fence {
                index: fences.len(),
                language,
                body_start,
                body_end,
                diagram: Diagram::parse(body),
            });
        }
        i = if j < lines.len() { j + 1 } else { j };
    }
    fences
}

/// The model of the `index`-th mermaid fence (or of all fences when
/// `index` is `None`), as JSON: `{"fences":[{index, kind, language,
/// body_start_byte, body_end_byte, model}]}`.
pub fn model_json(source: &str, request: &str) -> String {
    let index = match parse_index_request(request) {
        Ok(index) => index,
        Err(error) => return error,
    };
    let fences = find_fences(source);
    let selected: Vec<&Fence> = match index {
        Some(wanted) => match fences.iter().find(|fence| fence.index == wanted) {
            Some(fence) => vec![fence],
            None => {
                return json!({"error": "diagram_not_found", "message": format!("the note has no mermaid fence at index {wanted}")})
                    .to_string();
            }
        },
        None => fences.iter().collect(),
    };
    let list: Vec<Value> = selected
        .iter()
        .map(|fence| {
            json!({
                "index": fence.index,
                "language": fence.language,
                "kind": fence.diagram.kind().as_str(),
                "body_start_byte": fence.body_start,
                "body_end_byte": fence.body_end,
                "model": fence.diagram.to_json(),
            })
        })
        .collect();
    json!({"fences": list}).to_string()
}

/// Plans an edit on the `index`-th mermaid fence of a note: the patches
/// in note coordinates. The request is `{"index": n, "operations": [...]}`.
pub fn edit_note_json(source: &str, request: &str) -> String {
    let value: Value = match serde_json::from_str(request) {
        Ok(value) => value,
        Err(_) => {
            return json!({"error": "invalid_request", "message": "invalid JSON"}).to_string();
        }
    };
    let Some(index) = value.get("index").and_then(Value::as_u64) else {
        return json!({"error": "invalid_request", "message": "give index"}).to_string();
    };
    let Some(operations) = value.get("operations") else {
        return json!({"error": "invalid_request", "message": "give operations"}).to_string();
    };
    let fences = find_fences(source);
    let Some(fence) = fences.iter().find(|fence| fence.index as u64 == index) else {
        return json!({"error": "diagram_not_found", "message": format!("the note has no mermaid fence at index {index}")})
            .to_string();
    };
    let body = &source[fence.body_start..fence.body_end];
    let operations_json = json!({"operations": operations}).to_string();
    let reply: Value =
        serde_json::from_str(&crate::edit::edit_json(body, &operations_json)).unwrap();
    match reply.get("patches") {
        Some(patches) => {
            let shifted: Vec<Value> = patches
                .as_array()
                .unwrap()
                .iter()
                .map(|patch| {
                    json!({
                        "start_byte": patch["start_byte"].as_u64().unwrap_or(0) + fence.body_start as u64,
                        "end_byte": patch["end_byte"].as_u64().unwrap_or(0) + fence.body_start as u64,
                        "replacement": patch["replacement"],
                    })
                })
                .collect();
            json!({
                "changed": reply["changed"],
                "index": fence.index,
                "patches": shifted,
            })
            .to_string()
        }
        None => reply.to_string(),
    }
}

fn parse_index_request(request: &str) -> Result<Option<usize>, String> {
    if request.trim().is_empty() || request.trim() == "{}" {
        return Ok(None);
    }
    let value: Value = match serde_json::from_str(request) {
        Ok(value) => value,
        Err(_) => {
            return Err(json!({"error": "invalid_request", "message": "invalid JSON"}).to_string());
        }
    };
    match value.get("index") {
        None => Ok(None),
        Some(Value::Number(number)) => number
            .as_u64()
            .map(|index| Some(index as usize))
            .ok_or_else(|| json!({"error": "invalid_request", "message": "index must be a non-negative integer"}).to_string()),
        Some(_) => Err(json!({"error": "invalid_request", "message": "index must be a number"}).to_string()),
    }
}
