//! Reads an answer while it is written. Claude Code and Codex can report
//! their work as one JSON object on each line; any other program's output is
//! its answer as it stands.

use serde_json::Value;

use crate::Agent;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Plain,
    Claude,
    Codex,
}

impl Kind {
    /// What the agent was told to print, from its own arguments.
    pub fn of(agent: &Agent) -> Self {
        let has = |wanted: &str| agent.args.iter().any(|arg| arg == wanted);
        if has("stream-json") || has("--output-format=stream-json") {
            Self::Claude
        } else if agent.args.first().is_some_and(|arg| arg == "exec") && has("--json") {
            Self::Codex
        } else {
            Self::Plain
        }
    }
}

#[derive(Debug)]
pub struct Reader {
    kind: Kind,
    line: Vec<u8>,
    /// Messages that are complete, and the one being written.
    done: Vec<String>,
    now: String,
    result: Option<String>,
    error: Option<String>,
    limit: usize,
}

/// `text` cut to at most `limit` bytes, between two characters.
fn cut(text: &mut String, limit: usize) {
    if text.len() > limit {
        let mut end = limit;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
}

impl Reader {
    pub fn new(kind: Kind, limit: usize) -> Self {
        Self {
            kind,
            line: Vec::new(),
            done: Vec::new(),
            now: String::new(),
            result: None,
            error: None,
            limit,
        }
    }

    pub fn take(&mut self, bytes: &[u8]) {
        let room = self.limit.saturating_sub(self.line.len());
        if self.kind == Kind::Plain {
            self.line.extend_from_slice(&bytes[..bytes.len().min(room)]);
            return;
        }
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            let room = self.limit.saturating_sub(self.line.len());
            self.line.extend_from_slice(&part[..part.len().min(room)]);
            if part.ends_with(b"\n") {
                self.end_line();
            }
        }
    }

    fn end_line(&mut self) {
        let line = std::mem::take(&mut self.line);
        let Ok(value) = serde_json::from_slice::<Value>(&line) else {
            return;
        };
        match self.kind {
            Kind::Plain => {}
            Kind::Claude => self.claude(&value),
            Kind::Codex => self.codex(&value),
        }
        cut(&mut self.now, self.limit);
        if self.done.len() > 200 {
            self.done.remove(0);
        }
    }

    fn claude(&mut self, value: &Value) {
        // What an agent it started itself says is not its answer.
        if value["parent_tool_use_id"].is_string() {
            return;
        }
        match value["type"].as_str() {
            Some("stream_event") => {
                let event = &value["event"];
                if event["type"] == "message_start" {
                    self.now.clear();
                } else if let Some(text) = event["delta"]["text"].as_str() {
                    self.now.push_str(text);
                }
            }
            Some("assistant") => {
                let text: String = value["message"]["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|part| part["text"].as_str())
                    .collect();
                if !text.trim().is_empty() {
                    self.done.push(text);
                }
                self.now.clear();
            }
            Some("result") => {
                let text = value["result"].as_str().map(str::to_owned);
                if value["is_error"] == true {
                    self.error = Some(text.unwrap_or_default());
                } else {
                    self.result = text;
                }
            }
            _ => {}
        }
    }

    fn codex(&mut self, value: &Value) {
        match value["type"].as_str() {
            Some("item.started" | "item.updated" | "item.completed")
                if value["item"]["type"] == "agent_message" =>
            {
                let text = value["item"]["text"].as_str().unwrap_or_default();
                if value["type"] == "item.completed" {
                    self.now.clear();
                    self.done.push(text.to_owned());
                } else {
                    self.now = text.to_owned();
                }
            }
            Some("turn.failed") => {
                let said = value["error"]["message"].as_str().unwrap_or_default();
                self.error = Some(said.to_owned());
            }
            Some("turn.completed") => self.error = None,
            // One it may get over: `turn.failed` follows when it does not.
            Some("error") => self.error = value["message"].as_str().map(str::to_owned),
            _ => {}
        }
    }

    /// What it wrote so far: everything, because the last part may not be
    /// the one that matters.
    pub fn so_far(&self) -> String {
        if self.kind == Kind::Plain {
            return String::from_utf8_lossy(&self.line).trim().to_owned();
        }
        let mut parts: Vec<&str> = self.done.iter().map(|part| part.trim()).collect();
        parts.push(self.now.trim());
        parts.retain(|part| !part.is_empty());
        parts.join("\n\n")
    }

    /// The answer once the program ended, or what it said went wrong.
    pub fn answer(mut self) -> Result<String, String> {
        if self.kind == Kind::Plain {
            return Ok(self.so_far());
        }
        self.line.push(b'\n');
        self.end_line();
        if let Some(error) = self.error.take() {
            return Err(error.trim().to_owned());
        }
        Ok(self
            .result
            .take()
            .filter(|text| !text.trim().is_empty())
            .or_else(|| self.done.pop())
            .unwrap_or_else(|| self.so_far())
            .trim()
            .to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(kind: Kind, text: &str) -> Reader {
        let mut reader = Reader::new(kind, 1 << 20);
        // Cut anywhere, as a pipe does.
        for part in text.as_bytes().chunks(7) {
            reader.take(part);
        }
        reader
    }

    #[test]
    fn claude_code_is_read_while_it_writes() {
        let started = concat!(
            r#"{"type":"system","subtype":"init"}"#,
            "\n",
            r#"{"type":"stream_event","event":{"type":"message_start"}}"#,
            "\n",
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Loo"}}}"#,
            "\n",
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"king…"}}}"#,
            "\n"
        );
        assert_eq!(read(Kind::Claude, started).so_far(), "Looking…");
        let whole = [
            started,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Looking…"},{"type":"tool_use"}]}}"#,
            "\n",
            r#"{"type":"assistant","parent_tool_use_id":"x","message":{"content":[{"type":"text","text":"inner"}]}}"#,
            "\n",
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"All"}}}"#,
            "\n",
        ]
        .concat();
        assert_eq!(read(Kind::Claude, &whole).so_far(), "Looking…\n\nAll");
        let ended = format!("{whole}{}", r#"{"type":"result","result":"All done."}"#);
        assert_eq!(read(Kind::Claude, &ended).answer().unwrap(), "All done.");
        let failed = r#"{"type":"result","is_error":true,"result":"No credit"}"#;
        assert_eq!(
            read(Kind::Claude, failed).answer().unwrap_err(),
            "No credit"
        );
    }

    #[test]
    fn codex_is_read_message_by_message() {
        let text = concat!(
            r#"{"type":"error","message":"Reconnecting"}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"First."}}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"command_execution","text":"ls"}}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"Second."}}"#,
            "\n",
            r#"{"type":"turn.completed"}"#,
            "\n"
        );
        assert_eq!(read(Kind::Codex, text).so_far(), "First.\n\nSecond.");
        assert_eq!(read(Kind::Codex, text).answer().unwrap(), "Second.");
        let failed = r#"{"type":"turn.failed","error":{"message":"Out of quota"}}"#;
        assert_eq!(
            read(Kind::Codex, failed).answer().unwrap_err(),
            "Out of quota"
        );
    }

    #[test]
    fn an_endless_line_is_cut() {
        let mut reader = Reader::new(Kind::Plain, 10);
        reader.take("žluťoučký kůň".as_bytes());
        assert!(reader.so_far().len() <= 12);
    }
}
