//! Spelling after Hunspell dictionaries, one of them for each language.
//!
//! The dictionaries are the user's choice and are fetched by the app (see
//! `packages/ui/src/spell-languages.ts`); none is part of it.

use spellbook::Dictionary;

/// Suggestions for a word longer than this take seconds and are of no help.
const LONGEST: usize = 40;
/// As many suggestions as a menu has room for.
const SUGGESTED: usize = 6;

/// One language.
pub struct Spelling(Dictionary);

impl Spelling {
    /// Reads the two files of a dictionary, both UTF-8.
    pub fn new(aff: &str, dic: &str) -> Result<Self, String> {
        let plain = |text: &str| text.trim_start_matches('\u{feff}').to_owned();
        Dictionary::new(&plain(aff), &plain(dic))
            .map(Self)
            .map_err(|error| error.to_string())
    }

    /// Whether the word is spelled right. One joined by hyphens is when each
    /// of its parts is.
    pub fn knows(&self, word: &str) -> bool {
        let word = plain_word(word);
        self.0.check(&word)
            || word.contains('-')
                && word
                    .split('-')
                    .all(|part| part.is_empty() || self.0.check(part))
    }

    /// What it may have been meant to be, the likeliest first.
    pub fn suggest(&self, word: &str) -> Vec<String> {
        if word.chars().count() > LONGEST {
            return Vec::new();
        }
        let mut found = Vec::new();
        self.0.suggest(&plain_word(word), &mut found);
        // Two words made of one are seldom meant, and come last.
        found.sort_by_key(|word| word.contains([' ', '-']));
        found.truncate(SUGGESTED);
        found
    }
}

/// Dictionaries have the straight apostrophe.
fn plain_word(word: &str) -> String {
    word.replace(['\u{2019}', '\u{02bc}'], "'")
}

#[cfg(test)]
mod tests {
    use super::*;

    const AFF: &str = "SET UTF-8\nTRY aeioustr\nSFX Y Y 1\nSFX Y 0 y a\n";
    const DIC: &str = "\u{feff}6\nkočka\nles/Y\ndon't\nmodro\nbílý\nles ní\n";

    #[test]
    fn a_word_is_known_with_its_endings_and_parts() {
        let words = Spelling::new(AFF, DIC).unwrap();
        for right in ["kočka", "Kočka", "modro-bílý", "don\u{2019}t", "don't"] {
            assert!(words.knows(right), "{right}");
        }
        for wrong in ["kocka", "modro-bily", "xyz"] {
            assert!(!words.knows(wrong), "{wrong}");
        }
        assert_eq!(words.suggest("kočkaa"), ["kočka"]);
        assert!(words.suggest(&"a".repeat(60)).is_empty());
    }

    #[test]
    fn a_damaged_dictionary_is_refused() {
        assert!(Spelling::new("SET UTF-8\n", "no number\n").is_err());
    }
}
