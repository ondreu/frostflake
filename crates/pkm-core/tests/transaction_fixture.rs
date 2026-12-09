//! The shared two-unit transaction fixture: desktop, web, and MCP apply the
//! same steps to the same synthetic note and must write these bytes.

use pkm_core::transaction::{Patch, Step, apply_patches, plan_transaction};
use sha2::{Digest, Sha256};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    source: String,
    steps: Vec<Step>,
    patches: Vec<Patch>,
    expected: String,
    expected_sha256: String,
}

#[test]
fn the_shared_two_unit_fixture_plans_and_applies() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("fixtures/transaction/two-unit.json")).expect("fixture");
    let patches = plan_transaction(&fixture.source, &fixture.steps).expect("plan");
    assert_eq!(patches, fixture.patches);
    let edited = apply_patches(&fixture.source, &patches).expect("apply");
    assert_eq!(edited, fixture.expected);
    let digest: String = Sha256::digest(edited.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(digest, fixture.expected_sha256);
}
