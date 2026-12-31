//! Requests that name what they ask for in one field.

use serde::de::{DeserializeOwned, Error};
use serde_json::{Map, Value};

/// Reads `{"op": "move", "path": "A.md"}` as the variant `move` of an enum
/// with named fields. It is what `#[serde(tag = "op")]` reads, without the
/// second set of readers serde builds for that: they are a tenth of a browser
/// module, whose size is capped. A variant without fields is `Name {}`.
pub fn by_op<T: DeserializeOwned>(request: &[u8]) -> Result<T, serde_json::Error> {
    // As text: serde_json makes a second reader for bytes, and most crates read text.
    let text = std::str::from_utf8(request).map_err(Error::custom)?;
    named_by("op", serde_json::from_str(text)?)
}

/// [`by_op`] for fields already read, the variant named in the field `tag`.
pub fn named_by<T: DeserializeOwned>(
    tag: &'static str,
    mut fields: Map<String, Value>,
) -> Result<T, serde_json::Error> {
    let Some(Value::String(op)) = fields.remove(tag) else {
        return Err(Error::missing_field(tag));
    };
    let mut named = Map::new();
    named.insert(op, Value::Object(fields));
    T::deserialize(Value::Object(named))
}

#[cfg(test)]
mod tests {
    use super::by_op;

    #[derive(Debug, PartialEq, serde::Deserialize)]
    #[serde(rename_all = "snake_case", deny_unknown_fields)]
    enum Ask {
        Settings {},
        MoveNote {
            path: String,
            #[serde(default)]
            to: Option<String>,
        },
    }

    #[test]
    fn the_op_names_the_variant_and_the_rest_are_its_fields() {
        assert_eq!(
            by_op::<Ask>(br#"{"op":"settings"}"#).unwrap(),
            Ask::Settings {}
        );
        assert_eq!(
            by_op::<Ask>(br#"{"path":"A.md","op":"move_note"}"#).unwrap(),
            Ask::MoveNote {
                path: "A.md".into(),
                to: None
            }
        );
        for wrong in [
            "{}",
            "[]",
            r#"{"op":1}"#,
            r#"{"op":"else"}"#,
            r#"{"op":"move_note"}"#,
            r#"{"op":"move_note","path":"A.md","more":1}"#,
        ] {
            assert!(by_op::<Ask>(wrong.as_bytes()).is_err(), "{wrong}");
        }
    }
}
