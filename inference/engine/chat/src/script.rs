//! Writing systems a request may forbid, and which vocabulary pieces write them.
use serde::{Deserialize, Serialize};

/// A writing system a request can exclude from its output.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Script {
    /// Chinese characters, in every language that uses them.
    Han,
    /// Hiragana and katakana.
    Kana,
}

impl Script {
    /// The code points of the script, by Unicode block, so that a piece holding only the first bytes
    /// of a character can be judged by the characters it may still become.
    const fn ranges(self) -> &'static [(u32, u32)] {
        match self {
            Self::Han => &[
                (0x2E80, 0x2FDF),
                (0x3005, 0x3007),
                (0x3021, 0x3029),
                (0x3038, 0x303B),
                (0x3400, 0x9FFF),
                (0xF900, 0xFAFF),
                (0x2_0000, 0x3_FFFF),
            ],
            Self::Kana => &[
                (0x3040, 0x30FF),
                (0x31F0, 0x31FF),
                (0xFF66, 0xFF9F),
                (0x1_AFF0, 0x1_B16F),
            ],
        }
    }

    /// Whether the bytes write a character of the script: a whole one, or the start of one that can
    /// only become one. Bytes continuing a character begun in an earlier piece are not judged.
    pub(crate) fn writes(self, bytes: &[u8]) -> bool {
        let mut rest = bytes;
        while let Some((&lead, tail)) = rest.split_first() {
            let (width, high) = match lead {
                0xC2..=0xDF => (2, u32::from(lead & 0x1F)),
                0xE0..=0xEF => (3, u32::from(lead & 0x0F)),
                0xF0..=0xF4 => (4, u32::from(lead & 0x07)),
                _ => {
                    rest = tail;
                    continue;
                }
            };
            let following = tail
                .iter()
                .take(width - 1)
                .take_while(|byte| **byte & 0xC0 == 0x80)
                .count();
            let known = tail[..following]
                .iter()
                .fold(high, |value, byte| value << 6 | u32::from(byte & 0x3F));
            rest = &tail[following..];
            let missing = width - 1 - following;
            // Cut short inside the piece, it is not a character at all.
            if missing > 0 && !rest.is_empty() {
                continue;
            }
            let first = known << (6 * missing);
            let last = first | ((1 << (6 * missing)) - 1);
            if self
                .ranges()
                .iter()
                .any(|&(start, end)| start <= first && last <= end)
            {
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::Script::{Han, Kana};

    #[test]
    fn whole_characters_belong_to_their_script_alone() {
        for text in ["都", " 都有", "주문都", "々", "㐀", "豈", "𠀀"] {
            assert!(Han.writes(text.as_bytes()), "{text}");
            assert!(!Kana.writes(text.as_bytes()), "{text}");
        }
        for text in ["の", "カ", "ー", "ｶ", "답はい"] {
            assert!(Kana.writes(text.as_bytes()), "{text}");
            assert!(!Han.writes(text.as_bytes()), "{text}");
        }
        for text in ["", "안녕하세요", "ㅋㅋ", "Magnitude 3", "·…「」、。㎡①→", "é", "😀", "ไทย"] {
            assert!(!Han.writes(text.as_bytes()), "{text}");
            assert!(!Kana.writes(text.as_bytes()), "{text}");
        }
    }

    /// Byte-level vocabularies split characters, so a piece may hold only the start of one.
    #[test]
    fn the_start_of_a_character_counts_only_when_nothing_else_can_follow() {
        assert!(Han.writes(&"都".as_bytes()[..1]));
        assert!(Han.writes(&"都".as_bytes()[..2]));
        assert!(Han.writes(&"𠀀".as_bytes()[..2]));
        assert!(Kana.writes(&"の".as_bytes()[..2]));
        // E3 also begins the Hangul letters of "ㅋㅋ", and F0 every emoji.
        for script in [Han, Kana] {
            assert!(!script.writes(&[0xE3]));
            assert!(!script.writes(&[0xF0]));
            assert!(!script.writes(&"한".as_bytes()[..1]));
            assert!(!script.writes(&"한".as_bytes()[..2]));
            // The rest of a character some earlier piece began, and a broken one.
            assert!(!script.writes(&"都".as_bytes()[1..]));
            assert!(!script.writes(&[0xE9, b'a']));
        }
    }

    /// Every Hangul character stays writable however a vocabulary splits it.
    #[test]
    fn no_piece_of_a_hangul_character_is_excluded() {
        let hangul = ('\u{1100}'..='\u{11FF}')
            .chain('\u{3130}'..='\u{318F}')
            .chain('\u{AC00}'..='\u{D7A3}');
        for character in hangul {
            let text = character.to_string();
            for start in 0..3 {
                for end in start + 1..=3 {
                    let piece = &text.as_bytes()[start..end];
                    assert!(!Han.writes(piece) && !Kana.writes(piece), "{character} {piece:x?}");
                }
            }
        }
    }
}
