//! What every refused tool call says: a stable `error` code and a `message`
//! in words that names what the call named (the path, the index, the field).
//! The tools set the code; this module fills in whatever the reply still
//! lacks, so no refusal leaves the server as a bare code.

use std::{collections::BTreeSet, path::Path};

use rmcp::model::{CallToolResponse, CallToolResult, JsonObject};
use serde_json::{Value, json};

/// The arguments that name a file or a folder, in the order they are named.
const PATH_ARGUMENTS: [&str; 8] = [
    "path",
    "new_path",
    "archive_path",
    "target_path",
    "note_path",
    "artifact_path",
    "trash_path",
    "folder",
];

/// The arguments that pick one thing inside a file.
const INDEX_ARGUMENTS: [&str; 5] = ["index", "table_index", "line", "row", "column"];

/// The start of rmcp's message for arguments that do not fit a tool's input.
const BAD_ARGUMENTS: &str = "failed to deserialize parameters";

/// The sentence for a code the tool gave without one.
pub(crate) fn sentence(code: &str) -> Option<&'static str> {
    Some(match code {
        "read_only" => {
            "This server is read-only. The user can start it without --read-only (over HTTP: with --allow-write)."
        }
        "no_sync" => "This vault is not synced to other devices.",
        "conflict" => {
            "The file changed since the revision you gave, so nothing was written; read it again \
             and retry with its current revision."
        }
        "invalid_revision" => {
            "A revision is the 64-character hexadecimal value a read of the file returned."
        }
        "invalid_request" => "The arguments of this call do not fit together.",
        "batch_unavailable" => {
            "This write goes through the batch journal; start the server with batch state."
        }
        "recovery_required" => {
            "The save could not finish and both versions were kept; review the recovery record \
             before writing again."
        }
        "sync_failed" => "The change was written but could not be confirmed on disk.",
        "table_not_found" => "The note has no Markdown table at this index.",
        "not_a_note" => "The path does not name a Markdown note (.md).",
        "diagram_not_found" => {
            "The note has no mermaid diagram at this index (from 0). To make one, write a ```mermaid \
             block with edit_note or create_note; help with topic diagrams says what can be drawn."
        }
        "unportable_path" => "A file or folder name in the path does not work on every system.",
        "kit_mismatch" => "The recovery kit does not belong to this vault.",
        "invalid_task_query" => "The task query could not be read.",
        "confirmation_required" => "This needs the person's confirmation; nothing was written.",
        "exists" => "There is already a file at the target path; nothing was overwritten.",
        "note_exists" => "A note with this name already exists; nothing was overwritten.",
        "equivalent_exists" => {
            "A file whose name differs only in upper and lower case (or Unicode form) already \
             exists; nothing was overwritten."
        }
        "equivalent_folder_exists" => {
            "A folder whose name differs only in upper and lower case (or Unicode form) already \
             exists; use its spelling."
        }
        "case_collision" => {
            "The name differs only in upper and lower case (or Unicode form) from an existing one."
        }
        "folder_not_found" => "The target folder does not exist.",
        "note_not_found" => "There is no file at this path.",
        "links_changed" => {
            "A note that links here changed since the preview, so nothing was written; preview \
             again."
        }
        "link_problems" => "Some links to this file cannot be rewritten, so nothing was written.",
        "tags_changed" => "The notes with this tag changed since the preview; preview again.",
        "move_not_alone" => "A move is the only item of its batch.",
        "delete_unavailable" => {
            "This server runs with a test-recovery directory, where files are not deleted; start it \
             with PKM_BATCH_STATE instead."
        }
        "move_unavailable" => {
            "This server runs with a test-recovery directory, where files are not moved; start it \
             with PKM_BATCH_STATE instead."
        }
        "untyped_note" => {
            "The note has no type yet, so there is nothing to carry over; set its property type \
             with an apply_batch set_frontmatter."
        }
        "missing_frontmatter" => {
            "The note has no properties yet; set its property type with an apply_batch set_frontmatter."
        }
        "unresolved_type" => "No note type matches this item.",
        "invalid_note_path" => {
            "The path is not a note path: give a path relative to the vault, ending in .md, with \
             no hidden folders."
        }
        "invalid_pinned" => "The pin list could not be read.",
        "invalid_task" => "The text is not a task line.",
        "task_exists" => "This task is already there.",
        "unchanged" => "Nothing would change.",
        "not_text" => "The file is not UTF-8 text.",
        "out_of_scope" => "The path is outside the folders this client may use.",
        "no_history" => "This vault keeps no version history.",
        "version_not_found" => "No retained version has this revision.",
        "approval_required" => "Show the user the preview and ask before applying.",
        "artifact_path_required" => "Give path, ending in .artifact.html.",
        "fence_selector_required" => {
            "For an artifact inside a note give fence_start_byte, the byte offset of its opening \
             fence."
        }
        "heading_required" => {
            "Give heading: the exact text of the heading to put the artifact under."
        }
        "inline_limit_exceeded" => {
            "The content is too large for an inline artifact; use placement file."
        }
        "invalid_placement" => "placement is inline or file.",
        "title_required" => "Give a title that is not empty.",
        "unsupported_artifact_type" => "The only artifact type is html.",
        "not_an_artifact_file" => "A standalone artifact's path ends in .artifact.html.",
        "too_large" => "The content is larger than the limit.",
        "scope_required" => "These tools need full-vault scope.",
        _ => return None,
    })
}

