//! Turning protocol messages into mouse and keyboard events.
//!
//! [`Worker`] holds the platform-independent logic (what is held down, how a
//! pinch becomes a zoom) and runs on one dedicated thread. [`Driver`] is the
//! thin layer that talks to the OS.

mod glide;
mod keys;
#[cfg(target_os = "macos")]
mod macos;
mod native;
#[cfg(any(target_os = "macos", test))]
mod screen;
#[cfg(windows)]
mod windows;

pub use keys::Key;
pub use native::NativeDriver;

use crate::protocol::{clamp_delta, Button, InputMessage, Modifier};
use glide::Glide;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// Finger travel, in phone pixels, per zoom step. On macOS a step is a whole
/// Cmd+`=` zoom level rather than a wheel notch, so it takes more travel.
const ZOOM_PX_PER_STEP: f64 = if cfg!(target_os = "macos") {
    90.0
} else {
    40.0
};
/// Let go of the zoom modifier if a pinch goes quiet for this long.
const ZOOM_RELEASE: Duration = Duration::from_millis(300);
/// How often an idle worker checks whether the OS still accepts input.
const IDLE_CHECK: Duration = Duration::from_secs(1);

pub type InputResult = Result<(), String>;

/// Primitive OS operations.
pub trait Driver {
    fn move_by(&mut self, dx: i32, dy: i32) -> InputResult;
    fn button(&mut self, button: Button, down: bool) -> InputResult;
    /// Scroll so content moves by this many pixels; implementations keep the
    /// fraction they cannot express so slow scrolling is not lost.
    fn scroll(&mut self, dx: f64, dy: f64) -> InputResult;
    /// Turn the wheel by whole notches; positive is away from the user.
    fn wheel(&mut self, notches: i32) -> InputResult;
    fn key(&mut self, key: Key, down: bool) -> InputResult;
    fn modifier(&mut self, modifier: Modifier, down: bool) -> InputResult;
    /// Type literal text containing no control characters.
    fn text(&mut self, text: &str) -> InputResult;
    /// Size of the main screen, in the pixels that `move_by` counts in.
    fn screen(&self) -> Option<(u32, u32)> {
        None
    }
    /// Whether the OS still allows this process to inject input.
    fn permitted(&self) -> bool {
        true
    }
}

/// Identifies a connection, so that what it held can be released when it goes.
pub type SessionId = u64;

enum Command {
    Input(SessionId, InputMessage),
    Release(SessionId),
}

/// Handle for sending input to the worker thread.
#[derive(Clone)]
pub struct Input {
    tx: Sender<Command>,
    ready: watch::Receiver<bool>,
    screen: watch::Receiver<Option<(u32, u32)>>,
}

impl Input {
    /// Start the worker. `connect` is called on the worker thread, since drivers
    /// are not required to be `Send`, and called again until it succeeds. That
    /// is what lets macOS users grant permission without restarting the app.
    /// Its argument is true on the first call only.
    pub fn start<D, F>(mut connect: F) -> Self
    where
        D: Driver + 'static,
        F: FnMut(bool) -> Result<D, String> + Send + 'static,
    {
        let (tx, rx) = channel();
        let (ready_tx, ready) = watch::channel(false);
        let (screen_tx, screen) = watch::channel(None);
        std::thread::Builder::new()
            .name("input".into())
            .spawn(move || run(&rx, &ready_tx, &screen_tx, &mut connect))
            .expect("spawning a thread");
        Self { tx, ready, screen }
    }

    pub fn send(&self, session: SessionId, message: InputMessage) {
        let _ = self.tx.send(Command::Input(session, message));
    }

    /// Release every button `session` still holds.
    pub fn release(&self, session: SessionId) {
        let _ = self.tx.send(Command::Release(session));
    }

    /// Whether the OS is currently accepting input.
    pub fn is_ready(&self) -> bool {
        *self.ready.borrow()
    }

    /// Size of the main screen, if known. It can change at any time.
    pub fn screen(&self) -> Option<(u32, u32)> {
        *self.screen.borrow()
    }

