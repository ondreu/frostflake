#![allow(dead_code)]
#![allow(
    clippy::collapsible_if,
    clippy::collapsible_match,
    clippy::redundant_closure,
    clippy::question_mark,
    clippy::manual_strip,
    clippy::unnecessary_unwrap,
    clippy::match_like_matches_macro,
    clippy::if_same_then_else,
    clippy::indexing_slicing,
    clippy::self_assignment
)]
#![allow(unused_variables)]

//! A lossless model of one Mermaid fence body.
//!
//! Parsing never normalises: every source line keeps its exact bytes
//! and span, lines the parser does not understand stay `Opaque`, and
//! [`Diagram::print`] of an unedited diagram is byte-identical to the
//! input. Edits plan byte patches against the body, so bytes outside
//! the patches — comments, blank lines, opaque lines, other fences in
//! the note — never change. See `docs/mermaid-editor.md`.

mod class;
mod edit;
mod flow;
mod json;
mod model;
mod seq;
mod state;

pub use edit::{EditError, Operation, edit_json, plan_edits};
pub use json::{Fence, edit_note_json, find_fences, model_json};
pub use model::{Diagram, DiagramKind, Patch};

/// Parses one fence body (the text between the ```mermaid line's end and
/// the closing fence line's start, line endings included as written).
pub fn parse(body: &str) -> Diagram {
    Diagram::parse(body)
}
