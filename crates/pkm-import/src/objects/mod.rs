//! Turning a folder of notes into objects: which notes are the same kind of
//! thing ([`detect`]), what the person decided about it ([`Choices`]), and
//! the exact files that follow ([`convert`]). Pure, so the app, the web app
//! and MCP suggest, preview and write the same thing.

mod convert;
mod detect;
mod facts;
mod front;
mod model;
mod words;

pub(crate) use convert::convert;
pub(crate) use facts::TYPES;
pub use model::*;

use crate::source::Snapshot;

/// The kinds of thing found in a source, with reasons, examples and
/// properties. Reads only the snapshot.
pub fn suggest(snapshot: &Snapshot) -> Suggestions {
    let notes = facts::gather(snapshot);
    detect::detect(&notes).suggestions(&notes)
}
