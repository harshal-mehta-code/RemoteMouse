//! The wire protocol: one JSON object per WebSocket text frame, tagged by `t`.
//!
//! Mirrored by `web/shared/protocol.ts`. Anything that does not deserialise
//! into [`ClientMessage`] is dropped, and numeric values are clamped before use,
//! because the socket is reachable by every device on the network.

use serde::{Deserialize, Serialize};

/// Bumped on incompatible changes. A phone holding a stale cached page sees the
/// mismatch in `hello` and reloads itself.
pub const PROTOCOL_VERSION: u32 = 3;

/// Largest accepted frame. Fits a full [`MAX_TEXT_CHARS`] chunk of 4-byte
/// characters with room for escaping.
pub const MAX_FRAME_BYTES: usize = 16 * 1024;
/// Longest text accepted in one message. The client splits longer pastes.
pub const MAX_TEXT_CHARS: usize = 1000;
/// Most backspaces accepted in one message.
pub const MAX_DELETE: u32 = 1000;
/// Bound on any movement delta, in pixels.
pub const MAX_DELTA: f64 = 5000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Middle,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Modifier {
    Ctrl,
    Alt,
    Shift,
    /// Command on macOS, the Windows key on Windows, Super on Linux.
    Meta,
}

/// Which code the phone is proving knowledge of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PairMethod {
    /// The long random secret inside the QR code.
    Qr,
    /// The six digits shown under it.
    Pin,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", deny_unknown_fields)]
pub enum ClientMessage {
    Pair {
        method: PairMethod,
        name: String,
        nonce: String,
        proof: String,
    },
    Resume {
        id: String,
        proof: String,
    },
    Ping {
        ts: f64,
    },
    /// The user chose to forget this computer, so it should forget the phone.
    Unpair,
    /// Where the pointer has got to since this connection was ready, in whole
    /// pixels, numbered in the order sent. Unlike `Move`, losing one does no
    /// harm, because the next one covers it.
    At {
        n: u64,
        x: f64,
        y: f64,
    },
    #[serde(untagged)]
    Input(InputMessage),
}

/// Messages that move the mouse or press keys. Only honoured once paired.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase", deny_unknown_fields)]
pub enum InputMessage {
    /// Move the pointer by whole screen pixels.
    Move {
        dx: f64,
        dy: f64,
    },
    Button {
        button: Button,
        down: bool,
    },
    /// Scroll so that content moves by this many pixels: positive `dy` moves
    /// content down, as a finger dragging it would.
    Scroll {
        dx: f64,
        dy: f64,
    },
    /// Change in distance between two pinching fingers.
    Zoom {
        delta: f64,
    },
    ZoomEnd,
    /// Delete `del` characters before the caret, then type `text`.
    Text {
        del: u32,
        text: String,
    },
    Key {
        key: String,
        #[serde(default)]
        mods: Vec<Modifier>,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ServerMessage<'a> {
    Hello {
        version: u32,
        nonce: &'a str,
        host: &'a str,
        os: &'a str,
    },
    /// Pairing succeeded. Both sides now derive the same device key.
    Paired {
        id: &'a str,
    },
    /// Authenticated; input is accepted from here on.
    Ready {
        #[serde(skip_serializing_if = "Option::is_none")]
        point: Option<PointInfo>,
    },
    Denied {
        reason: DenyReason,
        /// Seconds until another attempt is allowed.
        retry_after: u64,
        /// A fresh challenge, since each one is good for a single attempt.
        nonce: &'a str,
    },
    State {
        /// False while the OS is refusing synthetic input.
        input: bool,
        paused: bool,
        /// Size of the main screen, in the pixels that `Move` counts in.
        #[serde(skip_serializing_if = "Option::is_none")]
        screen: Option<(u32, u32)>,
    },
    Pong {
        ts: f64,
    },
    /// This device was removed on the computer.
    Removed,
}

/// Everything a phone needs to reach us from a secure page. See `rtc.rs`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointInfo {
    /// The secure page, which can use the phone's motion sensors.
    pub page: String,
    pub ip: String,
    pub port: u16,
    pub fingerprint: String,
    pub password: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DenyReason {
    WrongCode,
    LockedOut,
    UnknownDevice,
}

/// Clamp to a finite value within the accepted range.
pub fn clamp_delta(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(-MAX_DELTA, MAX_DELTA)
    } else {
        0.0
    }
}

/// Parse one frame. `None` means malformed, unknown, or over a limit.
pub fn parse(frame: &str) -> Option<ClientMessage> {
    if frame.len() > MAX_FRAME_BYTES {
        return None;
    }
    let message: ClientMessage = serde_json::from_str(frame).ok()?;
    match &message {
        ClientMessage::Input(InputMessage::Text { del, text })
            if *del > MAX_DELETE || text.chars().count() > MAX_TEXT_CHARS =>
        {
            None
        }
        _ => Some(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_each_kind_of_message() {
        assert_eq!(
            parse(r#"{"t":"move","dx":3,"dy":-4}"#),
            Some(ClientMessage::Input(InputMessage::Move {
                dx: 3.0,
                dy: -4.0
            }))
        );
        assert_eq!(
            parse(r#"{"t":"key","key":"c","mods":["meta"]}"#),
            Some(ClientMessage::Input(InputMessage::Key {
                key: "c".into(),
                mods: vec![Modifier::Meta]
            }))
        );
        assert_eq!(
            parse(r#"{"t":"zoomEnd"}"#),
            Some(ClientMessage::Input(InputMessage::ZoomEnd))
        );
        assert_eq!(
            parse(r#"{"t":"at","n":7,"x":-3,"y":40}"#),
            Some(ClientMessage::At {
                n: 7,
                x: -3.0,
                y: 40.0
            })
        );
        assert_eq!(
            parse(r#"{"t":"ping","ts":1.5}"#),
            Some(ClientMessage::Ping { ts: 1.5 })
        );
    }

    #[test]
    fn rejects_malformed_messages() {
        for frame in [
            "",
            "null",
            "[]",
            "{}",
            r#"{"t":"exec","cmd":"x"}"#,
            r#"{"t":"move","dx":"1","dy":0}"#,
            r#"{"t":"move","dx":1}"#,
            r#"{"t":"move","dx":1,"dy":1,"extra":true}"#,
            r#"{"t":"button","button":"evil","down":true}"#,
            r#"{"t":"key","key":"c","mods":["hyper"]}"#,
            r#"{"t":"text","del":-1,"text":"x"}"#,
        ] {
            assert_eq!(parse(frame), None, "accepted {frame}");
        }
    }

    #[test]
    fn enforces_text_limits() {
        let frame = |del: u32, n: usize| {
            serde_json::json!({ "t": "text", "del": del, "text": "é".repeat(n) }).to_string()
        };
        assert!(parse(&frame(0, MAX_TEXT_CHARS)).is_some());
        assert!(parse(&frame(0, MAX_TEXT_CHARS + 1)).is_none());
        assert!(parse(&frame(MAX_DELETE + 1, 0)).is_none());
    }

    #[test]
    fn clamps_deltas() {
        assert_eq!(clamp_delta(1e12), MAX_DELTA);
        assert_eq!(clamp_delta(-1e12), -MAX_DELTA);
        assert_eq!(clamp_delta(f64::NAN), 0.0);
        assert_eq!(clamp_delta(2.5), 2.5);
    }
}
