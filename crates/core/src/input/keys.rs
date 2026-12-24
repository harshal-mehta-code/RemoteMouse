use std::fmt;

/// A key the phone may press. Characters are limited to ones found on a US
/// keyboard; everything else is typed as text instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Char(char),
    /// F1 to F12.
    Function(u8),
    Backspace,
    Delete,
    Enter,
    Tab,
    Escape,
    Space,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
    VolumeUp,
    VolumeDown,
    Mute,
    PlayPause,
    NextTrack,
    PreviousTrack,
}

/// Characters accepted as keys, besides letters and digits.
const PUNCTUATION: &str = "`-=[]\\;',./";

const NAMED: &[(&str, Key)] = &[
    ("backspace", Key::Backspace),
    ("delete", Key::Delete),
    ("enter", Key::Enter),
    ("tab", Key::Tab),
    ("escape", Key::Escape),
    ("space", Key::Space),
    ("up", Key::Up),
    ("down", Key::Down),
    ("left", Key::Left),
    ("right", Key::Right),
    ("home", Key::Home),
    ("end", Key::End),
    ("pageup", Key::PageUp),
    ("pagedown", Key::PageDown),
    ("volumeup", Key::VolumeUp),
    ("volumedown", Key::VolumeDown),
    ("mute", Key::Mute),
    ("playpause", Key::PlayPause),
    ("nexttrack", Key::NextTrack),
    ("previoustrack", Key::PreviousTrack),
];

impl Key {
    pub fn parse(name: &str) -> Option<Self> {
        let mut chars = name.chars();
        if let (Some(c), None) = (chars.next(), chars.next()) {
            let c = c.to_ascii_lowercase();
            return (c.is_ascii_lowercase() || c.is_ascii_digit() || PUNCTUATION.contains(c))
                .then_some(Key::Char(c));
        }
        if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse().ok()) {
            return (1..=12).contains(&n).then_some(Key::Function(n));
        }
        NAMED.iter().find(|(n, _)| *n == name).map(|(_, key)| *key)
    }
}

impl fmt::Display for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Key::Char(c) => write!(f, "{c}"),
            Key::Function(n) => write!(f, "f{n}"),
            named => {
                let entry = NAMED.iter().find(|(_, key)| key == named);
                f.write_str(entry.map_or("?", |(name, _)| name))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        for (name, key) in NAMED {
            assert_eq!(Key::parse(name), Some(*key));
            assert_eq!(key.to_string(), *name);
        }
        assert_eq!(Key::parse("f11"), Some(Key::Function(11)));
        assert_eq!(Key::parse("f"), Some(Key::Char('f')));
        assert_eq!(Key::parse("C"), Some(Key::Char('c')));
        for bad in ["f0", "f13", "f+1x", "meta", " ", "~"] {
            assert_eq!(Key::parse(bad), None, "{bad}");
        }
    }
}