    pub fn watch_ready(&self) -> watch::Receiver<bool> {
        self.ready.clone()
    }
}

fn run<D: Driver>(
    rx: &Receiver<Command>,
    ready: &watch::Sender<bool>,
    screen: &watch::Sender<Option<(u32, u32)>>,
    connect: &mut dyn FnMut(bool) -> Result<D, String>,
) {
    let mut worker: Option<Worker<D>> = None;
    let mut first = true;
    let mut measured: Option<Instant> = None;

    loop {
        if worker.is_none() {
            match connect(first) {
                Ok(driver) => worker = Some(Worker::new(driver)),
                Err(e) if first => eprintln!("RemoteMouse: input unavailable: {e}"),
                Err(_) => {}
            }
            first = false;
            measured = None;
            ready.send_if_modified(|r| std::mem::replace(r, worker.is_some()) != worker.is_some());
        }

        // Changes with the resolution, or when mirroring to a television.
        if let Some(worker) = &worker {
            if measured.is_none_or(|at| at.elapsed() >= IDLE_CHECK) {
                screen.send_replace(worker.driver.screen());
                measured = Some(Instant::now());
            }
        }

        if let Some(worker) = worker.as_mut().filter(|w| w.glide.active()) {
            // Sleeping is more precise than waiting on the channel, which on
            // Windows can take 16 ms.
            std::thread::sleep(glide::TICK);
            worker.handle(rx.try_iter().collect());
            worker.glide_on();
            continue;
        }

        let zooming = worker.as_ref().is_some_and(|w| w.zoom_held);
        let first_command = match rx.recv_timeout(if zooming { ZOOM_RELEASE } else { IDLE_CHECK }) {
            Ok(command) => command,
            Err(RecvTimeoutError::Disconnected) => return,
            Err(RecvTimeoutError::Timeout) => {
                if let Some(w) = &mut worker {
                    w.end_zoom();
                    if !w.driver.permitted() {
                        worker = None;
                    }
                }
                continue;
            }
        };

        // Without a driver, input is dropped rather than queued, so nothing
        // replays in a burst once permission is granted.
        let Some(worker) = &mut worker else { continue };
        let mut batch = vec![first_command];
        batch.extend(rx.try_iter());
        worker.handle(batch);
        worker.glide_on();
    }
}

/// Merge runs of scrolling that queued up behind something slow, so the page
/// jumps to where the finger is instead of replaying a backlog. [`Glide`] does
/// this for the pointer, and needs to see how movement arrived.
fn coalesce(batch: Vec<Command>) -> Vec<Command> {
    use InputMessage::Scroll;
    let mut out: Vec<Command> = Vec::with_capacity(batch.len());
    for command in batch {
        if let (Some(Command::Input(a, last)), Command::Input(b, next)) = (out.last_mut(), &command)
        {
            if a == b {
                if let (Scroll { dx, dy }, Scroll { dx: x, dy: y }) = (last, next) {
                    *dx += x;
                    *dy += y;
                    continue;
                }
            }
        }
        out.push(command);
    }
    out
}

/// Platform-independent input logic.
pub struct Worker<D> {
    driver: D,
    held: Vec<(SessionId, Button)>,
    zoom_travel: f64,
    /// Whether the zoom modifier is down, waiting for the pinch to finish.
    zoom_held: bool,
    glide: Glide,
    warned: bool,
}

impl<D: Driver> Worker<D> {
    pub fn new(driver: D) -> Self {
        Self {
            driver,
            held: Vec::new(),
            zoom_travel: 0.0,
            zoom_held: false,
            glide: Glide::new(Instant::now()),
            warned: false,
        }
    }

    /// Report the first failure only. Anything structural would otherwise
    /// repeat at gesture frequency, and one dropped event is never fatal.
    fn check(&mut self, result: InputResult) {
        if let Err(e) = result {
            if !std::mem::replace(&mut self.warned, true) {
                eprintln!("RemoteMouse: input failed: {e}");
            }
        }
    }

    fn handle(&mut self, batch: Vec<Command>) {
        for command in coalesce(batch) {
            match command {
                Command::Input(session, message) => self.apply(session, &message),
                Command::Release(session) => self.release(session),
            }
        }
    }

