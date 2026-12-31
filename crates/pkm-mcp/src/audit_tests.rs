//! Calls made through the protocol, as a client makes them: what a refusal
//! says, how a long note is read, and the tools that came with the audit.

use super::*;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, ReadHalf, WriteHalf};

/// A client on the other end of an in-memory pipe.
struct Client {
    lines: tokio::io::Lines<BufReader<ReadHalf<DuplexStream>>>,
    write: WriteHalf<DuplexStream>,
    next: u64,
}

impl Client {
    async fn connect(server: Server) -> Self {
        let (near, far) = tokio::io::duplex(1 << 20);
        tokio::spawn(async move {
            let running = server.serve(tokio::io::split(far)).await.unwrap();
            let _ = running.waiting().await;
        });
        let (read, write) = tokio::io::split(near);
        let mut client = Self {
            lines: BufReader::new(read).lines(),
            write,
            next: 0,
        };
        client
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "0"},
                }),
            )
            .await;
        client
            .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
            .await;
        client
    }

    async fn send(&mut self, value: Value) {
        let mut line = value.to_string();
        line.push('\n');
        self.write.write_all(line.as_bytes()).await.unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = self.next;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await;
        loop {
            let line = self.lines.next_line().await.unwrap().expect("a reply");
            let reply: Value = serde_json::from_str(&line).unwrap();
            if reply["id"] == id {
                return reply;
            }
        }
    }

    /// The structured result of a call that worked.
    async fn ok(&mut self, tool: &str, arguments: Value) -> Value {
        let reply = self
            .request("tools/call", json!({"name": tool, "arguments": arguments}))
            .await;
        let result = &reply["result"];
        assert_ne!(result["isError"], true, "{tool}: {reply}");
        result["structuredContent"].clone()
    }

    /// The `error` and `message` of a call that was refused.
    async fn refused(&mut self, tool: &str, arguments: Value) -> Value {
        let reply = self
            .request("tools/call", json!({"name": tool, "arguments": arguments}))
            .await;
        let result = &reply["result"];
        assert_eq!(result["isError"], true, "{tool}: {reply}");
        let value = result["structuredContent"].clone();
        assert!(value["error"].is_string(), "{tool}: {reply}");
        assert!(
            value["message"]
                .as_str()
                .is_some_and(|message| message.len() > 10),
            "{tool} says nothing in words: {reply}"
        );
        value
    }

    /// The code of a refusal whose message holds every one of `names`.
    async fn refused_naming(&mut self, tool: &str, arguments: Value, names: &[&str]) -> String {
        let value = self.refused(tool, arguments).await;
        let message = value["message"].as_str().unwrap();
        for name in names {
            assert!(
                message.contains(name),
                "{tool} does not name {name:?}: {message}"
            );
        }
        value["error"].as_str().unwrap().to_owned()
    }
}

/// A synthetic vault with a batch journal, and a server that may write it.
struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

