//! Reproduces syntax inputs from the two legacy randomized tests at c042287.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

pub fn blocks_cases(mut check: impl FnMut(u64, &str)) {
    const PIECES: &[&str] = &[
        "\n",
        "\r\n",
        " ",
        "\t",
        "#",
        "## ",
        "-",
        "- ",
        "* ",
        "+ ",
        "1. ",
        "2) ",
        "[ ] ",
        "[x] ",
        ">",
        "> ",
        "```",
        "~~~",
        "---",
        "===",
        "***",
        "|",
        "|---|",
        "<div>",
        "<!--",
        "-->",
        "[a]: x",
        "text",
        "Zoë",
        "👩‍👩‍👧",
        "    ",
        "\u{feff}",
        "\r",
        "e\u{301}",
    ];

    for seed in 1_u64..=3000 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut source = String::new();
        for _ in 0..rng.next() % 60 {
            source.push_str(PIECES[(rng.next() % PIECES.len() as u64) as usize]);
        }
        check(seed, &source);
    }
}

pub fn merge_cases(mut check: impl FnMut(usize, [&str; 4])) {
    const WORDS: &[&str] = &[
        "pump", "valve", "Ana", "ré", "e\u{301}", "🙂", "check", "[[Link]]",
    ];
    let mut state: u64 = 0x5eed;
    let mut next = |limit: usize| {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) as usize % limit
    };
    for round in 0..500 {
        let count = 2 + next(6);
        let mut lines: Vec<String> = (0..count)
            .map(|_| {
                let words: Vec<&str> = (0..1 + next(5)).map(|_| WORDS[next(WORDS.len())]).collect();
                format!(
                    "{}{}",
                    words.join(" "),
                    if next(2) == 0 { "\n" } else { "\r\n" }
                )
            })
            .collect();
        if next(3) == 0 {
            let last = lines.last_mut().unwrap();
            last.truncate(last.trim_end().len());
        }
        let base = lines.concat();
        let first = next(count);
        let second = (first + 1 + next(count - 1)) % count;
        let edit = |lines: &[String], index: usize, word: &str| {
            let mut changed = lines.to_vec();
            let line = &changed[index];
            let end = line.trim_end_matches(['\r', '\n']).len();
            changed[index] = format!("{} {word}{}", &line[..end], &line[end..]);
            changed
        };
        let ours = edit(&lines, first, "ours");
        let theirs = edit(&lines, second, "theirs");
        let both = edit(&ours, second, "theirs").concat();
        let (ours, theirs) = (ours.concat(), theirs.concat());
        check(round, [&base, &ours, &theirs, &both]);
    }
}
