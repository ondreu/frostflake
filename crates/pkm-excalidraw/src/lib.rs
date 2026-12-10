//! Excalidraw drawings as the Obsidian Excalidraw plugin keeps them, shared
//! by every host (desktop, MCP, and the web through the WASM ABI).
//!
//! - [`format`]: parse, validate, and serialize `Name.excalidraw.md` notes
//!   (frontmatter, `# Excalidraw Data`, `## Text Elements`, and the
//!   `## Drawing` block as `compressed-json` or `json`) and plain
//!   `.excalidraw` JSON files; plan a save as one byte patch that touches only
//!   the text-element and drawing parts.
//! - [`host`]: the JSON results the hosts share (read, plan a save, new
//!   file), so the web and the desktop return identical text.
//! - [`lz`]: LZ-String's Base64 form, which the plugin uses for
//!   `compressed-json`.
//! - [`agent`]: a compact, agent-friendly view of the elements and simple
//!   element operations (add, update, delete) that fill in the Excalidraw
//!   fields the plugin needs.
//!
//! Nothing here touches the file system: hosts read the file and write the
//! planned patch or new text through their shared write path.
//! See `docs/excalidraw.md`.

pub mod agent;
pub mod format;
pub mod host;
pub mod lz;
