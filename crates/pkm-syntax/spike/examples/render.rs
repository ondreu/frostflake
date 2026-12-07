use pulldown_cmark::{Options, Parser, html};
use std::io::{self, Read};

fn main() -> io::Result<()> {
    let mut source = String::new();
    io::stdin().read_to_string(&mut source)?;
    let options = match std::env::args().nth(1).as_deref() {
        Some("commonmark") => Options::empty(),
        Some("gfm") => {
            Options::ENABLE_TABLES
                | Options::ENABLE_STRIKETHROUGH
                | Options::ENABLE_TASKLISTS
                | Options::ENABLE_GFM
        }
        _ => panic!("expected commonmark or gfm"),
    };
    let mut output = String::new();
    html::push_html(&mut output, Parser::new_ext(&source, options));
    print!("{output}");
    Ok(())
}