/// What to do about a refused change of Home.
fn hearth_sentence(code: &str) -> Option<&'static str> {
    Some(match code {
        "follows_or_source" => {
            "Give either follows (an .artifact.html file) or source (a page of its own), not both."
        }
        "card_follows_artifact" => {
            "This card shows the artifact file named in follows; edit that file with \
             update_artifact, or set follows to \"\" to give the card its own page first."
        }
        "built_in_card" => "A built-in card cannot follow an artifact; add a new card instead.",
        "artifact_path_required" => "A card follows a file whose path ends in .artifact.html.",
        "card_not_found" => "No card has this id; list_home_cards gives them.",
        "card_file_exists" => "A card file with this id is there already; choose another id.",
        "update_one_kind_at_a_time" => {
            "Give source alone, or title, template and follows without source."
        }
        "unsafe_card_id" => "A card id is c_ and then letters, digits, _ or -.",
        "invalid_grid" => {
            "A grid is {\"wide\": {\"x\", \"y\", \"w\", \"h\"}, \"medium\": the same or left out} in whole cells."
        }
        "artifact_too_large" => "A page is at most 2 MiB.",
        _ => return None,
    })
}

/// The arguments a schema names, also in its alternatives (`edit_table` has
/// one per kind of file).
fn named_arguments<'a>(
    schema: &'a JsonObject,
    root: &'a JsonObject,
    names: &mut BTreeSet<&'a str>,
    depth: usize,
) {
    if depth > 6 {
        return;
    }
    if let Some(Value::Object(properties)) = schema.get("properties") {
        names.extend(properties.keys().map(String::as_str));
    }
    if let Some(Value::Object(target)) = schema
        .get("$ref")
        .and_then(Value::as_str)
        .and_then(|path| path.strip_prefix("#/$defs/"))
        .and_then(|name| root.get("$defs")?.get(name))
    {
        named_arguments(target, root, names, depth + 1);
    }
    for key in ["oneOf", "anyOf", "allOf"] {
        for part in schema
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if let Value::Object(part) = part {
                named_arguments(part, root, names, depth + 1);
            }
        }
    }
}

/// An argument the tool does not have. serde would drop it in silence and
/// the call would do something else than the client meant, so it is refused
/// before the tool runs, naming the arguments there are.
pub(crate) fn unknown_arguments(
    tool: &str,
    arguments: &JsonObject,
    schema: Option<&JsonObject>,
) -> Option<CallToolResult> {
    let schema = schema?;
    if schema
        .get("additionalProperties")
        .is_some_and(|more| more != false)
    {
        return None;
    }
    let mut known = BTreeSet::new();
    named_arguments(schema, schema, &mut known, 0);
    let unknown: Vec<&str> = arguments
        .keys()
        .filter(|key| !known.contains(key.as_str()))
        .map(String::as_str)
        .collect();
    if unknown.is_empty() {
        return None;
    }
    let required: Vec<&str> = schema
        .get("required")
        .and_then(Value::as_array)
        .map(|names| names.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let takes: Vec<String> = known
        .iter()
        .map(|key| {
            if required.contains(key) {
                format!("{key} (required)")
            } else {
                (*key).to_owned()
            }
        })
        .collect();
    let takes = if takes.is_empty() {
        "no arguments".to_owned()
    } else {
        takes.join(", ")
    };
    Some(CallToolResult::structured_error(json!({
        "error": "unknown_argument",
        "message": format!(
            "{tool} has no argument {}, so nothing was done. It takes: {takes}.",
            unknown
                .iter()
                .map(|key| format!("`{}`", key.chars().take(60).collect::<String>()))
                .collect::<Vec<_>>()
                .join(", ")
        ),
    })))
}

/// Fills in the `message` of a refused call: the sentence for its code when
/// the tool gave none, followed by the paths and indexes the call named.
/// Arguments that did not fit the tool's input get the code
/// `invalid_request` and name the field.
pub(crate) fn explain(
    response: CallToolResponse,
    arguments: &JsonObject,
    schema: Option<&JsonObject>,
    root: &Path,
) -> CallToolResponse {
    let CallToolResponse::Complete(result) = response else {
        return response;
    };
    if result.is_error != Some(true) {
        return CallToolResponse::Complete(result);
    }
    match &result.structured_content {
        Some(Value::Object(object)) => {
            let mut object = object.clone();
            let code = object
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("request_failed")
                .to_owned();
            let mut message = object
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_owned)
                // Some refusals carry their own code as the message.
                .map(|message| {
                    sentence(&message)
                        .or_else(|| hearth_sentence(&message))
                        .map_or(message, str::to_owned)
                })
                .filter(|message| !message.trim().is_empty())
                .unwrap_or_else(|| {
                    sentence(&code).map_or_else(
                        || format!("The request was refused ({code})."),
                        str::to_owned,
                    )
                });
            let named = named(arguments, &message, root);
            if !named.is_empty() {
                message = format!("{message} [{}]", named.join(", "));
            }
            object.insert("message".into(), scrubbed(&message, root).into());
            CallToolResponse::Complete(CallToolResult::structured_error(Value::Object(object)))
        }
        _ => {
            let text = result
                .content
                .iter()
                .find_map(|content| content.as_text().map(|text| text.text.clone()));
            let Some(text) = text.filter(|text| text.starts_with(BAD_ARGUMENTS)) else {
                return CallToolResponse::Complete(result);
            };
            let fields = bad_fields(&text, arguments, schema);
            let mut message = text;
            if !fields.is_empty() {
                message = format!("{message} [field: {}]", fields.join(", "));
            }
            CallToolResponse::Complete(CallToolResult::structured_error(json!({
                "error": "invalid_request",
                "message": scrubbed(&message, root),
            })))
        }
    }
}

