//! Moves the real pointer. Run through `npm run test:pointer`.

use remotemouse_core::input::{Driver, NativeDriver};
use std::thread::sleep;
use std::time::Duration;

/// Where the OS says the pointer is.
fn location() -> (i32, i32) {
    #[cfg(target_os = "macos")]
    {
        use core_graphics::event::CGEvent;
        use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
        let source = CGEventSource::new(CGEventSourceStateID::CombinedSessionState).unwrap();
        let at = CGEvent::new(source).unwrap().location();
        (at.x.round() as i32, at.y.round() as i32)
    }
    #[cfg(not(target_os = "macos"))]
    {
        use enigo::{Enigo, Mouse, Settings};
        Enigo::new(&Settings::default())
            .unwrap()
            .location()
            .unwrap()
    }
}

/// Give the OS time to catch up, then look.
fn settled() -> (i32, i32) {
    sleep(Duration::from_millis(200));
    location()
}

#[test]
#[ignore = "takes over the pointer"]
fn moves_add_up_and_stop_at_the_edge() {
    // Input runs on its own thread, and some macOS APIs care.
    std::thread::spawn(|| {
        let mut driver = NativeDriver::connect(false).unwrap();
        let mut corners = vec![];
        for gap in [16, 4, 0] {
            // Far past the corner. It must stop there, or the pointer would
            // have to travel the same distance back before it reappeared.
            for _ in 0..30 {
                driver.move_by(-200, -200).unwrap();
            }
            let from = settled();
            // In many small steps, as a finger does.
            for _ in 0..40 {
                driver.move_by(5, 3).unwrap();
                sleep(Duration::from_millis(gap));
            }
            let to = settled();
            println!("every {gap} ms: from {from:?} to {to:?}");
            let moved = (to.0 - from.0, to.1 - from.1);
            assert!(
                (moved.0 - 200).abs() <= 2 && (moved.1 - 120).abs() <= 2,
                "sent (200, 120), moved {moved:?}, every {gap} ms"
            );
            corners.push(from);
        }
        assert!(
            corners.iter().all(|c| *c == corners[0]),
            "the edge stops the pointer: {corners:?}"
        );
    })
    .join()
    .unwrap();
}
