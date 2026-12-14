//! A small, synchronous Knap-subset template engine for Frostflake.
//!
//! No clock, no I/O, no regex: the host supplies variables, filters, an
//! optional per-interpolation escape hook and the current local time.

pub mod error;
pub mod eval;
pub mod filter;
pub mod parse;
pub mod value;

pub use error::{Diagnostic, Kind, RenderResult};
pub use eval::{Limits, Options, UnknownPolicy};
pub use filter::Registry;

/// The shared text/collection filters every host registers.
pub fn slice1() -> Registry {
    Registry::slice1()
}
pub use value::Value;

pub fn render(
    source: &str,
    vars: &Value,
    registry: &Registry,
    options: &Options<'_>,
) -> RenderResult {
    eval::render(source, vars, registry, options)
}
