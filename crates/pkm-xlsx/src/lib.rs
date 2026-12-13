//! An export-only XLSX writer: values and formulas, no dependency on a
//! vault or a host. The output is a standard Office Open XML workbook.

use std::fmt::Write as _;

/// One cell: shown text and, for a formula cell, the formula after `=` with
/// its cached value in `text`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cell {
    pub text: String,
    pub formula: Option<String>,
}

impl Cell {
    pub fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            formula: None,
        }
    }

    pub fn formula(formula: impl Into<String>, value: impl Into<String>) -> Self {
        Self {
            text: value.into(),
            formula: Some(formula.into()),
        }
    }
}

/// One worksheet. Row 1 is the first row; cells past a row's length are empty.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<Cell>>,
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if (c as u32) < 0x20 => {}
            c => out.push(c),
        }
    }
    out
}

fn column(mut index: usize) -> String {
    let mut out = String::new();
    loop {
        let digit = index % 26;
        out.insert(0, char::from(b'A' + digit as u8));
        if index < 26 {
            return out;
        }
        index = index / 26 - 1;
    }
}

fn numeric(text: &str) -> bool {
    let text = text.trim();
    !text.is_empty() && text.parse::<f64>().is_ok()
}

fn sheet_xml(sheet: &Sheet) -> String {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>",
    );
    for (row_index, row) in sheet.rows.iter().enumerate() {
        let _ = write!(out, "<row r=\"{}\">", row_index + 1);
        for (column_index, cell) in row.iter().enumerate() {
            let reference = format!("{}{}", column(column_index), row_index + 1);
            match &cell.formula {
                Some(formula) => {
                    let _ = write!(
                        out,
                        "<c r=\"{reference}\"><f>{}</f><v>{}</v></c>",
                        escape(formula),
                        escape(&cell.text)
                    );
                }
                None if cell.text.is_empty() => {}
                None if numeric(&cell.text) => {
                    let _ = write!(
                        out,
                        "<c r=\"{reference}\"><v>{}</v></c>",
                        escape(cell.text.trim())
                    );
                }
                None => {
                    let _ = write!(
                        out,
                        "<c r=\"{reference}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                        escape(&cell.text)
                    );
                }
            }
        }
        out.push_str("</row>");
    }
    out.push_str("</sheetData></worksheet>");
    out
}

fn workbook_xml(sheets: &[Sheet]) -> String {
    let mut tabs = String::new();
    for (index, sheet) in sheets.iter().enumerate() {
        let _ = write!(
            tabs,
            "<sheet name=\"{}\" sheetId=\"{}\" r:id=\"rId{}\"/>",
            escape(&sheet.name),
            index + 1,
            index + 1
        );
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" \
         xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\
         <sheets>{tabs}</sheets></workbook>"
    )
}

fn workbook_rels(sheets: &[Sheet]) -> String {
    let mut rels = String::new();
    for index in 0..sheets.len() {
        let _ = write!(
            rels,
            "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{}.xml\"/>",
            index + 1,
            index + 1
        );
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{rels}</Relationships>"
    )
}

fn content_types(sheets: &[Sheet]) -> String {
    let mut overrides = String::new();
    for index in 0..sheets.len() {
        let _ = write!(
            overrides,
            "<Override PartName=\"/xl/worksheets/sheet{}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>",
            index + 1
        );
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"xml\" ContentType=\"application/xml\"/>\
        <Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>\
        {overrides}</Types>"
    )
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                crc >> 1 ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_le_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_le_bytes());
}

/// The bytes of a valid .xlsx workbook. Entries are stored (not deflated):
/// OOXML readers accept stored ZIP entries, and this keeps the writer small
/// and deterministic with no third-party dependency.
pub fn workbook(sheets: &[Sheet]) -> Vec<u8> {
    let mut parts: Vec<(String, Vec<u8>)> = Vec::new();
    parts.push((
        "[Content_Types].xml".into(),
        content_types(sheets).into_bytes(),
    ));
    parts.push(("_rels/.rels".into(),
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
         <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
         <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>\
         </Relationships>".to_owned().into_bytes()));
    parts.push(("xl/workbook.xml".into(), workbook_xml(sheets).into_bytes()));
    parts.push((
        "xl/_rels/workbook.xml.rels".into(),
        workbook_rels(sheets).into_bytes(),
    ));
    for (index, sheet) in sheets.iter().enumerate() {
        parts.push((
            format!("xl/worksheets/sheet{}.xml", index + 1),
            sheet_xml(sheet).into_bytes(),
        ));
    }

    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, data) in &parts {
        let offset = out.len() as u32;
        let name = name.as_bytes();
        let checksum = crc32(data);
        push_u32(&mut out, 0x0403_4b50);
        push_u16(&mut out, 20);
        push_u16(&mut out, 0);
        push_u16(&mut out, 0);
        push_u16(&mut out, 0);
        push_u16(&mut out, 0);
        push_u32(&mut out, checksum);
        push_u32(&mut out, data.len() as u32);
        push_u32(&mut out, data.len() as u32);
        push_u16(&mut out, name.len() as u16);
        push_u16(&mut out, 0);
        out.extend_from_slice(name);
        out.extend_from_slice(data);

        push_u32(&mut central, 0x0201_4b50);
        push_u16(&mut central, 20);
        push_u16(&mut central, 20);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u32(&mut central, checksum);
        push_u32(&mut central, data.len() as u32);
        push_u32(&mut central, data.len() as u32);
        push_u16(&mut central, name.len() as u16);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u16(&mut central, 0);
        push_u32(&mut central, 0);
        push_u32(&mut central, offset);
        central.extend_from_slice(name);
    }
    let central_offset = out.len() as u32;
    out.extend_from_slice(&central);
    push_u32(&mut out, 0x0605_4b50);
    push_u16(&mut out, 0);
    push_u16(&mut out, 0);
    push_u16(&mut out, parts.len() as u16);
    push_u16(&mut out, parts.len() as u16);
    push_u32(&mut out, central.len() as u32);
    push_u32(&mut out, central_offset);
    push_u16(&mut out, 0);
    out
}
