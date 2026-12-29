//! What every platform does alike with a recovery kit on the screen: the file
//! it is saved to, and the words the user types back when they did not save
//! it.

/// The first header line of a saved recovery kit. It says what the file is,
/// not what is in it.
pub const HEADER: &str = "Frostflake device group recovery kit. Keep this file private and safe; it can restore access if devices are lost.";

/// The suggested name of the saved kit on every platform.
pub const FILE_NAME: &str = "Frostflake recovery kit.txt";

/// The exact bytes of a saved kit: one header line, then the words on one
/// line. Kept apart from the file so an Android content URI can write the
/// same bytes; the words never go through a log or an error message.
pub fn file_bytes(words: &[&str]) -> Vec<u8> {
    format!("{HEADER}\n{}\n", words.join(" ")).into_bytes()
}

/// Three distinct random positions (0-based, sorted) the user re-types when
/// they did not save the file.
pub fn random_challenge() -> [usize; 3] {
    loop {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).expect("the system random generator works");
        let value = u64::from_be_bytes(bytes);
        let first = (value % 24) as usize;
        let second = ((value / 24) % 24) as usize;
        let third = ((value / (24 * 24)) % 24) as usize;
        if first != second && first != third && second != third {
            let mut positions = [first, second, third];
            positions.sort_unstable();
            return positions;
        }
    }
}

/// Whether `answers` (in challenge order) match, ignoring case and
/// surrounding spaces.
pub fn confirms(words: &[&str], challenge: &[usize; 3], answers: &[String]) -> bool {
    answers.len() == challenge.len()
        && challenge
            .iter()
            .zip(answers)
            .all(|(position, answer)| answer.trim().eq_ignore_ascii_case(words[*position]))
}
