//! Export-only XLSX bridge for both hosts. The request is JSON
//! `{"name": "Sheet1", "rows": [[{"text": "Qty", "formula": null}, ...]]}`;
//! formula cells carry the formula after `=` and their cached shown value.
//! Nothing is written to a vault: the caller saves the returned bytes.

use pkm_xlsx::{Cell, Sheet};

#[derive(serde::Deserialize)]
pub struct RequestCell {
    pub text: String,
    #[serde(default)]
    pub formula: Option<String>,
}

#[derive(serde::Deserialize)]
pub struct Request {
    #[serde(default)]
    pub name: Option<String>,
    pub rows: Vec<Vec<RequestCell>>,
}

/// The bytes of one workbook, or an error in words for a malformed request.
pub fn export(request: &[u8]) -> Result<Vec<u8>, String> {
    let request: Request = serde_json::from_slice(request).map_err(|error| error.to_string())?;
    if request.rows.len() > 1_000_000 {
        return Err("too many rows".to_owned());
    }
    let sheet = Sheet {
        name: request
            .name
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "Sheet1".to_owned()),
        rows: request
            .rows
            .into_iter()
            .map(|row| {
                row.into_iter()
                    .take(16_384)
                    .map(|cell| Cell {
                        text: cell.text,
                        formula: cell.formula,
                    })
                    .collect()
            })
            .collect(),
    };
    Ok(pkm_xlsx::workbook(&[sheet]))
}