impl Fixture {
    fn new(files: &[(&str, &str)]) -> Self {
        let fixture = Self {
            root: tempfile::tempdir().unwrap(),
            state: tempfile::tempdir().unwrap(),
        };
        for (path, text) in files {
            fixture.write(path, text);
        }
        fixture
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.root.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(&self, path: &str) -> String {
        std::fs::read_to_string(self.root.path().join(path)).unwrap()
    }

    fn vault(&self) -> Vault {
        Vault::open_with_batch_state(self.root.path(), self.state.path()).unwrap()
    }

    fn server(&self, allow_write: bool) -> Server {
        Server::new(self.vault(), allow_write, None, None)
    }

    async fn client(&self, allow_write: bool) -> Client {
        Client::connect(self.server(allow_write)).await
    }
}

fn revision(text: &str) -> String {
    Note::from_source(text.to_owned()).revision().to_string()
}

const STALE: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[tokio::test]
async fn refusals_say_what_is_wrong_and_name_it() {
    let note = "# Kočka\r\n\r\ntext\r\n\r\n| a | b |\r\n| - | - |\r\n| 1 | 2 |\r\n";
    let fixture = Fixture::new(&[
        ("Notes/A.md", note),
        ("Notes/C.artifact.html", "<!DOCTYPE html>\n<p>chart</p>\n"),
    ]);
    let mut client = fixture.client(true).await;
    let rev = revision(note);

    let code = client
        .refused_naming(
            "read_note",
            json!({"path": "Notes/Missing.md"}),
            &["Notes/Missing.md"],
        )
        .await;
    assert_eq!(code, "note_not_found");

    let code = client
        .refused_naming(
            "read_csv_block",
            json!({"path": "Notes/A.md", "index": 4}),
            &["4", "Notes/A.md"],
        )
        .await;
    assert_eq!(code, "csv_block_not_found");
    for (tool, arguments) in [
        (
            "edit_csv_block",
            json!({"path": "Notes/A.md", "expected_revision": rev, "index": 4,
                   "edit": {"op": "delete_row", "row": 1}}),
        ),
        (
            "convert_csv_block_to_table",
            json!({"path": "Notes/A.md", "expected_revision": rev, "index": 4}),
        ),
    ] {
        let code = client
            .refused_naming(tool, arguments, &["4", "Notes/A.md"])
            .await;
        assert_eq!(code, "csv_block_not_found", "{tool}");
    }

    for (tool, arguments) in [
        (
            "edit_table",
            json!({"path": "Notes/A.md", "expected_revision": rev, "table_index": 7,
                   "op": "delete_row", "row": 1}),
        ),
        (
            "convert_table_to_csv",
            json!({"path": "Notes/A.md", "expected_revision": rev, "table_index": 7}),
        ),
    ] {
        let code = client
            .refused_naming(
                tool,
                arguments,
                &["table_index 7", "Notes/A.md", "1 Markdown table"],
            )
            .await;
        assert_eq!(code, "table_not_found", "{tool}");
    }
    let code = client
        .refused_naming(
            "edit_table",
            json!({"path": "Notes/A.md", "expected_revision": rev, "table_index": 0,
                   "op": "set_cell", "row": 9, "column": 0, "value": "x"}),
            &["Notes/A.md", "row: 9"],
        )
        .await;
    assert_eq!(code, "out_of_range");

    let code = client
        .refused_naming("read_chat", json!({"chat": "nobody"}), &["nobody"])
        .await;
    assert_eq!(code, "chat_not_found");
    let code = client
        .refused_naming(
            "embed_artifact",
            json!({"artifact_path": "Notes/C.artifact.html", "note_path": "Notes/A.md",
                   "heading": "Nowhere", "batch_id": "b1", "expected_revision": rev}),
            &["Nowhere", "Notes/A.md"],
        )
        .await;
    assert_eq!(code, "heading_not_found");
    let code = client
        .refused_naming(
            "extract_section",
            json!({"path": "Notes/A.md", "heading": "Nowhere", "new_path": "Notes/B.md",
                   "dry_run": true}),
            &["Nowhere", "Notes/A.md"],
        )
        .await;
    assert_eq!(code, "heading_not_found");
    // Offered only with sync, so asked for directly.
    let exit = fixture
        .server(true)
        .propose_conflict_exit(Parameters(
            serde_json::from_value(json!({"path": "Notes/A.md", "exit": "maybe"})).unwrap(),
        ))
        .await
        .unwrap()
        .structured_content
        .unwrap();
    assert_eq!(exit["error"], "invalid_exit");
    assert!(exit["message"].as_str().unwrap().contains("maybe"));

    // A bare code from the tool still arrives with words.
    let code = client
        .refused_naming(
            "edit_csv_block",
            json!({"path": "Notes/A.md", "expected_revision": "abc", "index": 0,
                   "edit": {"op": "delete_row", "row": 1}}),
            &["Notes/A.md", "64"],
        )
        .await;
    assert_eq!(code, "invalid_revision");
    let value = client
        .refused(
            "edit_note",
            json!({"path": "Notes/A.md", "expected_revision": STALE,
                   "start_byte": 0, "end_byte": 0, "replacement": "x"}),
        )
        .await;
    assert_eq!(value["error"], "conflict");
    assert_eq!(value["current_revision"], rev.as_str());
    assert!(value["message"].as_str().unwrap().contains("Notes/A.md"));

    // Arguments that do not fit the input name the field.
    let code = client
        .refused_naming(
            "read_note",
            json!({"path": "Notes/A.md", "start_byte": "ten"}),
            &["start_byte"],
        )
        .await;
    assert_eq!(code, "invalid_request");
    let code = client
        .refused_naming("read_note", json!({}), &["path"])
        .await;
    assert_eq!(code, "invalid_request");
    let code = client
        .refused_naming(
            "preview_bulk_change",
            json!({"change": {"action": "nonsense"}}),
            &["change", "nonsense"],
        )
        .await;
    assert_eq!(code, "invalid_request");
    let code = client
        .refused_naming(
            "restore_kit",
            json!({"words": "x", "passphrase_file": "/no/such/file"}),
            &["passphrase_file"],
        )
        .await;
    assert_eq!(code, "passphrase_file_unreadable");

    assert_eq!(fixture.read("Notes/A.md"), note, "a refusal writes nothing");
}

#[tokio::test]
async fn a_refusal_never_carries_the_vaults_place_on_this_machine() {
    let fixture = Fixture::new(&[("Notes/A.md", "a\n")]);
    let mut client = fixture.client(true).await;
    let outside = fixture.root.path().join("Notes/A.md");
    let outside = outside.to_str().unwrap();
    for (tool, arguments) in [
        ("read_note", json!({"path": outside})),
        ("list_notes", json!({"folder": outside})),
        ("read_csv_block", json!({"path": outside, "index": 0})),
    ] {
        let value = client.refused(tool, arguments).await;
        let message = value["message"].as_str().unwrap();
        assert!(
            !message.contains(fixture.root.path().to_str().unwrap()),
            "{tool}: {message}"
        );
    }
}

#[tokio::test]
async fn a_long_note_is_read_in_parts() {
    let line = "Žluťoučký kůň úpěl ďábelské ódy.\r\n";
    let long = "é".repeat(400);
    let note = format!(
        "\u{feff}# Long\r\n{}{long}\r\n{}",
        line.repeat(20),
        line.repeat(20)
    );
    let fixture = Fixture::new(&[("Notes/Long.md", &note), ("Notes/Short.md", "short\n")]);
    let mut client = fixture.client(false).await;

    let whole = client
        .ok("read_note", json!({"path": "Notes/Short.md"}))
        .await;
    assert_eq!(whole["source"], "short\n");
    assert!(whole.get("truncated").is_none() && whole.get("range").is_none());

    let mut text = String::new();
    let mut start = 0;
    for _ in 0..100 {
        let mut arguments = json!({"path": "Notes/Long.md", "max_bytes": 101});
        if start > 0 {
            arguments["start_byte"] = start.into();
        }
        let part = client.ok("read_note", arguments).await;
        assert!(part.get("source").is_none(), "a part is not the source");
        assert_eq!(part["revision"], revision(&note).as_str());
        assert_eq!(part["total_bytes"], note.len());
        let range = &part["range"];
        assert_eq!(range["start_byte"], start);
        let piece = range["text"].as_str().unwrap();
        assert!(piece.len() <= 101 && !piece.is_empty());
        text.push_str(piece);
        match part["next_start_byte"].as_u64() {
            Some(next) => {
                assert!(
                    part["read_on"]
                        .as_str()
                        .unwrap()
                        .contains(&format!("start_byte {next}"))
                );
                assert_eq!(part["truncated"], true);
                start = next as usize;
            }
            None => {
                assert_eq!(part["truncated"], false);
                break;
            }
        }
    }
    assert_eq!(text, note, "the parts are the note");

    // A range that fits comes as its lines; one that does not starts there.
    let at = note.find("kůň").unwrap();
    let part = client
        .ok(
            "read_note",
            json!({"path": "Notes/Long.md", "start_byte": at, "end_byte": at + 1}),
        )
        .await;
    assert_eq!(part["range"]["text"], line);
    assert_eq!(part["truncated"], false);
    let inside = note.find(&long).unwrap() + 601;
    let part = client
        .ok(
            "read_note",
            json!({"path": "Notes/Long.md", "start_byte": inside, "end_byte": inside + 2,
                   "max_bytes": 16}),
        )
        .await;
    let from = part["range"]["start_byte"].as_u64().unwrap() as usize;
    assert!(from <= inside && inside < part["range"]["end_byte"].as_u64().unwrap() as usize);

    // Without max_bytes a huge note is still limited.
    let huge = "x\n".repeat(100_000);
    fixture.write("Notes/Huge.md", &huge);
    let part = client
        .ok("read_note", json!({"path": "Notes/Huge.md"}))
        .await;
    assert_eq!(part["next_start_byte"], 65536);
    assert!(part.get("source").is_none());
}

#[tokio::test]
async fn preview_batch_says_the_folder_is_missing() {
    let note = "a\r\n";
    let fixture = Fixture::new(&[("Notes/A.md", note)]);
    let mut client = fixture.client(true).await;
    let create = json!({"batch_id": "c1", "items": [{"item_id": "n", "path": "Gone/Deep/B.md",
        "operation": {"kind": "create", "source": "b\n"}}]});
    for (tool, arguments) in [
        ("preview_batch", create.clone()),
        ("apply_batch", create),
        (
            "preview_batch",
            json!({"batch_id": "m1", "items": [{"item_id": "m", "path": "Notes/A.md",
                "operation": {"kind": "move", "expected_revision": revision(note),
                              "new_path": "Gone/Deep/A.md"}}]}),
        ),
    ] {
        let value = client.ok(tool, arguments).await;
        let item = &value["items"][0];
        assert_eq!(item["status"], "rejected", "{tool}: {value}");
        assert_eq!(item["reason"], "folder_not_found", "{tool}: {value}");
        assert_eq!(item["related_path"], "Gone/Deep", "{tool}: {value}");
        assert!(
            item["message"]
                .as_str()
                .unwrap()
                .contains("folder Gone/Deep does not exist"),
            "{value}"
        );
    }
    assert!(!fixture.root.path().join("Gone").exists());
    assert_eq!(fixture.read("Notes/A.md"), note);
}

#[tokio::test]
async fn a_dry_run_refuses_an_unknown_property_kind() {
    let fixture = Fixture::new(&[("Notes/A.md", "---\nmass: 3\n---\n")]);
    let mut client = fixture.client(true).await;
    for dry_run in [true, false] {
        let value = client
            .refused(
                "set_property_type",
                json!({"property": "mass", "kind": "weight", "dry_run": dry_run}),
            )
            .await;
        assert_eq!(value["error"], "invalid_type", "dry_run {dry_run}");
        assert!(value["message"].as_str().unwrap().contains("weight"));
    }
    let preview = client
        .ok(
            "set_property_type",
            json!({"property": "mass", "kind": "number", "dry_run": true}),
        )
        .await;
    assert_eq!(preview["dry_run"], true);
    assert!(!fixture.root.path().join(".obsidian/types.json").exists());
}

#[tokio::test]
async fn versions_of_an_unknown_note_are_an_error() {
    let fixture = Fixture::new(&[("Notes/A.md", "a\n")]);
    let mut client = fixture.client(false).await;
    let listed = client
        .ok("list_versions", json!({"path": "Notes/A.md"}))
        .await;
    assert_eq!(listed["versions"], json!([]));
    let code = client
        .refused_naming(
            "list_versions",
            json!({"path": "Notes/Nope.md"}),
            &["Notes/Nope.md"],
        )
        .await;
    assert_eq!(code, "note_not_found");
}

#[tokio::test]
async fn a_tool_that_only_prepares_says_so_in_its_first_sentence() {
    let fixture = Fixture::new(&[]);
    let mut client = fixture.client(true).await;
    let listed = client.request("tools/list", json!({})).await;
    let tools = listed["result"]["tools"].as_array().unwrap();
    let mut seen = 0;
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        // Offered only to a client that changes nothing by it, and named as
        // a change or a preview of one.
        let prepares = tool["annotations"]["readOnlyHint"] == true
            && (name.starts_with("preview_")
                || name.starts_with("suggest_")
                || name.starts_with("propose_")
                || name.ends_with("_home_card")
                || name.ends_with("_artifact") && !name.starts_with("read_"));
        if !prepares {
            continue;
        }
        seen += 1;
        let description = tool["description"].as_str().unwrap();
        let first = description.split(". ").next().unwrap();
        assert!(
            ["without writing", "without applying", "writes nothing"]
                .iter()
                .any(|words| first.contains(words)),
            "{name}: {first}"
        );
    }
    assert!(seen >= 12, "{seen} preparing tools");
}

