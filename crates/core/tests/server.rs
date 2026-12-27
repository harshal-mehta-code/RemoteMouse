//! Exercises the server the way a phone does: over a real socket.

use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use remotemouse_core::host::Host;
use remotemouse_core::input::{Input, RecordingDriver};
use remotemouse_core::server;
use remotemouse_core::store::{unix_now, Store};
use serde_json::{json, Value};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

const WAIT: Duration = Duration::from_secs(5);

fn hmac(secret: &str, message: &str) -> String {
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(message.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct Computer {
    host: Arc<Host>,
    port: u16,
    input: Receiver<String>,
}

impl Computer {
    async fn start() -> Self {
        let (tx, input) = channel();
        let driver = Input::start(move |_| Ok(RecordingDriver(tx.clone())));
        let host = Arc::new(Host::new(driver, Store::open(None)));
        let listener = server::bind(0).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut changes = host.watch();
        tokio::spawn(server::serve(host.clone(), listener));
        // Wait for everything that starts in the background. The first change is
        // the server reporting that it is listening, and until input is ready
        // phones can get an extra `state` message at any moment.
        changes.changed().await.unwrap();
        host.input.watch_ready().wait_for(|r| *r).await.unwrap();
        Self { host, port, input }
    }

    fn next_input(&self) -> String {
        self.input.recv_timeout(WAIT).expect("input event")
    }

    fn qr_secret(&self) -> String {
        let link = self.host.pairing_link().expect("a network address");
        link.split_once("/#").unwrap().1.to_string()
    }
}

struct Phone {
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
    nonce: String,
}

impl Phone {
    async fn connect(computer: &Computer) -> Self {
        let url = format!("ws://127.0.0.1:{}/ws", computer.port);
        let (ws, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        let mut phone = Self {
            ws,
            nonce: String::new(),
        };
        let hello = phone.expect("hello").await;
        phone.nonce = hello["nonce"].as_str().unwrap().into();
        phone
    }

    async fn send(&mut self, message: Value) {
        self.ws
            .send(Message::text(message.to_string()))
            .await
            .unwrap();
    }

    async fn next(&mut self) -> Option<Value> {
        loop {
            match tokio::time::timeout(WAIT, self.ws.next())
                .await
                .expect("a message")
            {
                Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).ok(),
                Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                Some(Ok(_)) => {}
            }
        }
    }

    async fn expect(&mut self, kind: &str) -> Value {
        let message = self.next().await.expect("connection still open");
        assert_eq!(message["t"], kind, "{message}");
        if let Some(nonce) = message["nonce"].as_str() {
            self.nonce = nonce.into();
        }
        message
    }

    async fn try_pair(&mut self, method: &str, secret: &str) {
        let proof = hmac(secret, &format!("pair/{}/c0", self.nonce));
        self.send(
            json!({ "t": "pair", "method": method, "name": "iPhone", "nonce": "c0", "proof": proof }),
        )
        .await;
    }

    /// Pair and return the credentials a phone would store.
    async fn pair(&mut self, method: &str, secret: &str) -> (String, String) {
        let key = hmac(secret, &format!("device/{}/c0", self.nonce));
        self.try_pair(method, secret).await;
        let id = self.expect("paired").await["id"].as_str().unwrap().into();
        self.expect("ready").await;
        self.expect("state").await;
        (id, key)
    }

    async fn resume(&mut self, (id, key): &(String, String)) {
        let proof = hmac(key, &format!("resume/{}/{id}", self.nonce));
        self.send(json!({ "t": "resume", "id": id, "proof": proof }))
            .await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn pairs_by_pin_then_resumes_without_it() {
    let computer = Computer::start().await;
    let pin = computer.host.snapshot().pin;
    let mut phone = Phone::connect(&computer).await;
    let credentials = phone.pair("pin", &pin).await;

    phone.send(json!({ "t": "move", "dx": 4, "dy": -2 })).await;
    assert_eq!(computer.next_input(), "move 4 -2");
    assert_ne!(computer.host.snapshot().pin, pin, "a PIN works only once");
    assert!(computer.host.snapshot().devices[0].connected);
    drop(phone);

    let mut phone = Phone::connect(&computer).await;
    phone.resume(&credentials).await;
    phone.expect("ready").await;
    phone.expect("state").await;
    phone.send(json!({ "t": "key", "key": "enter" })).await;
    assert_eq!(computer.next_input(), "key enter");
}

#[tokio::test(flavor = "multi_thread")]
async fn pairs_by_qr_once() {
    let computer = Computer::start().await;
    let secret = computer.qr_secret();
    Phone::connect(&computer).await.pair("qr", &secret).await;

    let mut second = Phone::connect(&computer).await;
    for _ in 0..8 {
        second.try_pair("qr", &secret).await;
        let denied = second.expect("denied").await;
        assert_eq!(denied["reason"], "wrongCode", "stale QR never locks out");
    }
    second.pair("qr", &computer.qr_secret()).await;
    let names: Vec<String> = computer
        .host
        .snapshot()
        .devices
        .into_iter()
        .map(|d| d.name)
        .collect();
    assert!(names.contains(&"iPhone".into()) && names.contains(&"iPhone 2".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn ignores_input_until_paired() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    phone.send(json!({ "t": "move", "dx": 1, "dy": 1 })).await;
    phone.send(json!({ "t": "ping", "ts": 7 })).await;
    assert_eq!(phone.expect("pong").await["ts"], 7.0);
    assert!(computer.input.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_captured_proof_cannot_be_replayed() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    let pin = computer.host.snapshot().pin;
    let (id, key) = phone.pair("pin", &pin).await;

    let mut eavesdropped = Phone::connect(&computer).await;
    let proof = hmac(&key, &format!("resume/{}/{id}", eavesdropped.nonce));
    let replay = json!({ "t": "resume", "id": id, "proof": proof });
    eavesdropped.send(replay.clone()).await;
    eavesdropped.expect("ready").await;

    let mut attacker = Phone::connect(&computer).await;
    attacker.send(replay).await;
    assert_eq!(attacker.expect("denied").await["reason"], "unknownDevice");
}

#[tokio::test(flavor = "multi_thread")]
async fn wrong_pins_lock_out_across_connections_and_retire_the_pin() {
    let computer = Computer::start().await;
    let pin = computer.host.snapshot().pin;
    let wrong = if pin == "000000" { "000001" } else { "000000" };
    for attempt in 1..=5 {
        let mut phone = Phone::connect(&computer).await;
        phone.try_pair("pin", wrong).await;
        let denied = phone.expect("denied").await;
        let expected = if attempt < 5 {
            "wrongCode"
        } else {
            "lockedOut"
        };
        assert_eq!(denied["reason"], expected, "attempt {attempt}");
    }
    let current = computer.host.snapshot().pin;
    assert_ne!(current, pin);

    let mut phone = Phone::connect(&computer).await;
    phone.try_pair("pin", &current).await;
    let denied = phone.expect("denied").await;
    assert_eq!(
        denied["reason"], "lockedOut",
        "even the right PIN must wait"
    );
    assert!(denied["retryAfter"].as_u64().unwrap() > 0);

    // The QR code is still a way in for the person sitting at the computer.
    phone.pair("qr", &computer.qr_secret()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn losing_the_phone_releases_the_mouse_button() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    let pin = computer.host.snapshot().pin;
    phone.pair("pin", &pin).await;
    phone
        .send(json!({ "t": "button", "button": "left", "down": true }))
        .await;
    assert_eq!(computer.next_input(), "left down");
    drop(phone);
    assert_eq!(computer.next_input(), "left up");
}

#[tokio::test(flavor = "multi_thread")]
async fn pausing_lets_go_drops_input_and_tells_the_phone() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    let pin = computer.host.snapshot().pin;
    phone.pair("pin", &pin).await;
    phone
        .send(json!({ "t": "button", "button": "left", "down": true }))
        .await;
    assert_eq!(computer.next_input(), "left down");

    computer.host.set_paused(true);
    assert_eq!(phone.expect("state").await["paused"], true);
    assert_eq!(computer.next_input(), "left up", "nothing stays held");
    phone.send(json!({ "t": "move", "dx": 1, "dy": 1 })).await;
    phone.send(json!({ "t": "ping", "ts": 0 })).await;
    phone.expect("pong").await;

    computer.host.set_paused(false);
    assert_eq!(phone.expect("state").await["paused"], false);
    phone.send(json!({ "t": "move", "dx": 2, "dy": 2 })).await;
    assert_eq!(computer.next_input(), "move 2 2");
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_a_device_cuts_it_off() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    let pin = computer.host.snapshot().pin;
    let credentials = phone.pair("pin", &pin).await;
    computer.host.forget(&credentials.0);
    phone.expect("removed").await;
    assert_eq!(phone.next().await, None, "connection closed");

    let mut phone = Phone::connect(&computer).await;
    phone.resume(&credentials).await;
    assert_eq!(phone.expect("denied").await["reason"], "unknownDevice");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_unused_for_too_long_has_to_pair_again() {
    const DAY: u64 = 24 * 60 * 60;
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    let credentials = phone.pair("qr", &computer.qr_secret()).await;

    computer.host.forget_unused(unix_now() + 29 * DAY);
    phone.send(json!({ "t": "ping", "ts": 0 })).await;
    phone.expect("pong").await;

    computer.host.forget_unused(unix_now() + 31 * DAY);
    phone.expect("removed").await;
    let mut phone = Phone::connect(&computer).await;
    phone.resume(&credentials).await;
    assert_eq!(phone.expect("denied").await["reason"], "unknownDevice");
}

#[tokio::test(flavor = "multi_thread")]
async fn new_codes_replace_the_old_ones_but_keep_paired_phones() {
    let computer = Computer::start().await;
    let mut paired = Phone::connect(&computer).await;
    let credentials = paired.pair("qr", &computer.qr_secret()).await;

    let (pin, secret) = (computer.host.snapshot().pin, computer.qr_secret());
    computer.host.renew_codes();
    let new_pin = computer.host.snapshot().pin;
    assert_ne!(computer.qr_secret(), secret);

    let mut phone = Phone::connect(&computer).await;
    phone.try_pair("qr", &secret).await;
    assert_eq!(phone.expect("denied").await["reason"], "wrongCode");
    // One time in a million the new PIN is the same.
    if new_pin != pin {
        phone.try_pair("pin", &pin).await;
        assert_eq!(phone.expect("denied").await["reason"], "wrongCode");
    }
    phone.pair("pin", &new_pin).await;

    let mut returning = Phone::connect(&computer).await;
    returning.resume(&credentials).await;
    returning.expect("ready").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_can_only_unpair_itself() {
    let computer = Computer::start().await;
    let mut phones = vec![];
    for _ in 0..2 {
        let mut phone = Phone::connect(&computer).await;
        let pin = computer.host.snapshot().pin;
        let credentials = phone.pair("pin", &pin).await;
        phones.push((phone, credentials));
    }
    let mut stranger = Phone::connect(&computer).await;
    stranger.send(json!({ "t": "unpair" })).await;
    stranger.send(json!({ "t": "ping", "ts": 0 })).await;
    stranger.expect("pong").await;
    assert_eq!(computer.host.snapshot().devices.len(), 2);

    let (mut leaving, _) = phones.remove(0);
    leaving.send(json!({ "t": "unpair" })).await;
    while leaving.next().await.is_some() {}
    let left = computer.host.snapshot().devices;
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].id, phones[0].1 .0);
}

#[tokio::test(flavor = "multi_thread")]
async fn refuses_other_websites() {
    let computer = Computer::start().await;
    let mut request = format!("ws://127.0.0.1:{}/ws", computer.port)
        .into_client_request()
        .unwrap();
    request
        .headers_mut()
        .insert("Origin", "https://evil.example".parse().unwrap());
    assert!(tokio_tungstenite::connect_async(request).await.is_err());

    let status = |host: &'static str, path: &'static str| {
        let port = computer.port;
        async move {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let request =
                format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).await.unwrap();
            response[9..12].to_string()
        }
    };
    assert_eq!(status("evil.example", "/").await, "421");
    for path in [
        "/../Cargo.toml",
        "/../../Cargo.toml",
        "/%2e%2e/%2e%2e/Cargo.toml",
        "/..%2f..%2fCargo.toml",
        "//etc/passwd",
        "/nope",
    ] {
        assert_eq!(status("127.0.0.1", path).await, "404", "{path}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn positions_survive_loss_and_reordering() {
    let computer = Computer::start().await;
    let mut phone = Phone::connect(&computer).await;
    phone.pair("qr", &computer.qr_secret()).await;

    // The third is lost, and the second turns up after the fourth.
    for (n, x, y) in [(1, 5, 0), (4, 9, -6), (2, 7, -2), (5, 9, -6)] {
        phone
            .send(json!({ "t": "at", "n": n, "x": x, "y": y }))
            .await;
    }
    phone.send(json!({ "t": "key", "key": "enter" })).await;
    let (mut x, mut y) = (0, 0);
    loop {
        let line = computer.next_input();
        let Some(step) = line.strip_prefix("move ") else {
            assert_eq!(line, "key enter");
            break;
        };
        let (dx, dy) = step.split_once(' ').unwrap();
        x += dx.parse::<i32>().unwrap();
        y += dy.parse::<i32>().unwrap();
    }
    assert_eq!((x, y), (9, -6));
}
