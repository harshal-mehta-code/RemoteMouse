use super::{Driver, InputResult, Key};
use crate::protocol::{Button, Modifier};
use enigo::{Axis, Direction, Enigo, Keyboard, Mouse, Settings};

/// Drives the real mouse and keyboard, through `enigo` except where its
/// behaviour is not good enough:
///
/// - Windows pointer and wheel events go through [`super::windows`].
/// - macOS pointer events go through [`super::macos`].
/// - macOS characters are pressed by key code. `enigo::Key::Unicode` looks the
///   character up through a Carbon call that aborts the process when it is made
///   off the main thread, and input always runs off the main thread.
pub struct NativeDriver {
    enigo: Enigo,
    #[cfg(windows)]
    wheel: super::windows::Wheel,
    #[cfg(target_os = "macos")]
    mouse: super::macos::Mouse,
    /// Scrolling not yet large enough to send, in the units of [`Self::scroll`].
    #[cfg(not(windows))]
    pending: (f64, f64),
}

/// How far one wheel notch scrolls in typical Linux apps, in pixels.
#[cfg(not(any(windows, target_os = "macos")))]
const PIXELS_PER_NOTCH: f64 = 50.0;

impl NativeDriver {
    /// Connect to the OS. On macOS this fails until Accessibility permission is
    /// granted, and `prompt` asks the system to show its dialog about that.
    pub fn connect(prompt: bool) -> Result<Self, String> {
        let settings = Settings {
            open_prompt_to_get_permissions: prompt,
            linux_delay: 2,
            ..Settings::default()
        };
        Ok(Self {
            enigo: Enigo::new(&settings).map_err(|e| e.to_string())?,
            #[cfg(windows)]
            wheel: super::windows::Wheel::default(),
            #[cfg(target_os = "macos")]
            mouse: super::macos::Mouse::default(),
            #[cfg(not(windows))]
            pending: (0.0, 0.0),
        })
    }
}

fn direction(down: bool) -> Direction {
    if down {
        Direction::Press
    } else {
        Direction::Release
    }
}

fn text(e: enigo::InputError) -> String {
    e.to_string()
}

/// Remove and return the whole part of `value`.
#[cfg(not(windows))]
fn take_whole(value: &mut f64) -> i32 {
    let whole = value.trunc();
    *value -= whole;
    whole as i32
}

impl Driver for NativeDriver {
    #[cfg(windows)]
    fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        super::windows::move_by(dx, dy)
    }

    #[cfg(target_os = "macos")]
    fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        self.mouse.move_by(dx, dy)
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        self.enigo
            .move_mouse(dx, dy, enigo::Coordinate::Rel)
            .map_err(text)
    }

    #[cfg(target_os = "macos")]
    fn button(&mut self, button: Button, down: bool) -> InputResult {
        self.mouse.button(button, down)
    }

    #[cfg(not(target_os = "macos"))]
    fn button(&mut self, button: Button, down: bool) -> InputResult {
        let button = match button {
            Button::Left => enigo::Button::Left,
            Button::Middle => enigo::Button::Middle,
            Button::Right => enigo::Button::Right,
        };
        self.enigo.button(button, direction(down)).map_err(text)
    }

    #[cfg(windows)]
    fn scroll(&mut self, dx: f64, dy: f64) -> InputResult {
        self.wheel.scroll(dx, dy)
    }

    #[cfg(target_os = "macos")]
    fn scroll(&mut self, dx: f64, dy: f64) -> InputResult {
        self.pending.0 += dx;
        self.pending.1 += dy;
        // enigo's positive direction scrolls the view, ours moves the content.
        let (x, y) = (
            take_whole(&mut self.pending.0),
            take_whole(&mut self.pending.1),
        );
        if y != 0 {
            self.enigo.smooth_scroll(-y, Axis::Vertical).map_err(text)?;
        }
        if x != 0 {
            self.enigo
                .smooth_scroll(-x, Axis::Horizontal)
                .map_err(text)?;
        }
        Ok(())
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    fn scroll(&mut self, dx: f64, dy: f64) -> InputResult {
        self.pending.0 += dx / PIXELS_PER_NOTCH;
        self.pending.1 += dy / PIXELS_PER_NOTCH;
        let (x, y) = (
            take_whole(&mut self.pending.0),
            take_whole(&mut self.pending.1),
        );
        if y != 0 {
            self.enigo.scroll(-y, Axis::Vertical).map_err(text)?;
        }
        if x != 0 {
            self.enigo.scroll(-x, Axis::Horizontal).map_err(text)?;
        }
        Ok(())
    }

    fn wheel(&mut self, notches: i32) -> InputResult {
        self.enigo.scroll(-notches, Axis::Vertical).map_err(text)
    }

    fn key(&mut self, key: Key, down: bool) -> InputResult {
        #[cfg(target_os = "macos")]
        if let Key::Char(c) = key {
            let code = mac_key_code(c).ok_or("no key code for character")?;
            return self.enigo.raw(code, direction(down)).map_err(text);
        }
        self.enigo.key(to_enigo(key), direction(down)).map_err(text)
    }

    fn modifier(&mut self, modifier: Modifier, down: bool) -> InputResult {
        let key = match modifier {
            Modifier::Ctrl => enigo::Key::Control,
            Modifier::Alt => enigo::Key::Alt,
            Modifier::Shift => enigo::Key::Shift,
            Modifier::Meta => enigo::Key::Meta,
        };
        self.enigo.key(key, direction(down)).map_err(text)
    }

    fn text(&mut self, value: &str) -> InputResult {
        self.enigo.text(value).map_err(text)
    }

    #[cfg(windows)]
    fn screen(&self) -> Option<(u32, u32)> {
        super::windows::screen()
    }

    #[cfg(target_os = "macos")]
    fn screen(&self) -> Option<(u32, u32)> {
        super::macos::screen()
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    fn screen(&self) -> Option<(u32, u32)> {
        let (width, height) = self.enigo.main_display().ok()?;
        Some((width.try_into().ok()?, height.try_into().ok()?))
    }

    #[cfg(target_os = "macos")]
    fn permitted(&self) -> bool {
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXIsProcessTrusted() -> bool;
        }
        // SAFETY: takes no arguments and may be called from any thread.
        unsafe { AXIsProcessTrusted() }
    }
}