    /// Move the pointer as far as it should have come by now.
    fn glide_on(&mut self) {
        let step = self.glide.step(Instant::now());
        self.move_by(step);
    }

    /// Get the pointer to where the finger is, before anything else happens.
    fn end_glide(&mut self) {
        let rest = self.glide.finish();
        self.move_by(rest);
    }

    fn move_by(&mut self, (dx, dy): (i32, i32)) {
        if (dx, dy) != (0, 0) {
            let result = self.driver.move_by(dx, dy);
            self.check(result);
        }
    }

    pub fn apply(&mut self, session: SessionId, message: &InputMessage) {
        if !matches!(message, InputMessage::Move { .. }) {
            self.end_glide();
        }
        if !matches!(message, InputMessage::Zoom { .. }) {
            self.end_zoom();
        }
        match message {
            InputMessage::Move { dx, dy } => {
                self.glide
                    .push(clamp_delta(*dx), clamp_delta(*dy), Instant::now());
            }
            InputMessage::Button { button, down } => self.button(session, *button, *down),
            InputMessage::Scroll { dx, dy } => {
                let result = self.driver.scroll(clamp_delta(*dx), clamp_delta(*dy));
                self.check(result);
            }
            InputMessage::Zoom { delta } => self.zoom(clamp_delta(*delta)),
            InputMessage::ZoomEnd => {}
            InputMessage::Text { del, text } => self.text(*del, text),
            InputMessage::Key { key, mods } => {
                if let Some(key) = Key::parse(key) {
                    self.tap(key, mods);
                }
            }
        }
    }

    fn button(&mut self, session: SessionId, button: Button, down: bool) {
        let entry = (session, button);
        if down {
            // Another phone may already hold this button; press only once.
            let pressed = self.held.iter().any(|(_, b)| *b == button);
            if !self.held.contains(&entry) {
                self.held.push(entry);
            }
            if !pressed {
                let result = self.driver.button(button, true);
                self.check(result);
            }
        } else if self.held.contains(&entry) {
            self.held.retain(|h| *h != entry);
            if !self.held.iter().any(|(_, b)| *b == button) {
                let result = self.driver.button(button, false);
                self.check(result);
            }
        }
    }

    pub fn release(&mut self, session: SessionId) {
        self.end_glide();
        self.end_zoom();
        let buttons: Vec<Button> = self
            .held
            .iter()
            .filter(|(s, _)| *s == session)
            .map(|(_, b)| *b)
            .collect();
        for button in buttons {
            self.button(session, button, false);
        }
    }

    fn text(&mut self, del: u32, text: &str) {
        for _ in 0..del {
            self.tap(Key::Backspace, &[]);
        }
        // Line breaks and tabs go in as key presses: enigo's own handling types
        // them twice on Windows and drops leading ones on macOS.
        let mut rest = text;
        while let Some(i) = rest.find(|c: char| c.is_control()) {
            self.literal(&rest[..i]);
            let mut chars = rest[i..].chars();
            match chars.next() {
                Some('\n') => self.tap(Key::Enter, &[]),
                Some('\t') => self.tap(Key::Tab, &[]),
                _ => {}
            }
            rest = chars.as_str();
        }
        self.literal(rest);
    }

    fn literal(&mut self, text: &str) {
        if !text.is_empty() {
            let result = self.driver.text(text);
            self.check(result);
        }
    }

    fn tap(&mut self, key: Key, mods: &[Modifier]) {
        for m in mods {
            let result = self.driver.modifier(*m, true);
            self.check(result);
        }
        let result = self.driver.key(key, true);
        self.check(result);
        let result = self.driver.key(key, false);
        self.check(result);
        // Always released, whatever happened above: a modifier stuck down
        // would hijack the computer's own keyboard.
        for m in mods.iter().rev() {
            let result = self.driver.modifier(*m, false);
            self.check(result);
        }
    }

