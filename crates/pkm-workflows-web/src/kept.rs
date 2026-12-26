//! The notes a page's bases are over. They stay here, packed, so a question
//! sends no note again and its answer has only the rows a window shows.

use std::cell::RefCell;
use std::collections::HashSet;

use pkm_retrieval::bases::{
    Ask, Asked, Moment, NoteInput, Packer, PageAsk, Refused, Rows, Views, automatic_view_source_of,
};
use serde::Deserialize;
use serde_json::json;

use crate::status;

#[derive(Default)]
struct Kept {
    rows: Rows,
    views: Views,
    /// What came since the last question, not yet among the rows.
    new: Packer,
    paths: HashSet<String>,
    gone: Vec<String>,
}

thread_local! {
    static KEPT: RefCell<Kept> = RefCell::default();
}

impl Kept {
    fn take(&mut self, files: &[NoteInput], gone: Vec<String>) {
        let twice = |path: &String| self.paths.contains(path);
        if gone.iter().any(twice) || files.iter().any(|file| twice(&file.path)) {
            self.settle();
        }
        for file in files {
            self.new.add_text(file, 0);
            self.paths.insert(file.path.clone());
        }
        self.gone.extend(gone);
    }

    fn settle(&mut self) {
        if self.paths.is_empty() && self.gone.is_empty() {
            return;
        }
        let gone: Vec<&str> = self.gone.iter().map(String::as_str).collect();
        self.rows.change(&gone, [std::mem::take(&mut self.new)]);
        self.paths.clear();
        self.gone.clear();
    }
}

type Answer = (i32, String);

fn read<'a, T: Deserialize<'a>>(
    request: &'a [u8],
    answer: impl FnOnce(T) -> Result<String, String>,
) -> Answer {
    let answered = serde_json::from_slice(request)
        .map_err(|error| format!("invalid request: {error}"))
        .and_then(answer);
    match answered {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            json!({ "message": message }).to_string(),
        ),
    }
}

fn text(value: &impl serde::Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|error| error.to_string())
}

/// Takes files that are new or changed, and the paths of those that are gone:
/// `{"files": [NoteInput], "gone": [path]}`. With `"clear": true` it forgets
/// all others and every answer first: they are of another vault.
pub fn update(request: &[u8]) -> Answer {
    #[derive(Deserialize)]
    struct Request {
        #[serde(default)]
        files: Vec<NoteInput>,
        #[serde(default)]
        gone: Vec<String>,
        #[serde(default)]
        clear: bool,
    }
    read(request, |request: Request| {
        KEPT.with_borrow_mut(|kept| {
            if request.clear {
                *kept = Kept::default();
            }
            kept.take(&request.files, request.gone);
        });
        Ok("null".into())
    })
}

/// Asks a view for what a window shows of it: `{"base", "path", "ask",
/// "now_ms"}`, with the base's text or none for the automatic base, and the
/// local wall-clock time. The answer is a `pkm_retrieval::bases::Answer`.
pub fn ask(request: &[u8]) -> Answer {
    #[derive(Deserialize)]
    struct Request {
        base: Option<String>,
        path: Option<String>,
        ask: Ask,
        now_ms: i64,
    }
    read(request, |request: Request| {
        KEPT.with_borrow_mut(|kept| {
            kept.settle();
            let asked = Asked {
                source: request.base.as_deref(),
                this: request.path.as_deref(),
            };
            let moment = Moment {
                now_ms: request.now_ms,
                offset_ms: 0,
            };
            let answer = kept
                .views
                .ask(asked, &kept.rows, &request.ask, moment, &|| false)
                .map_err(|refused| match refused {
                    Refused::Invalid(message) => message,
                    Refused::Stopped => "stopped".into(),
                })?;
            text(&answer)
        })
    })
}

/// More of an answer: `{"id", "ask"}`; `null` when it is not kept any more.
pub fn page(request: &[u8]) -> Answer {
    #[derive(Deserialize)]
    struct Request {
        id: String,
        ask: PageAsk,
    }
    read(request, |request: Request| {
        KEPT.with_borrow(|kept| text(&kept.views.page(&request.id, &request.ask)))
    })
}

/// The text of one view of the automatic base, to save it as a file:
/// `{"view"}` gives `{"source"}`.
pub fn automatic_source(request: &[u8]) -> Answer {
    #[derive(Deserialize)]
    struct Request {
        view: usize,
    }
    read(request, |request: Request| {
        KEPT.with_borrow_mut(|kept| {
            kept.settle();
            let source = automatic_view_source_of(&kept.rows, request.view)?;
            text(&json!({ "source": source }))
        })
    })
}
