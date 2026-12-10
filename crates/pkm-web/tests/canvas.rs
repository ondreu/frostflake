//! Canvas plans over the web boundary: the same patches as the core, the
//! same error codes as MCP and the desktop, and requests checked strictly.

use pkm_web::{
    canvas_changes, canvas_edit, pkm_canvas_changes, pkm_result_len, pkm_result_ptr, status,
};
use serde_json::{Value, json};

const BOARD: &str = "\u{feff}{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"a\",\"type\":\"text\",\"text\":\"Pump\",\"x\":0,\"y\":0,\"width\":200,\"height\":60,\"x-plugin\":1}\r\n\t],\r\n\t\"edges\":[]\r\n}\r\n";

fn patched(source: &str, plan: &Value) -> String {
    let start = plan["start_byte"].as_u64().unwrap() as usize;
    let end = plan["end_byte"].as_u64().unwrap() as usize;
    format!(
        "{}{}{}",
        &source[..start],
        plan["replacement"].as_str().unwrap(),
        &source[end..]
    )
}

fn plan(request: &Value) -> (i32, Value) {
    let (code, json) = canvas_changes(BOARD.as_bytes(), request.to_string().as_bytes());
    (code, serde_json::from_str(&json).unwrap())
}

#[test]
fn a_list_of_changes_is_one_patch_in_the_files_layout() {
    let (code, answer) = plan(&json!({"ops": [
        {"op": "add", "node": {"id": "b", "type": "group", "label": "Plant",
            "x": -50, "y": -50, "width": 600, "height": 400, "color": "5"}},
        {"op": "connect", "edge": {"id": "e", "fromNode": "a", "toNode": "b",
            "fromSide": "right", "toSide": "left"}},
        {"op": "edit", "id": "a", "text": "Pump \"B\""},
    ]}));
    assert_eq!(code, status::OK);
    assert_eq!(
        patched(BOARD, &answer),
        "\u{feff}{\r\n\t\"nodes\":[\r\n\t\t{\"id\":\"a\",\"type\":\"text\",\"text\":\"Pump \\\"B\\\"\",\"x\":0,\"y\":0,\"width\":200,\"height\":60,\"x-plugin\":1},\r\n\t\t{\"id\":\"b\",\"type\":\"group\",\"label\":\"Plant\",\"x\":-50,\"y\":-50,\"width\":600,\"height\":400,\"color\":\"5\"}\r\n\t],\r\n\t\"edges\":[\r\n\t\t{\"id\":\"e\",\"fromNode\":\"a\",\"fromSide\":\"right\",\"toNode\":\"b\",\"toSide\":\"left\"}\r\n\t]\r\n}\r\n"
    );
    // The same plan as the core's, and as a single edit for a single card.
    let request = json!({"ops": [{"op": "edit", "id": "a", "x": 40, "y": -2}]});
    assert_eq!(
        canvas_changes(BOARD.as_bytes(), request.to_string().as_bytes()).1,
        pkm_core::canvas::canvas_changes_json(BOARD, &request.to_string())
    );
    assert_eq!(
        canvas_changes(BOARD.as_bytes(), request.to_string().as_bytes()),
        canvas_edit(
            BOARD.as_bytes(),
            json!({"id": "a", "x": 40, "y": -2}).to_string().as_bytes()
        )
    );
}

#[test]
fn errors_carry_the_codes_of_mcp() {
    assert_eq!(
        plan(&json!({"ops": [{"op": "move", "ids": ["a"], "dx": 0, "dy": 0}]})),
        (status::OK, Value::Null)
    );
    for (ops, code) in [
        (json!([{"op": "remove", "id": "zz"}]), "node_not_found"),
        (json!([{"op": "disconnect", "id": "zz"}]), "edge_not_found"),
        (
            json!([{"op": "add", "node": {"id": "a", "type": "text", "text": "",
                "x": 0, "y": 0, "width": 1, "height": 1}}]),
            "duplicate_id",
        ),
        (
            json!([{"op": "add", "node": {"id": "n", "type": "file",
                "x": 0, "y": 0, "width": 1, "height": 1}}]),
            "invalid_value",
        ),
        (
            json!([{"op": "move", "ids": ["a"], "dx": 1, "dy": 1}, {"op": "remove", "id": "a"},
            {"op": "edit", "id": "a", "x": 1}]),
            "node_not_found",
        ),
    ] {
        let (status_code, answer) = plan(&json!({ "ops": ops }));
        assert_eq!(status_code, status::OK);
        assert_eq!(answer["error"], code, "{answer}");
        assert!(answer["message"].is_string());
    }
    // A request of another form is refused before planning.
    for request in [
        json!({}),
        json!({"ops": [{"op": "edit", "id": "a", "colour": "1"}]}),
        json!({"ops": [{"op": "spin", "id": "a"}]}),
    ] {
        assert_eq!(
            plan(&request),
            (status::INVALID_REQUEST, json!({"code": "invalid_request"}))
        );
    }
    assert_eq!(
        canvas_changes(&[0xff], b"{\"ops\":[]}"),
        (status::INVALID_UTF8, String::new())
    );
    let (code, answer) = canvas_changes(b"[]", b"{\"ops\":[]}");
    assert_eq!(code, status::OK);
    assert!(answer.contains("not_a_canvas"), "{answer}");
}

#[test]
fn the_c_abi_returns_the_plan_in_the_result_buffer() {
    let request = json!({"ops": [{"op": "edit", "id": "a", "width": 250}]}).to_string();
    // SAFETY: both slices live for the call.
    let code =
        unsafe { pkm_canvas_changes(BOARD.as_ptr(), BOARD.len(), request.as_ptr(), request.len()) };
    // SAFETY: the result buffer belongs to this thread and is not changed
    // before it is copied.
    let result = unsafe { std::slice::from_raw_parts(pkm_result_ptr(), pkm_result_len()) }.to_vec();
    assert_eq!(code, status::OK);
    let answer: Value = serde_json::from_slice(&result).unwrap();
    assert_eq!(
        patched(BOARD, &answer),
        BOARD.replace("\"width\":200", "\"width\":250")
    );
}