/// `key: value` for every path and index the call named that the message
/// does not already hold. Only vault-relative paths are repeated, so a reply
/// never carries a path of the machine.
fn named(arguments: &JsonObject, message: &str, root: &Path) -> Vec<String> {
    let mut named = Vec::new();
    for key in PATH_ARGUMENTS {
        if let Some(path) = arguments.get(key).and_then(Value::as_str)
            && !path.is_empty()
            && relative(path, root)
            && !message.contains(path)
        {
            named.push(format!("{key}: {path}"));
        }
    }
    for key in INDEX_ARGUMENTS {
        // An edit tool takes its row and column inside `edit`.
        let value = arguments
            .get(key)
            .or_else(|| arguments.get("edit").and_then(|edit| edit.get(key)));
        if let Some(number) = value.and_then(Value::as_u64) {
            named.push(format!("{key}: {number}"));
        }
    }
    named
}

fn relative(path: &str, root: &Path) -> bool {
    !(path.starts_with('/')
        || path.starts_with('\\')
        || path.starts_with('~')
        || path.get(1..2) == Some(":")
        || path.chars().count() > 300
        || root.to_str().is_some_and(|root| path.contains(root)))
}

/// The message without the vault's place on this machine.
fn scrubbed(message: &str, root: &Path) -> String {
    match root.to_str() {
        Some(root) if root.len() > 1 => message.replace(root, "<vault>"),
        _ => message.to_owned(),
    }
}

/// The arguments whose JSON type is not the one the tool's input schema
/// asks for, else those holding the value the message quotes.
fn bad_fields(message: &str, arguments: &JsonObject, schema: Option<&JsonObject>) -> Vec<String> {
    let properties = schema
        .and_then(|schema| schema.get("properties"))
        .and_then(Value::as_object);
    let mut fields: Vec<String> = arguments
        .iter()
        .filter(|(key, value)| {
            properties
                .and_then(|properties| properties.get(key.as_str()))
                .is_some_and(|expected| !fits(value, expected))
        })
        .map(|(key, _)| key.clone())
        .collect();
    if fields.is_empty() {
        quoted_at("", &Value::Object(arguments.clone()), message, &mut fields);
        fields.truncate(3);
    }
    fields
}

/// Whether the value's JSON type is one the property allows. A schema that
/// names no type allows every value.
fn fits(value: &Value, expected: &Value) -> bool {
    let allowed: Vec<&str> = match expected.get("type") {
        Some(Value::String(kind)) => vec![kind.as_str()],
        Some(Value::Array(kinds)) => kinds.iter().filter_map(Value::as_str).collect(),
        _ => return true,
    };
    let unsigned = expected.get("minimum").and_then(Value::as_i64) == Some(0);
    allowed.iter().any(|kind| match *kind {
        "string" => value.is_string(),
        "integer" => value.is_u64() || (!unsigned && value.is_i64()),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        "null" => value.is_null(),
        _ => true,
    })
}

/// The places whose value serde quotes in its message, such as
/// `string "three"` or `integer `-1``.
fn quoted_at(at: &str, value: &Value, message: &str, found: &mut Vec<String>) {
    let quoted = match value {
        Value::String(text) => Some(format!("string {text:?}")),
        Value::Number(number) if number.is_f64() => Some(format!("floating point `{number}`")),
        Value::Number(number) => Some(format!("integer `{number}`")),
        Value::Bool(flag) => Some(format!("boolean `{flag}`")),
        _ => None,
    };
    if quoted.is_some_and(|quoted| message.contains(&quoted)) && !at.is_empty() {
        found.push(at.to_owned());
    }
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                let place = if at.is_empty() {
                    key.clone()
                } else {
                    format!("{at}.{key}")
                };
                quoted_at(&place, value, message, found);
            }
        }
        Value::Array(items) => {
            for (index, value) in items.iter().enumerate() {
                quoted_at(&format!("{at}[{index}]"), value, message, found);
            }
        }
        _ => {}
    }
}
