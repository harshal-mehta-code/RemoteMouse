//! Moves the real pointer. Run through `npm run test:pointer`.

use enigo::{Enigo, Mouse, Settings};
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
    enigo().location().unwrap()
}

fn enigo() -> Enigo {
    Enigo::new(&Settings::default()).unwrap()
}

/// Move in many small steps, as a finger does, and report where it ended.
fn glide(step: impl FnMut(i32, i32), gap: Duration) -> (i32, i32) {
    let mut step = step;
    for _ in 0..30 {
        step(-200, -200);
        sleep(Duration::from_millis(8));
    }
    sleep(Duration::from_millis(200));
    let from = location();
    for _ in 0..40 {
        step(5, 3);
        sleep(gap);
    }
    sleep(Duration::from_millis(200));
    let to = location();
    println!("  from {from:?} to {to:?}");
    (to.0 - from.0, to.1 - from.1)
}

#[test]
#[ignore = "takes over the pointer"]
fn small_moves_add_up() {
    // TEMPORARY: what enigo does, for comparison.
    #[cfg(target_os = "macos")]
    std::thread::spawn(|| {
        let mut e = enigo();
        println!("enigo sees {:?}, CG sees {:?}", e.location(), location());
        for gap in [16, 1] {
            println!("enigo, every {gap} ms:");
            let mut n = 0;
            glide(
                |x, y| {
                    e.move_mouse(x, y, enigo::Coordinate::Rel).unwrap();
                    n += 1;
                    if n % 14 == 0 {
                        println!("    {n}: enigo {:?} CG {:?}", e.location(), location());
                    }
                },
                Duration::from_millis(gap),
            );
        }
    })
    .join()
    .unwrap();

    // Input runs on its own thread, and some macOS APIs care.
    std::thread::spawn(|| {
        let mut driver = NativeDriver::connect(false).unwrap();
        for gap in [16, 4, 0] {
            println!("driver, every {gap} ms:");
            let moved = glide(
                |x, y| driver.move_by(x, y).unwrap(),
                Duration::from_millis(gap),
            );
            assert!(
                (moved.0 - 200).abs() <= 2 && (moved.1 - 120).abs() <= 2,
                "sent (200, 120), moved {moved:?}, every {gap} ms"
            );
        }
    })
    .join()
    .unwrap();
}