#[tokio::test]
async fn create_canvas_writes_cards_and_connections_once() {
    let fixture = Fixture::new(&[("Boards/Old.canvas", "{}\n")]);
    let mut client = fixture.client(true).await;
    let arguments = json!({
        "path": "Boards/Plant.canvas",
        "nodes": [
            {"id": "a", "type": "text", "text": "Čerpadlo", "x": 0, "y": 0,
             "width": 200, "height": 60},
            {"id": "b", "type": "file", "file": "Pump.md", "x": 300, "y": 0,
             "width": 200, "height": 60},
        ],
        "edges": [{"id": "e", "fromNode": "a", "toNode": "b", "label": "feeds"}],
    });
    let made = client.ok("create_canvas", arguments.clone()).await;
    assert_eq!(made["path"], "Boards/Plant.canvas");
    let written = fixture.read("Boards/Plant.canvas");
    assert_eq!(made["revision"], revision(&written).as_str());
    let canvas: Value = serde_json::from_str(&written).unwrap();
    assert_eq!(canvas["nodes"][0]["text"], "Čerpadlo");
    assert_eq!(canvas["edges"][0]["label"], "feeds");

    let code = client
        .refused_naming("create_canvas", arguments, &["Boards/Plant.canvas"])
        .await;
    assert_eq!(code, "exists");
    assert_eq!(fixture.read("Boards/Plant.canvas"), written);
    for (arguments, code, name) in [
        (
            json!({"path": "Boards/plant.canvas"}),
            "case_collision",
            "Plant.canvas",
        ),
        (
            json!({"path": "Gone/New.canvas"}),
            "folder_not_found",
            "Gone",
        ),
        (
            json!({"path": "Boards/New.md"}),
            "not_a_canvas",
            "Boards/New.md",
        ),
        (
            json!({"path": "Boards/New.canvas",
                   "edges": [{"id": "e", "fromNode": "a", "toNode": "b"}]}),
            "node_not_found",
            "a",
        ),
    ] {
        assert_eq!(
            client
                .refused_naming("create_canvas", arguments, &[name])
                .await,
            code
        );
    }
    assert!(!fixture.root.path().join("Gone").exists());
    assert!(!fixture.root.path().join("Boards/New.canvas").exists());
    assert_eq!(fixture.read("Boards/Old.canvas"), "{}\n");

    let mut reader = fixture.client(false).await;
    let reply = reader
        .request(
            "tools/call",
            json!({"name": "create_canvas", "arguments": {"path": "x.canvas"}}),
        )
        .await;
    assert!(reply["error"].is_object(), "not offered read-only: {reply}");
}

