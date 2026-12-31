//! How the disk index writes numbers and texts: lengths first, small numbers
//! in one byte. Every row carries a checksum over its key and its bytes, so a
//! damaged file is noticed instead of believed.

use pkm_retrieval::metadata::{Link, LinkKind, Task};
use serde_json::{Map, Number, Value};

/// Writes one row.
#[derive(Default)]
pub(super) struct Out(pub(super) Vec<u8>);

impl Out {
    pub(super) fn num(&mut self, mut number: u64) {
        while number >= 0x80 {
            self.0.push(number as u8 | 0x80);
            number >>= 7;
        }
        self.0.push(number as u8);
    }

    pub(super) fn text(&mut self, text: &str) {
        self.num(text.len() as u64);
        self.0.extend_from_slice(text.as_bytes());
    }

    /// None and an empty text differ.
    pub(super) fn maybe(&mut self, text: Option<&str>) {
        match text {
            None => self.num(0),
            Some(text) => {
                self.num(text.len() as u64 + 1);
                self.0.extend_from_slice(text.as_bytes());
            }
        }
    }

    fn texts(&mut self, texts: &[String]) {
        self.num(texts.len() as u64);
        for text in texts {
            self.text(text);
        }
    }

    fn value(&mut self, value: &Value) {
        match value {
            Value::Null => self.0.push(0),
            Value::Bool(false) => self.0.push(1),
            Value::Bool(true) => self.0.push(2),
            Value::Number(number) => {
                if let Some(number) = number.as_u64() {
                    self.0.push(3);
                    self.num(number);
                } else if let Some(number) = number.as_i64() {
                    self.0.push(4);
                    self.0.extend(number.to_le_bytes());
                } else {
                    self.0.push(5);
                    self.0
                        .extend(number.as_f64().unwrap_or_default().to_bits().to_le_bytes());
                }
            }
            Value::String(text) => {
                self.0.push(6);
                self.text(text);
            }
            Value::Array(items) => {
                self.0.push(7);
                self.num(items.len() as u64);
                for item in items {
                    self.value(item);
                }
            }
            Value::Object(object) => {
                self.0.push(8);
                self.object(object);
            }
        }
    }

    pub(super) fn object(&mut self, object: &Map<String, Value>) {
        self.num(object.len() as u64);
        for (key, value) in object {
            self.text(key);
            self.value(value);
        }
    }

    pub(super) fn tags(&mut self, tags: &[String]) {
        self.texts(tags);
    }

    pub(super) fn links(&mut self, links: &[Link]) {
        self.num(links.len() as u64);
        for link in links {
            self.0.push(match link.kind {
                LinkKind::Wikilink => 0,
                LinkKind::Embed => 1,
                LinkKind::Markdown => 2,
            });
            self.text(&link.target);
            self.maybe(link.heading.as_deref());
            self.maybe(link.block.as_deref());
            self.maybe(link.alias.as_deref());
            self.num(link.start_byte as u64);
            self.num(link.end_byte as u64);
        }
    }

    pub(super) fn task(&mut self, task: &Task) {
        // Named one by one: a new field of a task does not compile here
        // until it is kept as well.
        let Task {
            line,
            start_byte,
            end_byte,
            state,
            text,
            title,
            due,
            scheduled,
            start,
            time,
            created,
            completion,
            priority,
            repeat,
            cancelled,
            id,
            depends_on,
            on_completion,
            invalid_dates,
            indent,
            object,
            tags,
            twin,
            detail,
            detail_end,
        } = task;
        for number in [line, start_byte, end_byte, indent, detail_end] {
            self.num(*number as u64);
        }
        self.0.push(u8::from(*object) | u8::from(*twin) << 1);
        self.text(state);
        self.text(text);
        self.text(title);
        for field in [
            due,
            scheduled,
            start,
            time,
            created,
            completion,
            priority,
            repeat,
            cancelled,
            id,
            on_completion,
        ] {
            self.maybe(field.as_deref());
        }
        self.texts(depends_on);
        self.texts(invalid_dates);
        self.texts(tags);
        self.text(detail);
    }
}

/// Reads one row. None means that it does not hold what it should.
#[derive(Clone, Copy)]
pub(super) struct In<'a>(pub(super) &'a [u8]);