    /// Zoom by a change in finger distance; spreading zooms in.
    ///
    /// Windows and Linux: hold Ctrl for the whole pinch and turn the wheel.
    ///
    /// macOS: Cmd+`=` / Cmd+`-`. Tested against Safari by the original author,
    /// Cmd-flagged scroll events and synthesised magnify gestures both do
    /// nothing at all; keystrokes are what works. Fully native apps such as
    /// Photos only respond to a real trackpad.
    fn zoom(&mut self, delta: f64) {
        // Bounded so that a fast pinch cannot keep zooming after it stops.
        self.zoom_travel = (self.zoom_travel + delta / ZOOM_PX_PER_STEP).clamp(-2.0, 2.0);
        let steps = self.zoom_travel.trunc();
        if steps == 0.0 {
            return;
        }
        if cfg!(target_os = "macos") {
            self.zoom_travel -= steps.signum();
            let key = Key::Char(if steps > 0.0 { '=' } else { '-' });
            self.tap(key, &[Modifier::Meta]);
        } else {
            self.zoom_travel -= steps;
            if !std::mem::replace(&mut self.zoom_held, true) {
                let result = self.driver.modifier(Modifier::Ctrl, true);
                self.check(result);
            }
            let result = self.driver.wheel(steps as i32);
            self.check(result);
        }
    }

    fn end_zoom(&mut self) {
        self.zoom_travel = 0.0;
        if std::mem::take(&mut self.zoom_held) {
            let result = self.driver.modifier(Modifier::Ctrl, false);
            self.check(result);
        }
    }
}

/// A driver that writes what it would have done to a channel. Used by tests and
/// by `examples/headless.rs`, so neither moves the real cursor.
pub struct RecordingDriver(pub Sender<String>);

impl RecordingDriver {
    fn log(&self, line: String) -> InputResult {
        self.0.send(line).map_err(|e| e.to_string())
    }
}

fn direction(down: bool) -> &'static str {
    if down {
        "down"
    } else {
        "up"
    }
}

