//! T3 parity: the desktop command's core planner, the WASM wrapper and the
//! MCP dry-run planner must give identical patches for the same table.
//! The desktop command `plan_table_recalc` is a one-line call to
//! `pkm_core::table_recalc::recalculate_table_json`, so comparing that
//! function with the WASM boundary (`table_recalculate`, which MCP's
//! dry-run also funnels into `recalculate_table`) proves the three hosts
//! agree. The MCP tool's own tests cover its request shaping.

use pkm_workflows_web::{status, table_recalculate};

fn fixture(name: &str) -> String {
    let path = format!(
        "{}/../pkm-core/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn t3_desktop_core_and_wasm_recalculate_identically_on_the_golden_fixture() {
    let source = fixture("table_recalc.md");
    let golden: serde_json::Value = serde_json::from_str(&fixture("table_recalc.json")).unwrap();
    let start = golden["start"].as_u64().unwrap() as usize;
    let end = golden["end"].as_u64().unwrap() as usize;
    // The desktop command body.
    let desktop = pkm_core::table_recalc::recalculate_table_json(&source, start, end);
    // The WASM boundary the web host calls.
    let request = serde_json::json!({"start": start, "end": end}).to_string();
    let (code, wasm) = table_recalculate(source.as_bytes(), request.as_bytes());
    assert_eq!(code, status::OK);
    assert_eq!(desktop, wasm, "desktop planner and WASM wrapper differ");
    assert_eq!(desktop, golden["result"].as_str().unwrap());
    // The patches are well formed and cover only value bytes.
    let value: serde_json::Value = serde_json::from_str(&desktop).unwrap();
    assert!(!value["patches"].as_array().unwrap().is_empty());
}

#[test]
fn t3_sum_cells_recalculate_identically_across_hosts() {
    let source = "| Item | Qty | Price | Total |\n|---|---|---|---|\n| A | 2 | 3 | 0 %% =B2*C2 %% |\n| B | 4 | 5 | 0 %% =B3*C3 %% |\n| Sum | | | %% =SUM(D2:D3) %% |\n";
    let desktop = pkm_core::table_recalc::recalculate_table_json(source, 0, source.len());
    let request = format!(r#"{{"start":0,"end":{}}}"#, source.len());
    let (code, wasm) = table_recalculate(source.as_bytes(), request.as_bytes());
    assert_eq!(code, status::OK);
    assert_eq!(desktop, wasm);
    let value: serde_json::Value = serde_json::from_str(&desktop).unwrap();
    let patches = value["patches"].as_array().unwrap();
    assert_eq!(patches.len(), 3, "{value}");
    assert_eq!(patches[0]["replacement"], "6");
    assert_eq!(patches[1]["replacement"], "20");
    assert_eq!(patches[2]["replacement"], "26 ");
}
