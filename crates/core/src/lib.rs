//! Everything RemoteMouse does that is not a window or a tray icon.
//!
//! - [`protocol`]: messages exchanged with the phone
//! - [`pairing`]: codes, proofs, and brute-force throttling
//! - [`store`]: paired devices and preferences on disk
//! - [`input`]: turning messages into mouse and keyboard events
//! - [`net`]: choosing the address to advertise
//! - [`host`]: shared state tying the above together
//! - [`server`]: HTTP and WebSocket endpoints
//! - [`rtc`]: the same messages over WebRTC, for the secure page

pub mod host;
pub mod input;
pub mod net;
pub mod pairing;
pub mod protocol;
pub mod rtc;
pub mod server;
pub mod store;

/// Lock a mutex, carrying on with the data if another thread panicked while
/// holding it. Nothing guarded here can be left half-written in a way that
/// matters more than keeping the app usable.
pub(crate) fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}