fn to_enigo(key: Key) -> enigo::Key {
    use enigo::Key as E;
    match key {
        Key::Char(c) => E::Unicode(c),
        Key::Function(n) => [
            E::F1,
            E::F2,
            E::F3,
            E::F4,
            E::F5,
            E::F6,
            E::F7,
            E::F8,
            E::F9,
            E::F10,
            E::F11,
            E::F12,
        ][usize::from(n - 1)],
        Key::Backspace => E::Backspace,
        Key::Delete => E::Delete,
        Key::Enter => E::Return,
        Key::Tab => E::Tab,
        Key::Escape => E::Escape,
        Key::Space => E::Space,
        Key::Up => E::UpArrow,
        Key::Down => E::DownArrow,
        Key::Left => E::LeftArrow,
        Key::Right => E::RightArrow,
        Key::Home => E::Home,
        Key::End => E::End,
        Key::PageUp => E::PageUp,
        Key::PageDown => E::PageDown,
        Key::VolumeUp => E::VolumeUp,
        Key::VolumeDown => E::VolumeDown,
        Key::Mute => E::VolumeMute,
        Key::PlayPause => E::MediaPlayPause,
        Key::NextTrack => E::MediaNextTrack,
        Key::PreviousTrack => E::MediaPrevTrack,
    }
}

/// `kVK_ANSI_*` codes. These name physical positions, so on a non-QWERTY layout
/// a shortcut lands on whichever letter sits there.
#[cfg(any(target_os = "macos", test))]
fn mac_key_code(c: char) -> Option<u16> {
    const CODES: &[(char, u16)] = &[
        ('a', 0),
        ('s', 1),
        ('d', 2),
        ('f', 3),
        ('h', 4),
        ('g', 5),
        ('z', 6),
        ('x', 7),
        ('c', 8),
        ('v', 9),
        ('b', 11),
        ('q', 12),
        ('w', 13),
        ('e', 14),
        ('r', 15),
        ('y', 16),
        ('t', 17),
        ('1', 18),
        ('2', 19),
        ('3', 20),
        ('4', 21),
        ('6', 22),
        ('5', 23),
        ('=', 24),
        ('9', 25),
        ('7', 26),
        ('-', 27),
        ('8', 28),
        ('0', 29),
        (']', 30),
        ('o', 31),
        ('u', 32),
        ('[', 33),
        ('i', 34),
        ('p', 35),
        ('l', 37),
        ('j', 38),
        ('\'', 39),
        ('k', 40),
        (';', 41),
        ('\\', 42),
        (',', 43),
        ('/', 44),
        ('n', 45),
        ('m', 46),
        ('.', 47),
        ('`', 50),
    ];
    CODES.iter().find(|(k, _)| *k == c).map(|(_, code)| *code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_character_key_has_a_distinct_mac_code() {
        let codes: Vec<u16> = (' '..='~')
            .filter_map(|c| Key::parse(&c.to_string()))
            .filter_map(|k| match k {
                Key::Char(c) => Some(c),
                _ => None,
            })
            .filter(|c| !c.is_ascii_uppercase())
            .map(|c| mac_key_code(c).unwrap_or_else(|| panic!("no code for {c}")))
            .collect();
        let mut unique = codes.clone();
        unique.sort_unstable();
        unique.dedup();
        // Uppercase input parses to the lowercase key, so letters appear twice.
        assert_eq!(unique.len(), 26 + 10 + 11);
    }
}
