//! Pointer events posted straight through Core Graphics.
//!
//! macOS has no relative moves: an event names the point to move to. enigo adds
//! the movement to the current position, which goes wrong in two ways.
//!
//! - Nothing keeps that point on a display. Pushing past an edge took the
//!   pointer thousands of points away, and it had to come all the way back.
//! - The position is only updated some time after an event is posted, so moves
//!   in quick succession started from the same place and most were lost.

use super::screen::{confine, Rect};
use super::InputResult;
use crate::protocol::Button;
use core_graphics::display::CGDisplay;
use core_graphics::event::{CGEvent, CGEventTapLocation, CGEventType, CGMouseButton, EventField};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use std::time::{Duration, Instant};

/// Presses this close together count as a double click. This is the system's
/// default; its setting can only be read on the main thread.
const DOUBLE_CLICK: Duration = Duration::from_millis(500);
/// Movement allowed between them, in points, because thumbs are not steady.
const DOUBLE_CLICK_SLOP: i32 = 4;

/// How long to go by our own last move rather than ask for the position. After
/// this it has long been updated, and the computer's own mouse may have moved.
const SETTLE: Duration = Duration::from_millis(100);

#[derive(Default)]
pub struct Mouse {
    /// Buttons held, in the order they were pressed. macOS has a separate event
    /// type for moving with a button down, and apps ignore drags without it.
    held: Vec<Button>,
    last_press: Option<(Button, Instant)>,
    /// Movement since then.
    travel: i32,
    clicks: i64,
    /// Where the last move went, and when.
    target: Option<(CGPoint, Instant)>,
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|()| "no event source".into())
}

fn displays() -> Vec<Rect> {
    CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| CGDisplay::new(id).bounds())
        .map(|b| Rect {
            x: b.origin.x,
            y: b.origin.y,
            width: b.size.width,
            height: b.size.height,
        })
        .collect()
}

/// Size of the main display, in points. While mirroring, that is all of them.
pub fn screen() -> Option<(u32, u32)> {
    let size = CGDisplay::main().bounds().size;
    (size.width >= 1.0 && size.height >= 1.0).then_some((size.width as u32, size.height as u32))
}

fn native(button: Button) -> CGMouseButton {
    match button {
        Button::Left => CGMouseButton::Left,
        Button::Middle => CGMouseButton::Center,
        Button::Right => CGMouseButton::Right,
    }
}

fn event(kind: CGEventType, at: CGPoint, button: Button) -> Result<CGEvent, String> {
    CGEvent::new_mouse_event(source()?, kind, at, native(button))
        .map_err(|()| "could not create a mouse event".into())
}

impl Mouse {
    fn location(&self) -> Result<CGPoint, String> {
        match self.target {
            Some((at, when)) if when.elapsed() < SETTLE => Ok(at),
            _ => CGEvent::new(source()?)
                .map(|event| event.location())
                .map_err(|()| "the pointer position is unavailable".into()),
        }
    }

    pub fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        let at = self.location()?;
        let (x, y) = confine((at.x + f64::from(dx), at.y + f64::from(dy)), &displays());
        let to = CGPoint::new(x, y);
        let (kind, button) = match self.held.last() {
            None => (CGEventType::MouseMoved, Button::Left),
            Some(Button::Left) => (CGEventType::LeftMouseDragged, Button::Left),
            Some(Button::Right) => (CGEventType::RightMouseDragged, Button::Right),
            Some(Button::Middle) => (CGEventType::OtherMouseDragged, Button::Middle),
        };
        let event = event(kind, to, button)?;
        event.set_integer_value_field(EventField::MOUSE_EVENT_DELTA_X, dx.into());
        event.set_integer_value_field(EventField::MOUSE_EVENT_DELTA_Y, dy.into());
        event.post(CGEventTapLocation::HID);
        self.target = Some((to, Instant::now()));
        self.travel = self.travel.saturating_add(dx.abs().max(dy.abs()));
        Ok(())
    }

    pub fn button(&mut self, button: Button, down: bool) -> InputResult {
        let kind = match (button, down) {
            (Button::Left, true) => CGEventType::LeftMouseDown,
            (Button::Left, false) => CGEventType::LeftMouseUp,
            (Button::Right, true) => CGEventType::RightMouseDown,
            (Button::Right, false) => CGEventType::RightMouseUp,
            (Button::Middle, true) => CGEventType::OtherMouseDown,
            (Button::Middle, false) => CGEventType::OtherMouseUp,
        };
        self.held.retain(|b| *b != button);
        if down {
            self.held.push(button);
            let again = self.travel <= DOUBLE_CLICK_SLOP
                && self
                    .last_press
                    .is_some_and(|(last, when)| last == button && when.elapsed() < DOUBLE_CLICK);
            self.clicks = if again { self.clicks + 1 } else { 1 };
            self.last_press = Some((button, Instant::now()));
            self.travel = 0;
        }
        let event = event(kind, self.location()?, button)?;
        event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, self.clicks.max(1));
        event.post(CGEventTapLocation::HID);
        Ok(())
    }
}
