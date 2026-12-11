//! Edit planning: operations in order, each seeing the previous ones,
//! emitted as minimal byte patches against the fence body. The first
//! failing operation plans nothing.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::flow::{self, FlowLine, LabelForm, NodeForm};
use crate::model::{Diagram, DiagramKind, Item, Patch};
use crate::seq::{self, SeqLine};

/// Why an edit was refused: a stable code plus words.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EditError {
    pub code: &'static str,
    pub message: String,
}

impl EditError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    fn invalid_op() -> Self {
        Self::new("invalid_operation", "unknown or malformed operation")
    }
    fn invalid_value(message: &str) -> Self {
        Self::new("invalid_value", message.to_owned())
    }
}

/// One operation, as callers (hosts, MCP) send it. Field spellings are
/// those of `docs/mermaid-editor.md`.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
pub enum Operation {
    // Flowchart
    AddNode {
        id: Option<String>,
        label: String,
        #[serde(default)]
        shape: Option<String>,
        #[serde(default)]
        subgraph: Option<String>,
    },
    RenameNode {
        id: String,
        new_id: String,
    },
    RelabelNode {
        id: String,
        label: String,
    },
    ReshapeNode {
        id: String,
        shape: String,
    },
    DeleteNode {
        id: String,
    },
    AddEdge {
        from: String,
        to: String,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        arrow: Option<String>,
    },
    RelabelEdge {
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        index: Option<usize>,
        label: Option<String>,
    },
    RetypeEdge {
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        index: Option<usize>,
        arrow: String,
    },
    DeleteEdge {
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        to: Option<String>,
        #[serde(default)]
        index: Option<usize>,
    },
    SetDirection {
        direction: String,
        #[serde(default)]
        subgraph: Option<String>,
    },
    AddToSubgraph {
        id: String,
        subgraph: String,
    },
    RemoveFromSubgraph {
        id: String,
    },
    CreateSubgraph {
        #[serde(default)]
        id: Option<String>,
        label: String,
        #[serde(default)]
        parent: Option<String>,
    },
    DeleteSubgraph {
        id: String,
    },
    // Sequence
    AddParticipant {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        alias: Option<String>,
    },
    AddActor {
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        alias: Option<String>,
    },
    RenameParticipant {
        id: String,
        #[serde(default)]
        alias: Option<String>,
        #[serde(default)]
        new_id: Option<String>,
    },
    ReorderParticipant {
        id: String,
        to_index: usize,
    },
    DeleteParticipant {
        id: String,
    },
    AddMessage {
        from: String,
        to: String,
        #[serde(default)]
        arrow: Option<String>,
        #[serde(default)]
        text: Option<String>,
    },
    EditMessage {
        index: usize,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        arrow: Option<String>,
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        to: Option<String>,
    },
    DeleteMessage {
        index: usize,
    },
    MoveMessage {
        index: usize,
        to_index: usize,
    },
    AddNote {
        position: String,
        #[serde(default)]
        participant: Option<String>,
        #[serde(default)]
        participants: Option<Vec<String>>,
        text: String,
    },
    EditNote {
        index: usize,
        text: String,
    },
    DeleteNote {
        index: usize,
    },
    AddActivation {
        participant: String,
    },
    DeleteActivation {
        participant: String,
    },
    AddBlock {
        kind: String,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        after_index: Option<usize>,
    },
    EditBlock {
        index: usize,
        #[serde(default)]
        label: Option<String>,
    },
    DeleteBlock {
        index: usize,
    },
}

/// Plans `operations` against one fence body: the byte patches in body
/// coordinates, or the first failure. An empty result changed nothing.
pub fn plan_edits(body: &str, operations: &[Operation]) -> Result<Vec<Patch>, EditError> {
    let mut working = Working::new(body);
    for operation in operations {
        working.apply(operation)?;
    }
    working.finish()
}

/// The working document: the body's lines as texts (endings excluded),
/// plus where each line came from. Untouched lines keep their exact
/// text; edits rewrite or insert whole lines, and `finish` diffs line
/// by line into patches against the original body.
struct Working<'a> {
    original: &'a Diagram,
    lines: Vec<String>,
    endings: Vec<&'static str>,
    /// Original line index for each working line; `None` for a new one.
    origin: Vec<Option<usize>>,
    ending: &'static str,
}

impl<'a> Working<'a> {
    fn new(body: &'a str) -> Self {
        let original = Box::leak(Box::new(Diagram::parse(body)));
        let ending = original.line_ending();
        Self {
            lines: original
                .lines
                .iter()
                .map(|line| line.text.clone())
                .collect(),
            endings: original.lines.iter().map(|line| line.ending).collect(),
            origin: (0..original.lines.len()).map(Some).collect(),
            ending,
            original,
        }
    }

