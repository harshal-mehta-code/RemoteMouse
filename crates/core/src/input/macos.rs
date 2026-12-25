//! Pointer events posted straight through Core Graphics.
//!
//! enigo asks AppKit where the pointer is (`NSEvent::mouseLocation`) before each
//! move and click. Core Graphics asks the window server, in the same top-left
//! coordinates that events use, and works from any thread.

use super::InputResult;
use crate::protocol::Button;
use core_graphics::event::{CGEvent, CGEventTapLocation, CGEventType, CGMouseButton, EventField};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use std::time::{Duration, Instant};

/// Presses this close together count as a double click. This is the system's
/// default; its setting can only be read on the main thread.
const DOUBLE_CLICK: Duration = Duration::from_millis(500);
/// Movement allowed between them, in points, because thumbs are not steady.
const DOUBLE_CLICK_SLOP: i32 = 4;

#[derive(Default)]
pub struct Mouse {
    /// Buttons held, in the order they were pressed. macOS has a separate event
    /// type for moving with a button down, and apps ignore drags without it.
    held: Vec<Button>,
    last_press: Option<(Button, Instant)>,
    /// Movement since then.
    travel: i32,
    clicks: i64,
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState)
        .map_err(|()| "no event source".into())
}

pub fn location() -> Result<CGPoint, String> {
    let event = CGEvent::new(source()?).map_err(|()| "the pointer position is unavailable")?;
    Ok(event.location())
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
    pub fn move_by(&mut self, dx: i32, dy: i32) -> InputResult {
        let at = location()?;
        let to = CGPoint::new(at.x + f64::from(dx), at.y + f64::from(dy));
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
        let event = event(kind, location()?, button)?;
        event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, self.clicks.max(1));
        event.post(CGEventTapLocation::HID);
        Ok(())
    }
}