impl Driver for RecordingDriver {
    fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        self.log(format!("move {dx} {dy}"))
    }
    fn button(&mut self, button: Button, down: bool) -> InputResult {
        self.log(format!("{button:?} {}", direction(down)).to_lowercase())
    }
    fn scroll(&mut self, dx: f64, dy: f64) -> InputResult {
        self.log(format!("scroll {dx:.0} {dy:.0}"))
    }
    fn wheel(&mut self, notches: i32) -> InputResult {
        self.log(format!("wheel {notches}"))
    }
    fn key(&mut self, key: Key, down: bool) -> InputResult {
        // Presses only: a release always follows immediately.
        if down {
            self.log(format!("key {key}"))
        } else {
            Ok(())
        }
    }
    fn modifier(&mut self, modifier: Modifier, down: bool) -> InputResult {
        self.log(format!("{modifier:?} {}", direction(down)).to_lowercase())
    }
    fn text(&mut self, text: &str) -> InputResult {
        self.log(format!("text {text}"))
    }
    fn screen(&self) -> Option<(u32, u32)> {
        Some((1440, 900))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(messages: &[(SessionId, InputMessage)], released: &[SessionId]) -> Vec<String> {
        let (tx, rx) = channel();
        let mut worker = Worker::new(RecordingDriver(tx));
        for (session, message) in messages {
            worker.apply(*session, message);
        }
        for session in released {
            worker.release(*session);
        }
        worker.end_glide();
        rx.try_iter().collect()
    }

    fn button(button: Button, down: bool) -> InputMessage {
        InputMessage::Button { button, down }
    }

    #[test]
    fn releases_what_a_vanished_phone_was_holding() {
        let log = play(&[(1, button(Button::Left, true))], &[1, 1]);
        assert_eq!(log, ["left down", "left up"]);
    }

    #[test]
    fn two_phones_can_share_a_button() {
        let log = play(
            &[
                (1, button(Button::Left, true)),
                (2, button(Button::Left, true)),
                (1, button(Button::Left, false)),
                (3, button(Button::Left, false)),
            ],
            &[],
        );
        assert_eq!(log, ["left down"], "phone 2 still holds it");
    }

    #[test]
    fn modifiers_wrap_the_key() {
        let key = InputMessage::Key {
            key: "z".into(),
            mods: vec![Modifier::Meta, Modifier::Shift],
        };
        assert_eq!(
            play(&[(1, key)], &[]),
            ["meta down", "shift down", "key z", "shift up", "meta up"]
        );
    }

    #[test]
    fn unknown_keys_do_nothing() {
        for key in ["power", "", "ab", "\u{7}", "é"] {
            let message = InputMessage::Key {
                key: key.into(),
                mods: vec![Modifier::Meta],
            };
            assert!(play(&[(1, message)], &[]).is_empty(), "{key:?}");
        }
    }

    #[test]
    fn text_edits_then_types_with_control_characters_as_keys() {
        let text = InputMessage::Text {
            del: 2,
            text: "a b\n\tc\u{7}d\r\n".into(),
        };
        assert_eq!(
            play(&[(1, text)], &[]),
            [
                "key backspace",
                "key backspace",
                "text a b",
                "key enter",
                "key tab",
                "text c",
                "text d",
                "key enter"
            ]
        );
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn pinch_holds_ctrl_until_something_else_happens() {
        let zoom = |delta| (1, InputMessage::Zoom { delta });
        let log = play(
            &[
                zoom(25.0),
                zoom(25.0),
                zoom(40.0),
                (1, InputMessage::Move { dx: 1.0, dy: 0.0 }),
            ],
            &[],
        );
        assert_eq!(
            log,
            ["ctrl down", "wheel 1", "wheel 1", "ctrl up", "move 1 0"]
        );
        assert_eq!(
            play(&[zoom(-45.0), (1, InputMessage::ZoomEnd)], &[]),
            ["ctrl down", "wheel -1", "ctrl up"]
        );
        assert_eq!(play(&[zoom(45.0)], &[1]).last().unwrap(), "ctrl up");
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn pinch_uses_zoom_shortcuts() {
        let zoom = |delta| (1, InputMessage::Zoom { delta });
        assert_eq!(play(&[zoom(100.0)], &[]), ["meta down", "key =", "meta up"]);
        assert_eq!(play(&[zoom(-100.0)], &[])[1], "key -");
    }

    #[test]
    fn queued_scrolling_merges_without_crossing_other_input() {
        let scroll = |session, dy| Command::Input(session, InputMessage::Scroll { dx: 0.0, dy });
        let merged = coalesce(vec![
            scroll(1, 1.0),
            scroll(1, 2.0),
            Command::Input(1, button(Button::Left, true)),
            scroll(1, 3.0),
            scroll(2, 9.0),
        ]);
        let dys: Vec<f64> = merged
            .iter()
            .filter_map(|c| match c {
                Command::Input(_, InputMessage::Scroll { dy, .. }) => Some(*dy),
                _ => None,
            })
            .collect();
        assert_eq!(dys, [3.0, 3.0, 9.0]);
        assert_eq!(merged.len(), 4);
    }

    #[test]
    fn a_click_waits_for_the_pointer_to_arrive() {
        let mv = |dx| (1, InputMessage::Move { dx, dy: 0.0 });
        let log = play(
            &[mv(5.0), mv(80.0), (1, button(Button::Left, true)), mv(7.0)],
            &[],
        );
        assert_eq!(log, ["move 85 0", "left down", "move 7 0"]);
    }

    #[test]
    fn retries_until_the_os_allows_input() {
        let (tx, rx) = channel();
        let mut calls = 0;
        let input = Input::start(move |first| {
            calls += 1;
            assert_eq!(first, calls == 1);
            if calls < 2 {
                Err("denied".into())
            } else {
                Ok(RecordingDriver(tx.clone()))
            }
        });
        input.send(1, InputMessage::Move { dx: 1.0, dy: 1.0 });
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !input.is_ready() {
            assert!(std::time::Instant::now() < deadline, "never became ready");
            std::thread::sleep(Duration::from_millis(5));
        }
        input.send(1, InputMessage::Move { dx: 2.0, dy: 2.0 });
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), "move 2 2");
    }
}