    fn finish(&self) -> Result<Vec<Patch>, EditError> {
        if self.lines
            == self
                .original
                .lines
                .iter()
                .map(|line| line.text.clone())
                .collect::<Vec<_>>()
            && self
                .origin
                .iter()
                .enumerate()
                .all(|(index, origin)| *origin == Some(index))
        {
            return Ok(Vec::new());
        }
        let mut patches: Vec<Patch> = Vec::new();
        // Map each working line to the original byte range it replaces.
        // A run of working lines whose origins are consecutive originals
        // becomes one patch over those originals; new lines insert at
        // the following original line's start (or the body end).
        let original = self.original;
        let mut wi = 0usize;
        let mut oi = 0usize;
        while wi < self.lines.len() || oi < original.lines.len() {
            if wi < self.lines.len() {
                if self.origin[wi] == Some(oi) && self.lines[wi] == original.lines[oi].text {
                    wi += 1;
                    oi += 1;
                    continue;
                }
            }
            // Find the next resynchronisation: a working line keeping
            // original line k, with k >= oi, and all originals before
            // k consumed. Scan forward for the smallest such k.
            let mut found: Option<(usize, usize)> = None;
            'scan: for (wj, wline) in self.lines.iter().enumerate().skip(wi) {
                let Some(worigin) = self.origin[wj] else {
                    continue;
                };
                if worigin < oi {
                    continue;
                }
                if *wline == original.lines[worigin].text {
                    found = Some((wj, worigin));
                    break 'scan;
                }
            }
            let (next_w, next_o) = found.unwrap_or((self.lines.len(), original.lines.len()));
            let start_byte = if oi < original.lines.len() {
                original.lines[oi].range.start
            } else {
                original.body.len()
            };
            let end_byte = if next_o < original.lines.len() {
                original.lines[next_o].range.start
            } else {
                original.body.len()
            };
            if next_w > wi || next_o > oi {
                let mut replacement = String::new();
                for wj in wi..next_w {
                    replacement.push_str(&self.lines[wj]);
                    // New/rewritten lines take the body's ending, except a
                    // final unended line at the very end of the body.
                    let is_last = wj == self.lines.len() - 1 && next_o == original.lines.len();
                    if !(is_last && self.endings[wj].is_empty()) {
                        replacement.push_str(self.ending);
                    }
                }
                // A patch that reproduces the original bytes is no patch.
                if replacement != original.body[start_byte..end_byte] {
                    patches.push(Patch {
                        start_byte,
                        end_byte,
                        replacement,
                    });
                }
            }
            wi = next_w;
            oi = next_o;
        }
        // Rewritten lines in the middle of the body must keep their
        // ending: the run-based replacement above already adds it.
        patches.sort_by_key(|patch| patch.start_byte);
        check_patches(&patches)?;
        Ok(patches)
    }

    // -- line helpers ------------------------------------------------

    fn diagram(&self) -> Diagram {
        let body = self.render_body();
        Diagram::parse(&body)
    }

    fn render_body(&self) -> String {
        let mut body = String::new();
        for (index, text) in self.lines.iter().enumerate() {
            body.push_str(text);
            let ending = self.endings[index];
            if !ending.is_empty() {
                body.push_str(ending);
            } else if index + 1 < self.lines.len() {
                body.push_str(self.ending);
            }
        }
        body
    }

    fn indent_at(&self, index: usize) -> String {
        let text = &self.lines[index];
        text[..text.len() - text.trim_start().len()].to_owned()
    }

    fn insert_line(&mut self, at: usize, text: String) {
        self.lines.insert(at, text);
        self.endings.insert(at, self.ending);
        self.origin.insert(at, None);
    }

    fn delete_line(&mut self, at: usize) {
        self.lines.remove(at);
        self.endings.remove(at);
        self.origin.remove(at);
    }

    fn replace_line(&mut self, at: usize, text: String) {
        self.lines[at] = text;
    }

    fn header_index(&self) -> Option<usize> {
        self.lines.iter().position(|line| {
            let trimmed = line.trim();
            trimmed.starts_with("flowchart")
                || trimmed.starts_with("graph")
                || trimmed == "sequenceDiagram"
        })
    }

    fn kind(&self) -> DiagramKind {
        self.original.kind
    }

    // -- dispatch -----------------------------------------------------

    fn apply(&mut self, operation: &Operation) -> Result<(), EditError> {
        match self.kind() {
            DiagramKind::Flowchart => self.apply_flow(operation),
            DiagramKind::Sequence => self.apply_seq(operation),
            _ => Err(EditError::new(
                "unsupported_diagram",
                "this diagram kind has no typed operations yet; its lines are kept verbatim",
            )),
        }
    }

    // -- flowchart ----------------------------------------------------

    fn flow_nodes(&self) -> FlowNodes {
        let diagram = self.diagram();
        let mut nodes: Vec<FlowNodeInfo> = Vec::new();
        let mut by_id: HashMap<String, usize> = HashMap::new();
        let mut subgraphs: Vec<String> = Vec::new();
        let mut stack: Vec<String> = Vec::new();
        for (index, item) in diagram.items.iter().enumerate() {
            match item {
                Item::SubgraphStart(_) => {
                    if let FlowLine::SubgraphStart(occ) =
                        flow::parse_flow_line(&diagram.lines[index].text)
                    {
                        subgraphs.push(occ.id.clone());
                        stack.push(occ.id.clone());
                    }
                }
                Item::SubgraphEnd => {
                    stack.pop();
                }
                Item::FlowNode(_) => {
                    if let FlowLine::Node(occ) = flow::parse_flow_line(&diagram.lines[index].text) {
                        register(
                            &mut nodes,
                            &mut by_id,
                            occ.clone(),
                            index,
                            stack.last().cloned(),
                            &diagram,
                        );
                    }
                }
                Item::FlowEdge(_) => {
                    if let FlowLine::Edge(occs, _) =
                        flow::parse_flow_line(&diagram.lines[index].text)
                    {
                        for occ in &occs {
                            register(
                                &mut nodes,
                                &mut by_id,
                                occ.clone(),
                                index,
                                stack.last().cloned(),
                                &diagram,
                            );
                        }
                    }
                }
                _ => {}
            }
        }
        FlowNodes {
            nodes,
            by_id,
            subgraphs,
            stack,
        }
    }

    fn apply_flow(&mut self, operation: &Operation) -> Result<(), EditError> {
        match operation {
            Operation::AddNode {
                id,
                label,
                shape,
                subgraph,
            } => {
                let shape = shape.as_deref().unwrap_or("rect");
                let form = flow::NodeForm::from_shape(shape)
                    .ok_or_else(|| EditError::invalid_value(&format!("unknown shape {shape:?}")))?;
                let view = self.flow_nodes();
                let id = match id {
                    Some(id) => {
                        if view.by_id.contains_key(id) {
                            return Err(EditError::new(
                                "duplicate_id",
                                format!("a node {id:?} already exists"),
                            ));
                        }
                        id.clone()
                    }
                    None => fresh_id("n", &view.by_id),
                };
                if let Some(sg) = subgraph {
                    if !view.subgraphs.iter().any(|known| known == sg) {
                        return Err(EditError::new(
                            "subgraph_not_found",
                            format!("no subgraph {sg:?}"),
                        ));
                    }
                }
                let text = flow::render_node(&id, label, form, shape);
                self.insert_node_line(text, subgraph.as_deref());
                Ok(())
            }
            Operation::RenameNode { id, new_id } => {
                let view = self.flow_nodes();
                if !view.by_id.contains_key(id) {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                }
                if view.by_id.contains_key(new_id) {
                    return Err(EditError::new(
                        "duplicate_id",
                        format!("a node {new_id:?} already exists"),
                    ));
                }
                self.rewrite_node_ids(id, new_id);
                Ok(())
            }
            Operation::RelabelNode { id, label } => {
                let view = self.flow_nodes();
                let Some(info) = view.by_id.get(id).map(|at| view.nodes[*at].clone()) else {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                };
                let text = self.lines[info.line].clone();
                let new_text = relabel_line(&text, &info.occ, label);
                self.lines[info.line] = new_text;
                Ok(())
            }
            Operation::ReshapeNode { id, shape } => {
                let form = flow::NodeForm::from_shape(shape)
                    .ok_or_else(|| EditError::invalid_value(&format!("unknown shape {shape:?}")))?;
                let view = self.flow_nodes();
                let Some(info) = view.by_id.get(id).map(|at| view.nodes[*at].clone()) else {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                };
                let label = info.occ.label.clone().unwrap_or_else(|| id.clone());
                let rendered = flow::render_node(&info.occ.id, &label, form, shape);
                let text = &self.lines[info.line];
                let (start, end) = info.occ.span;
                let mut new_text = String::with_capacity(text.len());
                new_text.push_str(&text[..start]);
                new_text.push_str(&rendered);
                new_text.push_str(&text[end..]);
                self.lines[info.line] = new_text;
                Ok(())
            }
            Operation::DeleteNode { id } => {
                let view = self.flow_nodes();
                if !view.by_id.contains_key(id) {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                }
                self.delete_flow_node(id);
                Ok(())
            }
            Operation::AddEdge {
                from,
                to,
                label,
                arrow,
            } => {
                let arrow = arrow.as_deref().unwrap_or("-->");
                if !is_flow_arrow(arrow) {
                    return Err(EditError::invalid_value(&format!(
                        "unknown arrow {arrow:?}"
                    )));
                }
                let view = self.flow_nodes();
                // Endpoints that do not exist become bare nodes on the line.
                let from_text = flow::write_id(from);
                let to_text = flow::write_id(to);
                let label_text = match label {
                    Some(label) if !label.is_empty() => {
                        format!("|{}|", flow::write_label(label, '"'))
                    }
                    _ => String::new(),
                };
                let at = self.last_content_line();
                let indent = self.indent_at(self.header_index().unwrap_or(0));
                let mut line = format!("{indent}{from_text} {arrow}{label_text} {to_text}");
                let _ = &view;
                line = line.trim_end().to_owned();
                self.insert_line(at + 1, line);
                Ok(())
            }
            Operation::RelabelEdge {
                from,
                to,
                index,
                label,
            } => {
                let (line_index, segment) =
                    self.find_edge(from.as_deref(), to.as_deref(), *index)?;
                let text = self.lines[line_index].clone();
                let new_text = relabel_edge_line(&text, segment, label.as_deref());
                self.lines[line_index] = new_text;
                Ok(())
            }
            Operation::RetypeEdge {
                from,
                to,
                index,
                arrow,
            } => {
                if !is_flow_arrow(arrow) {
                    return Err(EditError::invalid_value(&format!(
                        "unknown arrow {arrow:?}"
                    )));
                }
                let (line_index, segment) =
                    self.find_edge(from.as_deref(), to.as_deref(), *index)?;
                let text = self.lines[line_index].clone();
                let (label_text, label_form) = (segment_label(&text, &segment), segment.label_form);
                let new_text =
                    retype_edge_line(&text, segment, arrow, label_text.as_deref(), label_form);
                self.lines[line_index] = new_text;
                Ok(())
            }
            Operation::DeleteEdge { from, to, index } => {
                let (line_index, segment) =
                    self.find_edge(from.as_deref(), to.as_deref(), *index)?;
                let text = self.lines[line_index].clone();
                let new_text = delete_edge_segment(&text, segment);
                if new_text.trim().is_empty() {
                    self.delete_line(line_index);
                } else {
                    self.lines[line_index] = new_text;
                }
                Ok(())
            }
            Operation::SetDirection {
                direction,
                subgraph,
            } => {
                if !flow::is_direction(direction) {
                    return Err(EditError::invalid_value(&format!(
                        "unknown direction {direction:?}"
                    )));
                }
                match subgraph {
                    None => {
                        let header = self.header_index().ok_or_else(|| EditError::invalid_op())?;
                        let text = self.lines[header].clone();
                        self.lines[header] = set_header_direction(&text, direction);
                    }
                    Some(sg) => {
                        let span = self.subgraph_lines(sg)?;
                        match span.direction_line {
                            Some(at) => {
                                let indent = self.indent_at(at);
                                self.lines[at] = format!("{indent}direction {direction}");
                            }
                            None => {
                                let indent = self.indent_at(span.start);
                                self.insert_line(
                                    span.start + 1,
                                    format!("{indent}    direction {direction}"),
                                );
                            }
                        }
                    }
                }
                Ok(())
            }
            Operation::AddToSubgraph { id, subgraph } => {
                let view = self.flow_nodes();
                let Some(info) = view.by_id.get(id).map(|at| view.nodes[*at].clone()) else {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                };
                let span = self.subgraph_lines(subgraph)?;
                let text = self.lines[info.line].clone();
                self.delete_line(info.line);
                let at = if info.line < span.end {
                    span.end - 1
                } else {
                    span.end - 1
                };
                let indent = self.indent_at(span.start);
                self.insert_line(at, format!("{indent}    {}", text.trim()));
                Ok(())
            }
            Operation::RemoveFromSubgraph { id } => {
                let view = self.flow_nodes();
                let Some(info) = view.by_id.get(id).map(|at| view.nodes[*at].clone()) else {
                    return Err(EditError::new("node_not_found", format!("no node {id:?}")));
                };
                if info.subgraph.is_none() {
                    return Err(EditError::invalid_value("the node is not in a subgraph"));
                }
                let text = self.lines[info.line].clone();
                let end = self.subgraph_lines(info.subgraph.as_deref().unwrap())?.end;
                self.delete_line(info.line);
                let indent = self.indent_at(0);
                let at = end - 1;
                self.insert_line(at, format!("{indent}{}", text.trim()));
                Ok(())
            }
            Operation::CreateSubgraph { id, label, parent } => {
                let view = self.flow_nodes();
                let id = match id {
                    Some(id) => {
                        if view.subgraphs.iter().any(|known| known == id) {
                            return Err(EditError::new(
                                "duplicate_id",
                                format!("a subgraph {id:?} already exists"),
                            ));
                        }
                        id.clone()
                    }
                    None => fresh_subgraph_id(&view),
                };
                let header_indent = self.indent_at(self.header_index().unwrap_or(0));
                let rendered = if label.is_empty() {
                    flow::write_id(&id)
                } else {
                    format!("{}[{}]", flow::write_id(&id), flow::write_label(label, '"'))
                };
                match parent {
                    None => {
                        let at = self.last_content_line();
                        let indent = self.indent_at(at);
                        self.insert_line(at + 1, format!("{indent}subgraph {rendered}"));
                        self.insert_line(at + 2, format!("{indent}end"));
                    }
                    Some(parent_id) => {
                        let span = self.subgraph_lines(parent_id)?;
                        let indent = format!("{}    ", self.indent_at(span.start));
                        self.insert_line(span.end - 1, format!("{indent}subgraph {rendered}"));
                        self.insert_line(span.end, format!("{indent}end"));
                        let _ = header_indent;
                    }
                }
                Ok(())
            }
            Operation::DeleteSubgraph { id } => {
                let span = self.subgraph_lines(id)?;
                // Keep the children: drop only the header and `end` lines.
                let end_line = span.end - 1;
                self.delete_line(end_line);
                self.delete_line(span.start);
                Ok(())
            }
            _ => Err(EditError::new(
                "invalid_operation",
                "that operation does not belong to a flowchart",
            )),
        }
    }

    fn apply_seq(&mut self, operation: &Operation) -> Result<(), EditError> {
        match operation {
            Operation::AddParticipant { id, alias } => {
                self.add_seq_participant(id.as_deref(), alias.as_deref(), "participant")
            }
            Operation::AddActor { id, alias } => {
                self.add_seq_participant(id.as_deref(), alias.as_deref(), "actor")
            }
            Operation::RenameParticipant { id, alias, new_id } => {
                let view = self.seq_participants();
                if !view.iter().any(|known| &known.id == id) {
                    return Err(EditError::new(
                        "participant_not_found",
                        format!("no participant {id:?}"),
                    ));
                }
                if let Some(new_id) = new_id {
                    if view.iter().any(|known| &known.id == new_id) {
                        return Err(EditError::new(
                            "duplicate_id",
                            format!("a participant {new_id:?} already exists"),
                        ));
                    }
                }
                self.rename_seq_participant(id, alias.as_deref(), new_id.as_deref())
            }
            Operation::ReorderParticipant { id, to_index } => {
                let view = self.seq_participants();
                let Some(from) = view.iter().position(|known| &known.id == id) else {
                    return Err(EditError::new(
                        "participant_not_found",
                        format!("no participant {id:?}"),
                    ));
                };
                if *to_index >= view.len() {
                    return Err(EditError::invalid_value(
                        "to_index is past the last participant",
                    ));
                }
                if from == *to_index {
                    return Ok(());
                }
                // Re-emit the explicit participant lines in the new order,
                // keeping every other line where it is. Participants that
                // only appear in messages have no line to move; ordering
                // them is a no-op here.
                let mut lines: Vec<(usize, String)> = view
                    .iter()
                    .filter_map(|occ| occ.line.map(|line| (line, self.lines[line].clone())))
                    .collect();
                let explicit_from = lines.iter().position(|(_, text)| {
                    matches!(seq::parse_seq_line(text), SeqLine::Participant(occ) if &occ.id == id)
                });
                let Some(explicit_from) = explicit_from else {
                    return Ok(());
                };
                let item = lines.remove(explicit_from);
                // to_index counts all participants; clamp to explicit ones.
                let implicit_before = view[..*to_index]
                    .iter()
                    .filter(|occ| occ.line.is_none())
                    .count();
                let target = (*to_index - implicit_before).min(lines.len());
                lines.insert(target, item);
                for ((line_index, _), (_, text)) in self
                    .lines
                    .iter_mut()
                    .enumerate()
                    .filter(|(index, _)| view.iter().any(|occ| occ.line == Some(*index)))
                    .zip(lines.iter())
                {
                    let _ = line_index;
                    // replaced below
                    let _ = text;
                }
                let slots: Vec<usize> = view.iter().filter_map(|occ| occ.line).collect();
                for (slot, (_, text)) in slots.iter().zip(lines.iter()) {
                    self.lines[*slot] = text.clone();
                }
                Ok(())
            }
            Operation::DeleteParticipant { id } => {
                let view = self.seq_participants();
                if !view.iter().any(|known| &known.id == id) {
                    return Err(EditError::new(
                        "participant_not_found",
                        format!("no participant {id:?}"),
                    ));
                }
                // Delete participant line(s) and every message line that
                // names the participant.
                let mut remove: Vec<usize> = Vec::new();
                for (index, line) in self.lines.iter().enumerate() {
                    match seq::parse_seq_line(line) {
                        SeqLine::Participant(occ) | SeqLine::Create(occ) if &occ.id == id => {
                            remove.push(index);
                        }
                        SeqLine::Message(message) if message.from == *id || message.to == *id => {
                            remove.push(index);
                        }
                        _ => {}
                    }
                }
                remove.sort_unstable_by(|a, b| b.cmp(a));
                for index in remove {
                    self.delete_line(index);
                }
                Ok(())
            }
            Operation::AddMessage {
                from,
                to,
                arrow,
                text,
            } => {
                let arrow = arrow.as_deref().unwrap_or("->>");
                if !is_seq_arrow(arrow) {
                    return Err(EditError::invalid_value(&format!(
                        "unknown arrow {arrow:?}"
                    )));
                }
                let at = self.last_message_or_block_line();
                let indent = self.indent_at(self.header_index().unwrap_or(0));
                let line = match text.as_deref() {
                    Some(text) if !text.is_empty() => {
                        format!(
                            "{indent}{}{arrow}{}: {text}",
                            seq::write_id(from),
                            seq::write_id(to)
                        )
                    }
                    _ => format!(
                        "{indent}{}{arrow}{}",
                        seq::write_id(from),
                        seq::write_id(to)
                    ),
                };
                let _ = at;
                self.insert_line(self.last_content_line() + 1, line);
                Ok(())
            }
            Operation::EditMessage {
                index,
                text,
                arrow,
                from,
                to,
            } => {
                let lines = self.seq_message_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new(
                        "message_not_found",
                        "no message at that index",
                    ));
                };
                let SeqLine::Message(occ) = seq::parse_seq_line(&self.lines[line_index]) else {
                    return Err(EditError::invalid_op());
                };
                if let Some(arrow) = arrow {
                    if !is_seq_arrow(arrow) {
                        return Err(EditError::invalid_value(&format!(
                            "unknown arrow {arrow:?}"
                        )));
                    }
                }
                let current = self.lines[line_index].clone();
                let mut new_text = current.clone();
                let mut delta = 0isize;
                let apply_span = |new_text: &mut String,
                                  span: (usize, usize),
                                  replacement: &str,
                                  delta: &mut isize| {
                    let start = (span.0 as isize + *delta) as usize;
                    let end = (span.1 as isize + *delta) as usize;
                    new_text.replace_range(start..end, replacement);
                    *delta += replacement.len() as isize - (end - start) as isize;
                };
                if let Some(new_from) = from {
                    apply_span(
                        &mut new_text,
                        occ.from_span,
                        &seq::write_id(new_from),
                        &mut delta,
                    );
                }
                if let Some(new_arrow) = arrow {
                    apply_span(&mut new_text, occ.arrow_span, new_arrow, &mut delta);
                }
                if let Some(new_to) = to {
                    apply_span(
                        &mut new_text,
                        occ.to_span,
                        &seq::write_id(new_to),
                        &mut delta,
                    );
                }
                if let Some(new_text_value) = text {
                    match occ.text_span {
                        Some(span) => apply_span(&mut new_text, span, new_text_value, &mut delta),
                        None => match occ.colon_span {
                            Some(colon) => {
                                let at = (colon as isize + 1 + delta) as usize;
                                let insertion = format!(" {new_text_value}");
                                new_text.insert_str(at, &insertion);
                                let _ = &delta;
                            }
                            None => {
                                new_text.push_str(": ");
                                new_text.push_str(new_text_value);
                            }
                        },
                    }
                }
                self.lines[line_index] = new_text;
                Ok(())
            }
            Operation::DeleteMessage { index } => {
                let lines = self.seq_message_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new(
                        "message_not_found",
                        "no message at that index",
                    ));
                };
                self.delete_line(line_index);
                Ok(())
            }
            Operation::MoveMessage { index, to_index } => {
                let lines = self.seq_message_lines();
                if *index >= lines.len() {
                    return Err(EditError::new(
                        "message_not_found",
                        "no message at that index",
                    ));
                }
                if *to_index >= lines.len() {
                    return Err(EditError::invalid_value(
                        "to_index is past the last message",
                    ));
                }
                if index == to_index {
                    return Ok(());
                }
                // Swap the line texts of the two message slots (and shift
                // the ones between by re-emitting the slot texts in the
                // new order). Origin is set to the slot's own origin so
                // the finish pass sees a line rewrite, not a move.
                let mut texts: Vec<String> =
                    lines.iter().map(|at| self.lines[*at].clone()).collect();
                let item = texts.remove(*index);
                texts.insert(*to_index, item);
                for (slot, text) in lines.iter().zip(texts.iter()) {
                    self.lines[*slot] = text.clone();
                }
                Ok(())
            }
            Operation::AddNote {
                position,
                participant,
                participants,
                text,
            } => {
                if !matches!(position.as_str(), "right" | "left" | "over") {
                    return Err(EditError::invalid_value(&format!(
                        "unknown note position {position:?}"
                    )));
                }
                let names: Vec<String> = match (participant, participants) {
                    (Some(one), _) => vec![one.clone()],
                    (None, Some(many)) => many.clone(),
                    (None, None) => {
                        return Err(EditError::invalid_op());
                    }
                };
                if position == "over" && names.len() > 2 {
                    return Err(EditError::invalid_value(
                        "a note over names at most two participants",
                    ));
                }
                let indent = self.indent_at(self.header_index().unwrap_or(0));
                let who = names
                    .iter()
                    .map(|name| seq::write_id(name))
                    .collect::<Vec<_>>()
                    .join(",");
                let line = format!("{indent}Note {position} of {who}: {text}");
                self.insert_line(self.last_content_line() + 1, line);
                Ok(())
            }
            Operation::EditNote { index, text } => {
                let lines = self.seq_note_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new("note_not_found", "no note at that index"));
                };
                let SeqLine::Note(occ) = seq::parse_seq_line(&self.lines[line_index]) else {
                    return Err(EditError::invalid_op());
                };
                let current = self.lines[line_index].clone();
                match occ.text_span {
                    Some((start, end)) => {
                        let mut new_text = current.clone();
                        new_text.replace_range(start..end, text);
                        self.lines[line_index] = new_text;
                    }
                    None => {
                        self.lines[line_index] = format!("{current}: {text}");
                    }
                }
                Ok(())
            }
            Operation::DeleteNote { index } => {
                let lines = self.seq_note_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new("note_not_found", "no note at that index"));
                };
                self.delete_line(line_index);
                Ok(())
            }
            Operation::AddActivation { participant } => {
                let indent = self.indent_at(self.header_index().unwrap_or(0));
                let line = format!("{indent}activate {}", seq::write_id(participant));
                self.insert_line(self.last_content_line() + 1, line);
                Ok(())
            }
            Operation::DeleteActivation { participant } => {
                let mut removed = false;
                for (index, line) in self.lines.iter().enumerate() {
                    if let SeqLine::Activate(id) = seq::parse_seq_line(line) {
                        if &id == participant {
                            self.delete_line(index);
                            removed = true;
                            break;
                        }
                    }
                }
                if !removed {
                    return Err(EditError::new(
                        "activation_not_found",
                        "no activation for that participant",
                    ));
                }
                Ok(())
            }
            Operation::AddBlock {
                kind,
                label,
                after_index,
            } => {
                if !matches!(
                    kind.as_str(),
                    "loop" | "alt" | "opt" | "par" | "critical" | "break" | "rect"
                ) {
                    return Err(EditError::invalid_value(&format!(
                        "unknown block kind {kind:?}"
                    )));
                }
                let lines = self.seq_message_lines();
                let at = match after_index {
                    Some(index) => lines
                        .get(*index)
                        .map(|line| *line + 1)
                        .unwrap_or_else(|| self.last_content_line() + 1),
                    None => self.last_content_line() + 1,
                };
                let indent = self.indent_at(self.header_index().unwrap_or(0));
                let label_suffix = match label.as_deref() {
                    Some(label) if !label.is_empty() => format!(" {label}"),
                    _ => String::new(),
                };
                self.insert_line(at, format!("{indent}{kind}{label_suffix}"));
                self.insert_line(at + 1, format!("{indent}end"));
                Ok(())
            }
            Operation::EditBlock { index, label } => {
                let lines = self.seq_block_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new("block_not_found", "no block at that index"));
                };
                if let Some(label) = label {
                    let SeqLine::BlockOpen(occ) = seq::parse_seq_line(&self.lines[line_index])
                    else {
                        return Err(EditError::invalid_op());
                    };
                    let current = self.lines[line_index].clone();
                    match occ.label_span {
                        Some((start, end)) => {
                            let mut new_text = current.clone();
                            new_text.replace_range(start..end, label);
                            self.lines[line_index] = new_text;
                        }
                        None => {
                            let trimmed = current.trim_end();
                            self.lines[line_index] = if label.is_empty() {
                                trimmed.to_owned()
                            } else {
                                format!("{trimmed} {label}")
                            };
                        }
                    }
                }
                Ok(())
            }
            Operation::DeleteBlock { index } => {
                let lines = self.seq_block_lines();
                let Some(line_index) = lines.get(*index).copied() else {
                    return Err(EditError::new("block_not_found", "no block at that index"));
                };
                // Find the matching end (counting nested block opens).
                let mut depth = 0i32;
                let mut end_at = None;
                for (at, line) in self.lines.iter().enumerate().skip(line_index) {
                    match seq::parse_seq_line(line) {
                        SeqLine::BlockOpen(_) | SeqLine::BoxStart(_) => depth += 1,
                        SeqLine::BlockEnd | SeqLine::BoxEnd => {
                            depth -= 1;
                            if depth == 0 {
                                end_at = Some(at);
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                let Some(end_at) = end_at else {
                    return Err(EditError::new("block_not_found", "the block has no end"));
                };
                self.delete_line(end_at);
                self.delete_line(line_index);
                Ok(())
            }
            _ => Err(EditError::new(
                "invalid_operation",
                "that operation does not belong to a sequence diagram",
            )),
        }
    }

    // -- sequence helpers ---------------------------------------------

    fn add_seq_participant(
        &mut self,
        id: Option<&str>,
        alias: Option<&str>,
        kind: &'static str,
    ) -> Result<(), EditError> {
        let view = self.seq_participants();
        let id = match id {
            Some(id) => {
                if view.iter().any(|known| known.id == id) {
                    return Err(EditError::new(
                        "duplicate_id",
                        format!("a participant {id:?} already exists"),
                    ));
                }
                id.to_owned()
            }
            None => {
                let used: HashSet<String> = view.iter().map(|known| known.id.clone()).collect();
                fresh_id_in("P", &used)
            }
        };
        let indent = self.indent_at(self.header_index().unwrap_or(0));
        let line = match alias {
            Some(alias) if !alias.is_empty() => {
                format!("{indent}{kind} {} as {alias}", seq::write_id(&id))
            }
            _ => format!("{indent}{kind} {}", seq::write_id(&id)),
        };
        // Insert after the last explicit participant line, else after the header.
        let at = view
            .iter()
            .filter_map(|occ| occ.line)
            .max()
            .map(|line| line + 1)
            .unwrap_or_else(|| self.header_index().unwrap_or(0) + 1);
        self.insert_line(at, line);
        Ok(())
    }

    fn seq_participants(&self) -> Vec<seq::ParticipantOcc> {
        let mut out: Vec<seq::ParticipantOcc> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for (index, line) in self.lines.iter().enumerate() {
            if let SeqLine::Participant(mut occ) | SeqLine::Create(mut occ) =
                seq::parse_seq_line(line)
            {
                occ_line(&mut occ, index);
                if seen.insert(occ.id.clone()) {
                    out.push(occ);
                }
            }
        }
        for line in &self.lines {
            if let SeqLine::Message(message) = seq::parse_seq_line(line) {
                for id in [message.from, message.to] {
                    if seen.insert(id.clone()) {
                        out.push(seq::ParticipantOcc {
                            id,
                            alias: None,
                            kind: "participant",
                            alias_span: None,
                            id_span: (0, 0),
                            id_quoted: false,
                            has_as: false,
                            line: None,
                        });
                    }
                }
            }
        }
        out
    }

    fn rename_seq_participant(
        &mut self,
        id: &str,
        alias: Option<&str>,
        new_id: Option<&str>,
    ) -> Result<(), EditError> {
        let mut changed = false;
        for index in 0..self.lines.len() {
            let text = self.lines[index].clone();
            match seq::parse_seq_line(&text) {
                SeqLine::Participant(occ) | SeqLine::Create(occ) if occ.id == id => {
                    let mut span_edits: Vec<((usize, usize), String)> = Vec::new();
                    if let Some(alias) = alias {
                        match occ.alias_span {
                            Some(span) => span_edits.push((span, alias.to_owned())),
                            None => {
                                // Append ` as alias` after the id.
                                let at = occ.id_span.1;
                                span_edits.push(((at, at), format!(" as {alias}")));
                            }
                        }
                    }
                    if let Some(new_id) = new_id {
                        span_edits.push((occ.id_span, seq::write_id(new_id)));
                    }
                    span_edits.sort_by_key(|((start, _), _)| std::cmp::Reverse(*start));
                    let mut new_text = text.clone();
                    for ((start, end), replacement) in span_edits {
                        new_text.replace_range(start..end, &replacement);
                    }
                    self.lines[index] = new_text;
                    changed = true;
                }
                SeqLine::Message(message) if message.from == id || message.to == id => {
                    let mut new_text = text.clone();
                    let mut delta = 0isize;
                    if message.from == id {
                        if let Some(new_id) = new_id {
                            let (start, end) = message.from_span;
                            new_text.replace_range(
                                (start as isize + delta) as usize..(end as isize + delta) as usize,
                                &seq::write_id(new_id),
                            );
                            delta += seq::write_id(new_id).len() as isize - (end - start) as isize;
                        }
                    }
                    if message.to == id {
                        if let Some(new_id) = new_id {
                            let (start, end) = message.to_span;
                            new_text.replace_range(
                                (start as isize + delta) as usize..(end as isize + delta) as usize,
                                &seq::write_id(new_id),
                            );
                        }
                    }
                    if new_id.is_some() {
                        self.lines[index] = new_text;
                        changed = true;
                    }
                }
                _ => {}
            }
        }
        if !changed && alias.is_none() && new_id.is_none() {
            return Ok(());
        }
        Ok(())
    }

    fn seq_message_lines(&self) -> Vec<usize> {
        self.lines
            .iter()
            .enumerate()
            .filter_map(|(index, line)| match seq::parse_seq_line(line) {
                SeqLine::Message(_) => Some(index),
                _ => None,
            })
            .collect()
    }

    fn seq_note_lines(&self) -> Vec<usize> {
        self.lines
            .iter()
            .enumerate()
            .filter_map(|(index, line)| match seq::parse_seq_line(line) {
                SeqLine::Note(_) => Some(index),
                _ => None,
            })
            .collect()
    }

    fn seq_block_lines(&self) -> Vec<usize> {
        self.lines
            .iter()
            .enumerate()
            .filter_map(|(index, line)| match seq::parse_seq_line(line) {
                SeqLine::BlockOpen(_) => Some(index),
                _ => None,
            })
            .collect()
    }

    fn last_message_or_block_line(&self) -> usize {
        self.seq_message_lines()
            .last()
            .copied()
            .unwrap_or_else(|| self.last_content_line())
    }

    // -- flowchart helpers --------------------------------------------

    fn last_content_line(&self) -> usize {
        // The last line that is not a trailing blank.
        let mut at = self.lines.len().saturating_sub(1);
        while at > 0 && self.lines[at].trim().is_empty() {
            at -= 1;
        }
        at
    }

    fn insert_node_line(&mut self, text: String, subgraph: Option<&str>) {
        let header = self.header_index().unwrap_or(0);
        let indent = self.indent_at(header);
        match subgraph {
            Some(sg) => {
                if let Ok(span) = self.subgraph_lines(sg) {
                    let inner = self.indent_at(span.start);
                    self.insert_line(span.end - 1, format!("{inner}    {text}"));
                    return;
                }
                self.insert_line(self.last_content_line() + 1, format!("{indent}{text}"));
            }
            None => {
                self.insert_line(self.last_content_line() + 1, format!("{indent}{text}"));
            }
        }
    }

    fn subgraph_lines(&self, id: &str) -> Result<SubgraphSpan, EditError> {
        let diagram = self.diagram();
        let mut depth = 0usize;
        let mut start = None;
        for (index, item) in diagram.items.iter().enumerate() {
            match item {
                Item::SubgraphStart(_) => {
                    if start.is_none() {
                        if let FlowLine::SubgraphStart(occ) =
                            flow::parse_flow_line(&diagram.lines[index].text)
                        {
                            if occ.id == id {
                                start = Some(index);
                                depth = 1;
                                continue;
                            }
                        }
                    } else {
                        depth += 1;
                    }
                }
                Item::SubgraphEnd => {
                    if start.is_some() {
                        depth -= 1;
                        if depth == 0 {
                            let start = start.unwrap();
                            let span = SubgraphSpan {
                                start,
                                end: index + 1,
                                direction_line: (start + 1..index)
                                    .find(|at| matches!(diagram.items[*at], Item::Direction(_))),
                            };
                            return Ok(span);
                        }
                    }
                }
                _ => {}
            }
        }
        Err(EditError::new(
            "subgraph_not_found",
            format!("no subgraph {id:?}"),
        ))
    }

    fn rewrite_node_ids(&mut self, from: &str, to: &str) {
        for index in 0..self.lines.len() {
            let text = self.lines[index].clone();
            match flow::parse_flow_line(&text) {
                FlowLine::Node(occ) if occ.id == from => {
                    let mut new_text = text.clone();
                    new_text.replace_range(occ.id_span.0..occ.id_span.1, &flow::write_id(to));
                    self.lines[index] = new_text;
                }
                FlowLine::Edge(occs, _links) => {
                    let mut new_text = text.clone();
                    let mut delta = 0isize;
                    for occ in &occs {
                        if occ.id == from {
                            let (start, end) = occ.id_span;
                            let replacement = flow::write_id(to);
                            new_text.replace_range(
                                (start as isize + delta) as usize..(end as isize + delta) as usize,
                                &replacement,
                            );
                            delta += replacement.len() as isize - (end - start) as isize;
                        }
                    }
                    self.lines[index] = new_text;
                }
                _ => {}
            }
        }
    }

    fn delete_flow_node(&mut self, id: &str) {
        let mut index = self.lines.len();
        while index > 0 {
            index -= 1;
            let text = self.lines[index].clone();
            match flow::parse_flow_line(&text) {
                FlowLine::Node(occ) if occ.id == id => {
                    self.delete_line(index);
                }
                FlowLine::Edge(occs, links) => {
                    if occs.iter().any(|occ| occ.id == id) {
                        let new_text = remove_node_from_edge_line(&text, &occs, &links, id);
                        match new_text {
                            Some(new_text) if !new_text.trim().is_empty() => {
                                self.lines[index] = new_text;
                            }
                            _ => self.delete_line(index),
                        }
                    }
                }
                _ => {}
            }
        }
    }

    /// Finds the edge named by (from, to, index) in diagram order.
    /// Returns the working line index and a re-parsed segment view.
    fn find_edge(
        &self,
        from: Option<&str>,
        to: Option<&str>,
        wanted_index: Option<usize>,
    ) -> Result<(usize, flow::EdgeOcc), EditError> {
        let not_found = || EditError::new("edge_not_found", "no such edge");
        let mut counter = 0usize;
        for (line_index, line) in self.lines.iter().enumerate() {
            if let FlowLine::Edge(occs, links) = flow::parse_flow_line(line) {
                for (segment, link) in links.iter().enumerate() {
                    let from_id = &occs[link.from].id;
                    let to_id = &occs[link.to].id;
                    let by_pair = (from.is_none() || from == Some(from_id.as_str()))
                        && (to.is_none() || to == Some(to_id.as_str()));
                    if wanted_index.is_some() {
                        if counter == wanted_index.unwrap() {
                            return Ok((line_index, link.clone()));
                        }
                    } else if by_pair {
                        let _ = segment;
                        return Ok((line_index, link.clone()));
                    }
                    counter += 1;
                }
            }
        }
        Err(not_found())
    }

    // -- class/style queries (list-only surface) -----------------------
}

struct SubgraphSpan {
    start: usize,
    end: usize, // line after `end`
    direction_line: Option<usize>,
}

#[derive(Clone)]
struct FlowNodeInfo {
    occ: flow::NodeOcc,
    line: usize,
    subgraph: Option<String>,
}

struct FlowNodes {
    nodes: Vec<FlowNodeInfo>,
    by_id: HashMap<String, usize>,
    subgraphs: Vec<String>,
    stack: Vec<String>,
}

fn register(
    nodes: &mut Vec<FlowNodeInfo>,
    by_id: &mut HashMap<String, usize>,
    occ: flow::NodeOcc,
    line: usize,
    subgraph: Option<String>,
    _diagram: &Diagram,
) {
    if let Some(existing) = by_id.get(&occ.id) {
        let info = &mut nodes[*existing];
        if occ.label.is_some() {
            info.occ.label = occ.label.clone();
        }
        if occ.form != NodeForm::Bare {
            info.occ = occ;
            info.line = line;
        }
        return;
    }
    by_id.insert(occ.id.clone(), nodes.len());
    nodes.push(FlowNodeInfo {
        occ,
        line,
        subgraph,
    });
}

fn fresh_id(prefix: &str, used: &HashMap<String, usize>) -> String {
    let mut n = 1usize;
    loop {
        let candidate = format!("{prefix}{n}");
        if !used.contains_key(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn fresh_id_in(prefix: &str, used: &HashSet<String>) -> String {
    let mut n = 1usize;
    loop {
        let candidate = format!("{prefix}{n}");
        if !used.contains(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn fresh_subgraph_id(view: &FlowNodes) -> String {
    let mut n = 1usize;
    loop {
        let candidate = format!("sg{n}");
        if !view.subgraphs.iter().any(|known| known == &candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn occ_line(occ: &mut seq::ParticipantOcc, line: usize) {
    occ.line = Some(line);
}

fn from_text(id: &str) -> String {
    seq::write_id(id)
}

fn check_patches(patches: &[Patch]) -> Result<(), EditError> {
    for pair in patches.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if b.start_byte < a.end_byte || (b.start_byte, b.end_byte) < (a.start_byte, a.end_byte) {
            return Err(EditError::invalid_op());
        }
    }
    Ok(())
}

fn set_header_direction(header: &str, direction: &str) -> String {
    let indent_len = header.len() - header.trim_start().len();
    let (indent, rest) = header.split_at(indent_len);
    let mut words: Vec<&str> = rest.trim_end_matches(';').split_whitespace().collect();
    if words.len() >= 2 && flow::is_direction(words[1]) {
        words[1] = direction;
    } else if words.len() >= 2 {
        words.insert(1, direction);
    } else {
        words.push(direction);
    }
    format!("{}{}", indent, words.join(" "))
}

fn relabel_line(text: &str, occ: &flow::NodeOcc, label: &str) -> String {
    let (label_start, label_end) = match occ.label_span {
        Some(span) => span,
        None => {
            // Bare node: grow brackets from the shape.
            let form = NodeForm::from_shape(occ.shape).unwrap_or(NodeForm::Rect);
            let rendered = flow::render_node(&occ.id, label, form, occ.shape);
            let (start, end) = occ.span;
            let mut out = String::with_capacity(text.len());
            out.push_str(&text[..start]);
            out.push_str(&rendered);
            out.push_str(&text[end..]);
            return out;
        }
    };
    // Can the new label live in the existing brackets unquoted? When it
    // contains the closer (or a quote), rewrite the whole node quoted.
    let needs_quote = label.contains(['"', '[', ']', '{', '}', '(', ')', ';'])
        || matches!(occ.form, NodeForm::Rhombus) && label.contains('}');
    if needs_quote {
        let rendered = flow::render_node(&occ.id, label, occ.form, occ.shape);
        let (start, end) = occ.span;
        let mut out = String::with_capacity(text.len());
        out.push_str(&text[..start]);
        out.push_str(&rendered);
        out.push_str(&text[end..]);
        out
    } else {
        let mut out = text.to_owned();
        out.replace_range(label_start..label_end, label);
        out
    }
}

fn segment_label(text: &str, segment: &flow::EdgeOcc) -> Option<String> {
    let _ = text;
    segment.label.clone()
}

fn relabel_edge_line(text: &str, segment: flow::EdgeOcc, label: Option<&str>) -> String {
    let mut line = text.to_owned();
    match (segment.label_span, label) {
        (Some((start, end)), Some(label)) => {
            if segment.label_form == LabelForm::Pipe {
                line.replace_range(start..end, label);
            } else {
                line.replace_range(start..end, label);
            }
        }
        (Some((start, end)), None) => {
            // Remove the label: pipe labels go with their pipes, colon
            // labels with their colon and following space.
            match segment.label_form {
                LabelForm::Pipe => {
                    // start is inside the pipes; find the surrounding `|`.
                    let open = line[..start].rfind('|').unwrap_or(start);
                    let close = line[end..].find('|').map(|at| at + end + 1).unwrap_or(end);
                    line.replace_range(open..close, "");
                }
                LabelForm::Colon => {
                    let colon = line[..start].rfind(':').unwrap_or(start);
                    line.replace_range(colon..end, "");
                }
                LabelForm::None => {}
            }
        }
        (None, Some(label)) => {
            // Insert `|label|` right after the arrow.
            let at = segment.arrow_span.1;
            line.insert_str(at, &format!("|{}|", flow::write_label(label, '"')));
        }
        (None, None) => {}
    }
    line
}

fn retype_edge_line(
    text: &str,
    segment: flow::EdgeOcc,
    arrow: &str,
    label: Option<&str>,
    _form: LabelForm,
) -> String {
    let mut line = text.to_owned();
    line.replace_range(segment.arrow_span.0..segment.arrow_span.1, arrow);
    let _ = label;
    line
}

fn delete_edge_segment(text: &str, segment: flow::EdgeOcc) -> String {
    let (start, end) = segment.segment_span;
    let mut line = String::with_capacity(text.len());
    line.push_str(&text[..start]);
    line.push_str(&text[end..]);
    // Collapse the double space a middle deletion leaves around arrows.
    let mut cleaned = String::new();
    let mut previous_space = false;
    for ch in line.chars() {
        if ch == ' ' {
            if previous_space {
                continue;
            }
            previous_space = true;
        } else {
            previous_space = false;
        }
        cleaned.push(ch);
    }
    cleaned.trim_end().to_owned()
}

/// Removes every occurrence of `id` from an edge line, re-joining the
/// survivors of a chain (`A --> B --> C` minus B is `A --> C`). Returns
/// `None` when nothing survives.
fn remove_node_from_edge_line(
    text: &str,
    occs: &[flow::NodeOcc],
    links: &[flow::EdgeOcc],
    id: &str,
) -> Option<String> {
    let indent_len = text.len() - text.trim_start().len();
    let indent = &text[..indent_len];
    let mut parts: Vec<(usize, String)> = Vec::new(); // node index -> rendered text
    for (at, occ) in occs.iter().enumerate() {
        if occ.id != id {
            parts.push((at, text[occ.span.0..occ.span.1].to_owned()));
        }
    }
    if parts.len() < 2 {
        return None;
    }
    let mut out = format!("{indent}{}", parts[0].1);
    for window in parts.windows(2) {
        let (left, right) = (&window[0], &window[1]);
        // The arrow between the original neighbours (or the first arrow
        // crossing the removed node).
        let link = links
            .iter()
            .find(|link| link.from == left.0 && link.to == right.0)
            .or_else(|| {
                links
                    .iter()
                    .find(|link| link.from <= right.0 && link.to >= left.0 && link.from <= left.0)
            })
            .unwrap_or(&links[0]);
        let arrow_text = &text[link.arrow_span.0..link.arrow_span.1];
        out.push_str(&format!(" {arrow_text} "));
        // Keep an existing label on a surviving link.
        if link.from == left.0 && link.to == right.0 {
            if let Some((start, end)) = link.label_span {
                match link.label_form {
                    LabelForm::Pipe => {
                        out.push_str(&text[start - 1..end + 1]);
                        out.push(' ');
                    }
                    LabelForm::Colon => {
                        let colon = text[..start].rfind(':').unwrap_or(start);
                        out.push_str(&text[colon..end]);
                        out.push(' ');
                    }
                    LabelForm::None => {}
                }
            }
        }
        out.push_str(&right.1);
    }
    Some(out.trim_end().to_owned())
}

fn is_flow_arrow(arrow: &str) -> bool {
    matches!(
        arrow,
        "---"
            | "-->"
            | "===>"
            | "==="
            | "==>"
            | "-.->"
            | "-.-"
            | "--x"
            | "--o"
            | "x--x"
            | "o--o"
            | "<-->"
            | "<--"
            | "--"
            | "~~~"
            | "->"
            | "=>"
            | "-x"
            | "-o"
            | "x-"
            | "o-"
            | "<->"
    )
}

fn is_seq_arrow(arrow: &str) -> bool {
    matches!(
        arrow,
        "-->>" | "--+" | "--)" | "--x" | "-->" | "->>" | "->" | "-+" | "-)" | "-x" | "--"
    )
}

/// Applies operations to a fence body and returns the JSON reply:
/// `{"changed", "patches"}` or `{"error", "message"}`.
pub fn edit_json(body: &str, request_json: &str) -> String {
    let value: Value = match serde_json::from_str(request_json) {
        Ok(value) => value,
        Err(_) => {
            return json!({"error": "invalid_request", "message": "invalid JSON"}).to_string();
        }
    };
    let Some(operations) = value.get("operations") else {
        return json!({"error": "invalid_request", "message": "give operations"}).to_string();
    };
    let operations: Vec<Operation> = match serde_json::from_value(operations.clone()) {
        Ok(operations) => operations,
        Err(_) => {
            return json!({"error": "invalid_operation", "message": "an operation is unknown or malformed"})
                .to_string();
        }
    };
    match plan_edits(body, &operations) {
        Ok(patches) => {
            let list: Vec<Value> = patches
                .iter()
                .map(|patch| {
                    json!({
                        "start_byte": patch.start_byte,
                        "end_byte": patch.end_byte,
                        "replacement": patch.replacement,
                    })
                })
                .collect();
            json!({"changed": !patches.is_empty(), "patches": list}).to_string()
        }
        Err(error) => json!({"error": error.code, "message": error.message}).to_string(),
    }
}
