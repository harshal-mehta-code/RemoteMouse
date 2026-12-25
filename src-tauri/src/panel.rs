//! Showing, hiding, and placing the tray panel.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalRect, Rect, WebviewWindow};

/// Clicking the tray icon while the panel is open first takes focus away, which
/// hides it. A click this soon afterwards means "close", not "open again".
const REOPEN_GUARD: Duration = Duration::from_millis(250);
/// Space between the panel and the tray or the screen edge.
const MARGIN: f64 = 8.0;

#[derive(Default)]
pub struct Anchor {
    /// Where the tray icon was last seen.
    tray: Mutex<Option<Rect>>,
    hidden_by_blur: Mutex<Option<Instant>>,
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

pub fn show(app: &AppHandle, tray: Option<Rect>) {
    let Some(window) = window(app) else { return };
    let anchor = app.state::<Anchor>();
    let mut known = anchor.tray.lock().unwrap_or_else(|e| e.into_inner());
    if tray.is_some() {
        *known = tray;
    }
    if let Some(position) = position(&window, *known) {
        let _ = window.set_position(position);
    }
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = window(app) {
        let _ = window.hide();
    }
}

pub fn toggle(app: &AppHandle, tray: Rect) {
    let anchor = app.state::<Anchor>();
    let just_hidden = anchor
        .hidden_by_blur
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .is_some_and(|at| at.elapsed() < REOPEN_GUARD);
    if just_hidden {
        return;
    }
    if window(app).is_some_and(|w| w.is_visible().unwrap_or(false)) {
        hide(app);
    } else {
        show(app, Some(tray));
    }
}

pub fn lost_focus(app: &AppHandle) {
    // Many Linux window managers take focus away as soon as a window appears.
    // The panel has its own close button for them.
    if cfg!(target_os = "linux") {
        return;
    }
    if window(app).is_some_and(|w| w.is_visible().unwrap_or(false)) {
        let anchor = app.state::<Anchor>();
        *anchor
            .hidden_by_blur
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        hide(app);
    }
}

fn position(window: &WebviewWindow, tray: Option<Rect>) -> Option<PhysicalPosition<f64>> {
    let monitors = window.available_monitors().ok()?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let tray = tray.map(|t| {
        (
            t.position.to_physical::<f64>(scale),
            t.size.to_physical::<f64>(scale),
        )
    });
    let monitor = tray
        .and_then(|(at, _)| {
            monitors.iter().find(|m| {
                let (p, s) = (m.position(), m.size());
                (f64::from(p.x)..f64::from(p.x) + f64::from(s.width)).contains(&at.x)
                    && (f64::from(p.y)..f64::from(p.y) + f64::from(s.height)).contains(&at.y)
            })
        })
        .cloned()
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned())?;

    // Not `window.outer_size()`: some systems only know it once the window has
    // been shown, and it is in the units of the monitor the window is on now.
    let size = window.app_handle().config().app.windows.first()?;
    let (x, y) = place(
        *monitor.work_area(),
        (
            size.width * monitor.scale_factor(),
            size.height * monitor.scale_factor(),
        ),
        tray.map(|(at, size)| (at.x + size.width / 2.0, at.y + size.height / 2.0)),
        MARGIN * monitor.scale_factor(),
    );
    Some(PhysicalPosition::new(x, y))
}

/// Put the panel beside the tray icon, on whichever edge that is, without ever
/// leaving the usable part of the screen. The tray is at the top on macOS,
/// normally at the bottom on Windows, and can be on any side there.
fn place(
    area: PhysicalRect<i32, u32>,
    (width, height): (f64, f64),
    tray: Option<(f64, f64)>,
    margin: f64,
) -> (f64, f64) {
    let left = f64::from(area.position.x) + margin;
    let top = f64::from(area.position.y) + margin;
    let right = f64::from(area.position.x) + f64::from(area.size.width) - width - margin;
    let bottom = f64::from(area.position.y) + f64::from(area.size.height) - height - margin;
    let fit = |v: f64, low: f64, high: f64| v.min(high).max(low);

    match tray {
        Some((x, y)) => {
            let below = y < (top + bottom + height) / 2.0;
            (
                fit(x - width / 2.0, left, right),
                if below {
                    top
                } else {
                    fit(bottom, top, bottom.max(top))
                },
            )
        }
        // Not known until the icon is first clicked. Both macOS and Linux keep
        // it top right; Windows, bottom right.
        None if cfg!(windows) => (right.max(left), bottom.max(top)),
        None => (right.max(left), top),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::PhysicalSize;

    const PANEL: (f64, f64) = (348.0, 640.0);

    fn area(x: i32, y: i32, w: u32, h: u32) -> PhysicalRect<i32, u32> {
        PhysicalRect {
            position: PhysicalPosition::new(x, y),
            size: PhysicalSize::new(w, h),
        }
    }

    #[test]
    fn hangs_from_a_menu_bar() {
        let at = place(area(0, 25, 1440, 875), PANEL, Some((1200.0, 12.0)), 8.0);
        assert_eq!(at, (1026.0, 33.0));
    }

    #[test]
    fn sits_above_a_windows_taskbar_and_stays_on_screen() {
        let at = place(area(0, 0, 1920, 1040), PANEL, Some((1850.0, 1060.0)), 8.0);
        assert_eq!(at, (1920.0 - 348.0 - 8.0, 1040.0 - 640.0 - 8.0));
    }

    #[test]
    fn works_on_a_second_monitor() {
        let at = place(
            area(-1920, 0, 1920, 1040),
            PANEL,
            Some((-100.0, 1060.0)),
            8.0,
        );
        assert_eq!(at, (-356.0, 392.0));
    }

    #[test]
    fn keeps_the_top_visible_on_a_tiny_screen() {
        let at = place(area(0, 0, 800, 500), PANEL, Some((700.0, 520.0)), 8.0);
        assert_eq!(at.1, 8.0);
    }
}