#[tokio::test]
async fn move_note_renames_and_rewrites_links_only() {
    let note = "\u{feff}# Pump\r\n\r\nČerpadlo.\r\n";
    let linking = "\u{feff}Viz [[Pump|čerpadlo]] a [[Pump#Pump]].\r\n\r\nkonec";
    let fixture = Fixture::new(&[
        ("Notes/Pump.md", note),
        ("Notes/Log.md", linking),
        ("Notes/Taken.md", "taken\n"),
        ("Archive/Keep.md", "keep\n"),
    ]);
    let mut client = fixture.client(true).await;
    let arguments = json!({"path": "Notes/Pump.md", "new_path": "Archive/Pump P1.md",
        "expected_revision": revision(note), "batch_id": "rename-1"});

    let mut dry = arguments.clone();
    dry["dry_run"] = true.into();
    let planned = client.ok("move_note", dry).await;
    assert_eq!(planned["links"].as_array().unwrap().len(), 2);
    assert_eq!(fixture.read("Notes/Log.md"), linking);

    for (new_path, rev, code, name) in [
        ("Notes/Taken.md", revision(note), "exists", "Notes/Taken.md"),
        ("Gone/Pump.md", revision(note), "folder_not_found", "Gone"),
        (
            "Archive/Pump.md",
            STALE.to_owned(),
            "conflict",
            "Notes/Pump.md",
        ),
        ("Archive/Pump.txt", revision(note), "not_a_note", "Pump.txt"),
    ] {
        let arguments = json!({"path": "Notes/Pump.md", "new_path": new_path,
            "expected_revision": rev});
        assert_eq!(
            client.refused_naming("move_note", arguments, &[name]).await,
            code
        );
    }
    assert_eq!(fixture.read("Notes/Pump.md"), note);
    assert_eq!(fixture.read("Notes/Log.md"), linking);
    assert_eq!(fixture.read("Notes/Taken.md"), "taken\n");

    let moved = client.ok("move_note", arguments.clone()).await;
    assert_eq!(moved["path"], "Archive/Pump P1.md");
    assert_eq!(moved["links_updated_in"], json!(["Notes/Log.md"]));
    assert_eq!(fixture.read("Archive/Pump P1.md"), note);
    assert!(!fixture.root.path().join("Notes/Pump.md").exists());
    let rewritten = fixture.read("Notes/Log.md");
    assert_eq!(rewritten, linking.replace("[[Pump", "[[Pump P1"));

    // The same request again answers with the first outcome.
    let again = client.ok("move_note", arguments).await;
    assert_eq!(again["path"], "Archive/Pump P1.md");
    assert_eq!(again["revision"], moved["revision"]);

    let mut reader = fixture.client(false).await;
    let code = reader
        .refused_naming(
            "move_note",
            json!({"path": "Archive/Pump P1.md", "new_path": "Notes/Pump.md",
                   "expected_revision": revision(note)}),
            &["--allow-write"],
        )
        .await;
    assert_eq!(code, "read_only");
}

