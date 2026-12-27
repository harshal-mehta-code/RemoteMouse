//! Pointer and wheel events sent straight through `SendInput`.
//!
//! enigo turns relative motion into absolute coordinates on the primary monitor
//! and only scrolls in whole notches. This moves across the entire desktop and
//! sends fractional wheel deltas, as precision touchpads do.

use super::InputResult;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SM_CXSCREEN, SM_CXVIRTUALSCREEN, SM_CYSCREEN,
    SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

/// Wheel units per pixel: a notch is 120 units and scrolls about 100 pixels.
const UNITS_PER_PIXEL: f64 = 1.2;

fn send(flags: u32, dx: i32, dy: i32, data: i32) -> InputResult {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                // Declared unsigned, but wheel deltas are signed.
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    // SAFETY: passes one initialised INPUT along with its size.
    let sent = unsafe { SendInput(1, &input, size_of::<INPUT>() as i32) };
    if sent == 1 {
        Ok(())
    } else {
        Err("Windows blocked the event, probably for a window running as administrator".into())
    }
}

/// Map a coordinate to the 0..=65535 range covering the whole desktop, rounding
/// so that it converts back to the same pixel.
fn normalise(position: i32, origin: i32, size: i32) -> i32 {
    let size = i64::from(size.max(2));
    let offset = i64::from(position - origin).clamp(0, size - 1);
    ((offset * 65535 + (size - 1) / 2) / (size - 1)) as i32
}

/// Size of the primary monitor.
pub fn screen() -> Option<(u32, u32)> {
    // SAFETY: takes no pointers. Returns 0 on failure.
    let (w, h) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    (w > 0 && h > 0).then_some((w as u32, h as u32))
}

pub fn move_by(dx: i32, dy: i32) -> InputResult {
    let mut at = POINT { x: 0, y: 0 };
    // SAFETY: `at` is valid for writes; the metrics calls take no pointers.
    let (ok, x, y, w, h) = unsafe {
        (
            GetCursorPos(&mut at),
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    if ok == 0 {
        return Err("the cursor position is unavailable".into());
    }
    send(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        normalise(at.x + dx, x, w),
        normalise(at.y + dy, y, h),
        0,
    )
}

#[derive(Default)]
pub struct Wheel {
    pending: (f64, f64),
}

impl Wheel {
    /// Positive wheel deltas move content down but, horizontally, move it left.
    pub fn scroll(&mut self, dx: f64, dy: f64) -> InputResult {
        self.pending.0 -= dx * UNITS_PER_PIXEL;
        self.pending.1 += dy * UNITS_PER_PIXEL;
        for (pending, flag) in [
            (&mut self.pending.1, MOUSEEVENTF_WHEEL),
            (&mut self.pending.0, MOUSEEVENTF_HWHEEL),
        ] {
            let units = pending.trunc();
            if units != 0.0 {
                *pending -= units;
                send(flag, 0, 0, units as i32)?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalise_round_trips_across_monitors() {
        // A 1920-wide monitor to the left of a 2560-wide primary.
        let (origin, size) = (-1920, 4480);
        for position in [-1920, -1, 0, 1, 2559] {
            let n = i64::from(normalise(position, origin, size));
            let back = (n * i64::from(size - 1) + 32767) / 65535 + i64::from(origin);
            assert_eq!(back, i64::from(position));
        }
        assert_eq!(normalise(99_999, origin, size), 65535);
    }
}