impl<'a> In<'a> {
    pub(super) fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(taken)
    }

    pub(super) fn byte(&mut self) -> Option<u8> {
        self.bytes(1).map(|bytes| bytes[0])
    }

    pub(super) fn num(&mut self) -> Option<u64> {
        let mut number = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = self.byte()?;
            number |= u64::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Some(number);
            }
        }
        None
    }

    pub(super) fn size(&mut self) -> Option<usize> {
        self.num()?.try_into().ok()
    }

    pub(super) fn text(&mut self) -> Option<&'a str> {
        let length = self.size()?;
        std::str::from_utf8(self.bytes(length)?).ok()
    }

    /// Goes past a [`Self::text`]. Not looked at: the row had its checksum.
    pub(super) fn skip(&mut self) -> Option<()> {
        let length = self.size()?;
        self.bytes(length).map(drop)
    }

    /// Goes past a [`Self::maybe`].
    pub(super) fn skip_maybe(&mut self) -> Option<()> {
        let length = self.size()?.saturating_sub(1);
        self.bytes(length).map(drop)
    }

    pub(super) fn maybe(&mut self) -> Option<Option<&'a str>> {
        Some(match self.size()? {
            0 => None,
            length => Some(std::str::from_utf8(self.bytes(length - 1)?).ok()?),
        })
    }

    fn owned(&mut self) -> Option<Option<String>> {
        Some(self.maybe()?.map(str::to_owned))
    }

    fn texts(&mut self) -> Option<Vec<String>> {
        let count = self.size()?;
        (0..count).map(|_| self.text().map(str::to_owned)).collect()
    }

    fn value(&mut self) -> Option<Value> {
        Some(match self.byte()? {
            0 => Value::Null,
            1 => Value::Bool(false),
            2 => Value::Bool(true),
            3 => Value::from(self.num()?),
            4 => Value::from(i64::from_le_bytes(self.bytes(8)?.try_into().ok()?)),
            5 => Value::Number(Number::from_f64(f64::from_bits(u64::from_le_bytes(
                self.bytes(8)?.try_into().ok()?,
            )))?),
            6 => Value::String(self.text()?.to_owned()),
            7 => {
                let count = self.size()?;
                Value::Array((0..count).map(|_| self.value()).collect::<Option<_>>()?)
            }
            8 => Value::Object(self.object()?),
            _ => return None,
        })
    }

    pub(super) fn object(&mut self) -> Option<Map<String, Value>> {
        let count = self.size()?;
        (0..count)
            .map(|_| Some((self.text()?.to_owned(), self.value()?)))
            .collect()
    }

    pub(super) fn tags(&mut self) -> Option<Vec<String>> {
        self.texts()
    }

    pub(super) fn links(&mut self) -> Option<Vec<Link>> {
        let count = self.size()?;
        (0..count)
            .map(|_| {
                Some(Link {
                    kind: match self.byte()? {
                        0 => LinkKind::Wikilink,
                        1 => LinkKind::Embed,
                        2 => LinkKind::Markdown,
                        _ => return None,
                    },
                    target: self.text()?.to_owned(),
                    heading: self.owned()?,
                    block: self.owned()?,
                    alias: self.owned()?,
                    start_byte: self.size()?,
                    end_byte: self.size()?,
                })
            })
            .collect()
    }

    pub(super) fn task(&mut self) -> Option<Task> {
        let (line, start_byte, end_byte) = (self.size()?, self.size()?, self.size()?);
        let (indent, detail_end) = (self.size()?, self.size()?);
        let flags = self.byte()?;
        Some(Task {
            line,
            start_byte,
            end_byte,
            indent,
            detail_end,
            object: flags & 1 != 0,
            twin: flags & 2 != 0,
            state: self.text()?.to_owned(),
            text: self.text()?.to_owned(),
            title: self.text()?.to_owned(),
            due: self.owned()?,
            scheduled: self.owned()?,
            start: self.owned()?,
            time: self.owned()?,
            created: self.owned()?,
            completion: self.owned()?,
            priority: self.owned()?,
            repeat: self.owned()?,
            cancelled: self.owned()?,
            id: self.owned()?,
            on_completion: self.owned()?,
            depends_on: self.texts()?,
            invalid_dates: self.texts()?,
            tags: self.texts()?,
            detail: self.text()?.to_owned(),
        })
    }
}

fn checksum(key: &[&[u8]], bytes: &[u8]) -> [u8; 4] {
    let mut sum = crc32fast::Hasher::new();
    for part in key {
        sum.update(part);
    }
    sum.update(bytes);
    sum.finalize().to_le_bytes()
}

/// A row under its key, ready to be stored.
pub(super) fn seal(key: &[&[u8]], bytes: &[u8]) -> Vec<u8> {
    let mut row = Vec::with_capacity(4 + bytes.len());
    row.extend(checksum(key, bytes));
    row.extend_from_slice(bytes);
    row
}

/// The bytes of a stored row; None when they are not what was stored.
pub(super) fn unseal<'a>(key: &[&[u8]], row: &'a [u8]) -> Option<&'a [u8]> {
    let (sum, bytes) = row.split_at_checked(4)?;
    (sum == checksum(key, bytes)).then_some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_written_is_read() {
        let object = serde_json::json!({
            "z": [null, true, false, -5, 7, 0.1, 1e300, "Résumé", ""],
            "a": {"b": {"c": []}}, "": "x", "big": u64::MAX
        });
        let object = object.as_object().unwrap();
        let source =
            "- [ ] Do [due:: 2027-01-02] #a/b\n- [x] Do ⛔ q,r 🆔 z\n  Note é\n\t- [/] Do\n";
        let tasks = pkm_retrieval::metadata::tasks_filtered(source, None);
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[1].detail, "Note é");
        let links = pkm_retrieval::metadata::links(
            "[[A#h|b]] ![[c.png]] [[D#^e]] [x](a%20b.md#y) [[]] é [[Ž]]",
        );
        assert!(links.len() > 3);
        let mut out = Out::default();
        out.object(object);
        out.links(&links);
        tasks.iter().for_each(|task| out.task(task));
        let row = seal(&[b"k"], &out.0);
        let mut read = In(unseal(&[b"k"], &row).unwrap());
        assert_eq!(read.object().unwrap(), *object);
        assert_eq!(read.links().unwrap(), links);
        for task in &tasks {
            assert_eq!(read.task().unwrap(), *task);
        }
        assert!(read.0.is_empty());
        assert!(unseal(&[b"l"], &row).is_none());
        for at in 0..row.len() {
            let mut damaged = row.clone();
            damaged[at] ^= 1;
            assert!(unseal(&[b"k"], &damaged).is_none());
        }
    }
}