#[tokio::test]
async fn a_new_base_or_canvas_takes_no_link_from_an_older_one() {
    let fixture = Fixture::new(&[
        ("Jobs/Board.base", "views: []\n"),
        ("Jobs/Board.canvas", "{}\n"),
        ("Links.md", "[[Board.base]] ![[Board.canvas]]\n"),
    ]);
    let mut client = fixture.client(true).await;
    client
        .ok("create_base", json!({"path": "Board.base"}))
        .await;
    client
        .ok("create_canvas", json!({"path": "Board.canvas"}))
        .await;
    assert_eq!(
        fixture.read("Links.md"),
        "[[Jobs/Board.base]] ![[Jobs/Board.canvas]]\n"
    );
}

#[tokio::test]
async fn create_base_and_edit_base_keep_every_other_byte() {
    let fixture = Fixture::new(&[
        ("Notes/A.md", "---\nstatus: open\n---\n"),
        ("Views/Keep.md", "x\n"),
    ]);
    let mut client = fixture.client(true).await;
    let made = client
        .ok(
            "create_base",
            json!({"path": "Views/Work.base",
                   "view": {"name": "Práce", "order": ["file.name", "status"]}}),
        )
        .await;
    assert_eq!(made["path"], "Views/Work.base");
    assert_eq!(made["source"], fixture.read("Views/Work.base").as_str());
    let rows = client
        .ok("query_base", json!({"base": "Views/Work.base"}))
        .await;
    assert!(rows.to_string().contains("Notes/A.md"), "{rows}");
    let code = client
        .refused_naming(
            "create_base",
            json!({"path": "Views/Work.base"}),
            &["Views/Work.base"],
        )
        .await;
    assert_eq!(code, "exists");
    for (arguments, name) in [
        (
            json!({"path": "Views/B.base", "view": {"colour": 1}}),
            "colour",
        ),
        (
            json!({"path": "Views/B.base", "source": "views: [\n"}),
            "Views/B.base",
        ),
        (json!({"path": "Views/B.md"}), "Views/B.md"),
    ] {
        client
            .refused_naming("create_base", arguments, &[name])
            .await;
    }
    assert!(!fixture.root.path().join("Views/B.base").exists());

    // A hand-written base: comments, BOM and CRLF stay.
    let mine = "\u{feff}# Můj přehled\r\ncustom: 1\r\nviews:\r\n  - type: table\r\n    name: Tabulka # první\r\n    order:\r\n      - file.name\r\n";
    fixture.write("Views/Mine.base", mine);
    let rev = revision(mine);
    let edits = json!([{"view": 0, "limit": 5}]);
    let preview = client
        .ok(
            "edit_base",
            json!({"path": "Views/Mine.base", "expected_revision": rev, "edits": edits,
                   "dry_run": true}),
        )
        .await;
    assert_eq!(preview["changed"], true);
    assert_eq!(fixture.read("Views/Mine.base"), mine);
    for (arguments, code, name) in [
        (
            json!({"path": "Views/Mine.base", "expected_revision": STALE, "edits": edits}),
            "conflict",
            "Views/Mine.base",
        ),
        (
            json!({"path": "Views/Mine.base", "expected_revision": rev,
                   "edits": [{"view": 0, "limit": 5}, {"view": 9, "limit": 1}]}),
            "invalid_base",
            "edits[1]",
        ),
        (
            json!({"path": "Views/Mine.base", "expected_revision": rev,
                   "edits": [{"vieww": 0}]}),
            "invalid_base",
            "vieww",
        ),
    ] {
        assert_eq!(
            client.refused_naming("edit_base", arguments, &[name]).await,
            code
        );
        assert_eq!(fixture.read("Views/Mine.base"), mine);
    }
    let done = client
        .ok(
            "edit_base",
            json!({"path": "Views/Mine.base", "expected_revision": rev, "edits": edits}),
        )
        .await;
    let after = fixture.read("Views/Mine.base");
    assert_eq!(done["revision"], revision(&after).as_str());
    assert!(after.contains("limit: 5"), "{after:?}");
    assert_eq!(after.replace("    limit: 5\r\n", ""), mine);
}

#[tokio::test]
async fn find_broken_links_lists_only_links_that_lead_nowhere() {
    let note = "\u{feff}# Kniha\r\n[[Here]] ![[pic.png]] [ok](sub/There.md) [[#Kniha]]\r\n[[Pryč]] and ![[gone.pdf]]\r\n[web](https://example.com/x.md) `[[in code]]`\r\n";
    let board = "{\"nodes\":[{\"id\":\"a\",\"type\":\"file\",\"file\":\"Notes/Here.md\",\"x\":0,\"y\":0,\"width\":1,\"height\":1},{\"id\":\"b\",\"type\":\"file\",\"file\":\"Notes/Old.md\",\"x\":0,\"y\":0,\"width\":1,\"height\":1}],\"edges\":[]}";
    let fixture = Fixture::new(&[
        ("Notes/A.md", note),
        ("Notes/Here.md", "here\n"),
        ("Notes/sub/There.md", "there\n"),
        ("Notes/pic.png", "png"),
        ("Boards/B.canvas", board),
    ]);
    let mut client = fixture.client(false).await;
    let found = client.ok("find_broken_links", json!({})).await;
    assert_eq!(found["total"], 3, "{found}");
    let targets: Vec<&str> = found["links"]
        .as_array()
        .unwrap()
        .iter()
        .map(|link| link["target"].as_str().unwrap())
        .collect();
    assert_eq!(targets, ["Notes/Old.md", "Pryč", "gone.pdf"]);
    assert_eq!(found["links"][1]["line"], 3);
    assert_eq!(found["links"][1]["link"], "[[Pryč]]");
    assert!(found["next_cursor"].is_null());

    let mut cursor = Value::Null;
    let mut paged = Vec::new();
    loop {
        let mut arguments = json!({"limit": 1});
        if !cursor.is_null() {
            arguments["cursor"] = cursor.clone();
        }
        let page = client.ok("find_broken_links", arguments).await;
        assert_eq!(page["total"], 3);
        paged.extend(page["links"].as_array().unwrap().clone());
        cursor = page["next_cursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    assert_eq!(
        paged.as_slice(),
        found["links"].as_array().unwrap().as_slice()
    );

    let folder = client
        .ok("find_broken_links", json!({"folder": "Boards"}))
        .await;
    assert_eq!(folder["total"], 1);
    for (arguments, code, name) in [
        (json!({"folder": "Nowhere"}), "folder_not_found", "Nowhere"),
        (json!({"cursor": "x"}), "invalid_cursor", "cursor"),
    ] {
        assert_eq!(
            client
                .refused_naming("find_broken_links", arguments, &[name])
                .await,
            code
        );
    }

    let mut vault = fixture.vault();
    vault
        .set_scopes(Some(FolderScope::new(&["Boards"]).unwrap()), None)
        .unwrap();
    let mut scoped = Client::connect(Server::new(vault, false, None, None)).await;
    let code = scoped
        .refused_naming("find_broken_links", json!({"folder": "Notes"}), &["Notes"])
        .await;
    assert_eq!(code, "out_of_scope");
}

#[tokio::test]
async fn move_done_tasks_moves_only_finished_work() {
    let note = "\u{feff}# Týden\r\n\r\n- [x] Koupit mazivo #task\r\n  - poznámka\r\n- [ ] Naplánovat #task\r\n- [x] nákup bez filtru\r\n";
    let archive = "# Hotovo\r\n\r\n- [x] staré #task";
    let fixture = Fixture::new(&[("Notes/Week.md", note), ("Notes/Done.md", archive)]);
    let mut client = fixture.client(true).await;
    let arguments = json!({"path": "Notes/Week.md", "archive_path": "Notes/Done.md",
        "expected_revision": revision(note)});

    let mut dry = arguments.clone();
    dry["dry_run"] = true.into();
    let planned = client.ok("move_done_tasks", dry).await;
    assert_eq!(planned["moved"], 1);
    assert_eq!(
        planned["text"],
        "- [x] Koupit mazivo #task\r\n  - poznámka\r\n"
    );
    assert_eq!(fixture.read("Notes/Week.md"), note);

    for (change, code, name) in [
        (
            json!({"expected_revision": STALE}),
            "conflict",
            "Notes/Week.md",
        ),
        (
            json!({"expected_archive_revision": STALE}),
            "conflict",
            "Notes/Done.md",
        ),
        (
            json!({"archive_path": "Notes/week.md"}),
            "invalid_request",
            "same note",
        ),
        (
            json!({"archive_path": "Notes/Done.txt"}),
            "not_a_note",
            "Done.txt",
        ),
    ] {
        let mut bad = arguments.clone();
        for (key, value) in change.as_object().unwrap() {
            bad[key] = value.clone();
        }
        assert_eq!(
            client.refused_naming("move_done_tasks", bad, &[name]).await,
            code
        );
        assert_eq!(fixture.read("Notes/Week.md"), note);
        assert_eq!(fixture.read("Notes/Done.md"), archive);
    }

    let done = client.ok("move_done_tasks", arguments).await;
    assert_eq!(done["changed"], true);
    let week = "\u{feff}# Týden\r\n\r\n- [ ] Naplánovat #task\r\n- [x] nákup bez filtru\r\n";
    assert_eq!(fixture.read("Notes/Week.md"), week);
    assert_eq!(
        fixture.read("Notes/Done.md"),
        format!("{archive}\r\n- [x] Koupit mazivo #task\r\n  - poznámka\r\n")
    );
    assert_eq!(done["revision"], revision(week).as_str());

    // A missing archive is made; nothing done leaves both as they are.
    let other = "- [x] a #task\n";
    fixture.write("Notes/Other.md", other);
    let made = client
        .ok(
            "move_done_tasks",
            json!({"path": "Notes/Other.md", "archive_path": "Archive/2026/Splněno.md",
                   "expected_revision": revision(other)}),
        )
        .await;
    assert_eq!(made["archive_created"], true);
    assert_eq!(fixture.read("Archive/2026/Splněno.md"), other);
    assert_eq!(fixture.read("Notes/Other.md"), "");
    let nothing = client
        .ok(
            "move_done_tasks",
            json!({"path": "Notes/Week.md", "archive_path": "Notes/Done.md",
                   "expected_revision": revision(week)}),
        )
        .await;
    assert_eq!(nothing["changed"], false);
    assert_eq!(nothing["moved"], 0);

    // An archive outside the write scope: nothing is copied or removed.
    fixture.write("Notes/Third.md", other);
    let mut vault = fixture.vault();
    vault
        .set_scopes(None, Some(FolderScope::new(&["Notes"]).unwrap()))
        .unwrap();
    let mut scoped = Client::connect(Server::new(vault, true, None, None)).await;
    let code = scoped
        .refused_naming(
            "move_done_tasks",
            json!({"path": "Notes/Third.md", "archive_path": "Archive/2026/Splněno.md",
                   "expected_revision": revision(other)}),
            &["Archive/2026/Splněno.md"],
        )
        .await;
    assert_eq!(code, "out_of_scope");
    assert_eq!(fixture.read("Notes/Third.md"), other);
    assert_eq!(fixture.read("Archive/2026/Splněno.md"), other);
}

#[tokio::test]
async fn move_task_moves_one_task_or_writes_nothing() {
    let note = "\u{feff}# Týden\r\n\r\n- [ ] Brousit #task\r\n  - papír\r\n- [ ] Lak #task\r\n\r\n## Potom\r\n";
    let house = "# Dům\r\n\r\n## Práce\r\n\r\n## Konec\r\n";
    let fixture = Fixture::new(&[
        ("Notes/Week.md", note),
        ("Notes/House.md", house),
        ("Other/House.md", house),
    ]);
    let arguments = json!({"path": "Notes/Week.md", "line": 3, "target_path": "Notes/House.md",
        "heading": "Práce", "expected_revision": revision(note)});
    let with = |change: Value| {
        let mut all = arguments.clone();
        for (key, value) in change.as_object().unwrap() {
            all[key] = value.clone();
        }
        all
    };
    let untouched = || {
        assert_eq!(fixture.read("Notes/Week.md"), note);
        assert_eq!(fixture.read("Notes/House.md"), house);
        assert_eq!(fixture.read("Other/House.md"), house);
    };

    // A read-only server plans and does not write.
    let mut reader = fixture.client(false).await;
    let code = reader.refused("move_task", arguments.clone()).await["error"].clone();
    assert_eq!(code, "read_only");
    let planned = reader.ok("move_task", with(json!({"dry_run": true}))).await;
    assert_eq!(planned["text"], "- [ ] Brousit #task\r\n  - papír\r\n");
    assert_eq!(planned["changed"], false);
    untouched();

    let mut client = fixture.client(true).await;
    for (change, code, name) in [
        (
            json!({"expected_revision": STALE}),
            "conflict",
            "Notes/Week.md",
        ),
        (
            json!({"expected_target_revision": STALE}),
            "conflict",
            "Notes/House.md",
        ),
        (
            json!({"target_path": "Notes/Nikde.md"}),
            "note_not_found",
            "Notes/Nikde.md",
        ),
        (json!({"heading": "Nic"}), "heading_not_found", "Nic"),
        (json!({"line": 1}), "invalid_task_text", "list_tasks"),
    ] {
        assert_eq!(
            client
                .refused_naming("move_task", with(change), &[name])
                .await,
            code
        );
        untouched();
    }

    // Either note outside the write scope: nothing is copied or removed.
    for (folder, target) in [("Notes", "Other/House.md"), ("Other", "Other/House.md")] {
        let mut vault = fixture.vault();
        vault
            .set_scopes(None, Some(FolderScope::new(&[folder]).unwrap()))
            .unwrap();
        let mut scoped = Client::connect(Server::new(vault, true, None, None)).await;
        let code = scoped
            .refused_naming("move_task", with(json!({"target_path": target})), &[target])
            .await;
        assert_eq!(code, "out_of_scope", "{folder}");
        untouched();
    }

    let done = client.ok("move_task", arguments.clone()).await;
    assert_eq!(done["changed"], true);
    assert_eq!(done["line"], 4);
    let week = "\u{feff}# Týden\r\n\r\n- [ ] Lak #task\r\n\r\n## Potom\r\n";
    let filled = "# Dům\r\n\r\n## Práce\r\n- [ ] Brousit #task\r\n  - papír\r\n\r\n## Konec\r\n";
    assert_eq!(fixture.read("Notes/Week.md"), week);
    assert_eq!(fixture.read("Notes/House.md"), filled);
    assert_eq!(done["revision"], revision(week).as_str());
    assert_eq!(done["target_revision"], revision(filled).as_str());

    // Inside one note.
    let done = client
        .ok(
            "move_task",
            json!({"path": "Notes/Week.md", "line": 3, "heading": "Potom",
                   "expected_revision": revision(week)}),
        )
        .await;
    let week = "\u{feff}# Týden\r\n\r\n\r\n## Potom\r\n- [ ] Lak #task\r\n";
    assert_eq!(fixture.read("Notes/Week.md"), week);
    assert_eq!(done["revision"], revision(week).as_str());
}

#[tokio::test]
async fn search_by_date_uses_the_property_then_the_daily_note_then_the_name() {
    let fixture = Fixture::new(&[
        (
            "Meetings/Kickoff.md",
            "---\r\nDate: 2026-03-05T10:00:00\r\n---\r\n",
        ),
        (
            "Meetings/2026-03-01 wrong name.md",
            "---\ndate: 2026-03-07\n---\n",
        ),
        ("Daily/2026-03-06.md", "day\n"),
        ("Notes/Report 2026-03-08 v2.md", "r\n"),
        ("Notes/Invoice 12026-03-081.md", "no\n"),
        ("Notes/Feb.md", "---\ndate: 2026-02-30\n---\n"),
        ("Notes/Seen.md", "---\nseen: 2026-03-05\n---\n"),
    ]);
    let mut client = fixture.client(false).await;
    let found = client
        .ok(
            "search_by_date",
            json!({"from": "2026-03-05", "to": "2026-03-08"}),
        )
        .await;
    let notes: Vec<(&str, &str, &str)> = found["notes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|note| {
            (
                note["date"].as_str().unwrap(),
                note["path"].as_str().unwrap(),
                note["date_from"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        notes,
        [
            ("2026-03-05", "Meetings/Kickoff.md", "property"),
            ("2026-03-06", "Daily/2026-03-06.md", "daily_note"),
            (
                "2026-03-07",
                "Meetings/2026-03-01 wrong name.md",
                "property"
            ),
            ("2026-03-08", "Notes/Report 2026-03-08 v2.md", "file_name"),
        ]
    );
    assert_eq!(found["total"], 4);

    let first = client
        .ok("search_by_date", json!({"from": "2026-03-01", "limit": 3}))
        .await;
    let second = client
        .ok(
            "search_by_date",
            json!({"from": "2026-03-01", "limit": 3, "cursor": first["next_cursor"]}),
        )
        .await;
    assert_eq!(second["notes"].as_array().unwrap().len(), 1);
    assert_eq!(second["notes"][0]["date"], "2026-03-08");
    assert!(second["next_cursor"].is_null());

    let named = client
        .ok(
            "search_by_date",
            json!({"from": "2026-03-05", "to": "2026-03-05", "property": "seen",
                   "folder": "Notes"}),
        )
        .await;
    assert_eq!(named["notes"][0]["path"], "Notes/Seen.md");

    for (arguments, code, name) in [
        (json!({}), "invalid_request", "from"),
        (json!({"from": "March"}), "invalid_date", "March"),
        (
            json!({"from": "2026-03-09", "to": "2026-03-01"}),
            "invalid_request",
            "2026-03-09",
        ),
        (
            json!({"from": "2026-03-01", "folder": "Nope"}),
            "folder_not_found",
            "Nope",
        ),
    ] {
        assert_eq!(
            client
                .refused_naming("search_by_date", arguments, &[name])
                .await,
            code
        );
    }
}

#[tokio::test]
async fn the_new_tools_stay_out_of_hidden_folders() {
    let note = "- [x] a #task\n";
    let base = "views:\n  - type: table\n    name: T\n";
    let fixture = Fixture::new(&[
        ("Notes/A.md", note),
        (".obsidian/S.md", note),
        (".obsidian/B.base", base),
    ]);
    let mut client = fixture.client(true).await;
    for (tool, arguments) in [
        ("find_broken_links", json!({"folder": ".obsidian"})),
        ("query_base", json!({"base": ".obsidian/B.base"})),
        ("query_base", json!({"base": ".obsidian\\B.base"})),
        ("query_base", json!({"base": "Notes/.B.base"})),
        ("read_note", json!({"path": ".obsidian/B.base"})),
        (
            "search_by_date",
            json!({"from": "2026-01-01", "folder": ".obsidian"}),
        ),
        (
            "create_canvas",
            json!({"path": ".obsidian/C.canvas", "nodes": []}),
        ),
        (
            "create_base",
            json!({"path": ".obsidian/C.base", "source": base}),
        ),
        (
            "edit_base",
            json!({"path": ".obsidian/B.base", "expected_revision": revision(base),
                   "edits": [{"name": "U"}], "dry_run": true}),
        ),
        (
            "move_note",
            json!({"path": "Notes/A.md", "new_path": ".obsidian/A.md",
                   "expected_revision": revision(note)}),
        ),
        (
            "move_note",
            json!({"path": ".obsidian/S.md", "new_path": "Notes/S.md",
                   "expected_revision": revision(note), "dry_run": true}),
        ),
        (
            "move_done_tasks",
            json!({"path": "Notes/A.md", "archive_path": ".obsidian/Done.md",
                   "expected_revision": revision(note)}),
        ),
        (
            "move_done_tasks",
            json!({"path": ".obsidian/S.md", "archive_path": "Notes/Done.md",
                   "expected_revision": revision(note), "dry_run": true}),
        ),
        (
            "move_task",
            json!({"path": "Notes/A.md", "line": 1, "target_path": ".obsidian/S.md",
                   "expected_revision": revision(note)}),
        ),
        (
            "move_task",
            json!({"path": ".obsidian/S.md", "line": 1, "target_path": "Notes/A.md",
                   "expected_revision": revision(note), "dry_run": true}),
        ),
    ] {
        let code = client.refused(tool, arguments.clone()).await["error"].clone();
        let expected = if tool == "create_base" {
            "invalid_base"
        } else {
            "invalid_note_path"
        };
        assert_eq!(code, expected, "{tool} {arguments}");
    }
    assert_eq!(fixture.read("Notes/A.md"), note);
    assert_eq!(fixture.read(".obsidian/S.md"), note);
    assert_eq!(fixture.read(".obsidian/B.base"), base);
    for made in [
        ".obsidian/C.canvas",
        ".obsidian/C.base",
        ".obsidian/A.md",
        ".obsidian/Done.md",
        "Notes/S.md",
        "Notes/Done.md",
    ] {
        assert!(!fixture.root.path().join(made).exists(), "{made}");
    }
}

#[tokio::test]
async fn an_agent_is_told_the_rules_for_every_ai_and_adds_one() {
    let told = |vault: Vault, write: bool| Server::new(vault, write, None, None).instructions();
    let root = tempfile::tempdir().unwrap();
    let open = || Vault::open(root.path()).unwrap();
    assert!(!told(open(), true).contains("<rules>"));
    let mut client = Client::connect(Server::new(open(), true, None, None)).await;
    let added = client
        .ok("add_agent_rule", json!({"rule": "Name meetings by date"}))
        .await;
    assert_eq!(added["added"], true, "{added}");
    let again = client
        .ok("add_agent_rule", json!({"rule": "name meetings by date"}))
        .await;
    assert_eq!(again["added"], false, "{again}");
    assert!(told(open(), true).contains("- Name meetings by date\n</rules>"));
    // A reader knows the rules and cannot add one; a client of one folder knows nothing of them.
    let reader = Server::new(open(), false, None, None);
    assert!(reader.instructions().contains("Name meetings by date"));
    assert!(!reader.tool_router.has_route("add_agent_rule"));
    std::fs::create_dir(root.path().join("Work")).unwrap();
    let mut scoped = open();
    let work = || Some(pkm_vault_fs::FolderScope::new(&["Work"]).unwrap());
    scoped.set_scopes(work(), work()).unwrap();
    assert!(!told(scoped, true).contains("<rules>"));
}
