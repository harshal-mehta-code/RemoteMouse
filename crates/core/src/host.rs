//! State shared by the network server and the desktop window.

use crate::input::{Input, SessionId};
use crate::lock;
use crate::net::{self, Address};
use crate::pairing::{device_key, random_hex, verify_pair, verify_resume, Codes, Throttle};
use crate::protocol::{DenyReason, PairMethod, PointInfo};
use crate::store::{unix_now, RtcIdentity, Store};
use qrcode::{Color, EcLevel, QrCode};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// The phone page again, but on the web, because browsers only share motion
/// sensors with pages served over HTTPS. It holds nothing and is told nothing:
/// what follows the `#` stays in the phone. Published by `pages.yml`.
const POINT_PAGE: &str = "https://harshal-mehta-code.github.io/RemoteMouse/3/";

pub struct Host {
    pub name: String,
    pub os: &'static str,
    pub input: Input,
    store: Mutex<Store>,
    codes: Mutex<Codes>,
    throttle: Mutex<Throttle>,
    /// Live, authenticated connections and the device behind each.
    sessions: Mutex<HashMap<SessionId, String>>,
    next_session: AtomicU64,
    paused: AtomicBool,
    point_page: String,
    /// Certificate fingerprint and UDP port, once listening for WebRTC.
    rtc: Mutex<Option<(String, u16)>>,
    server: Mutex<ServerStatus>,
    /// Bumped whenever anything a window or a phone displays has changed.
    revision: watch::Sender<u64>,
}

#[derive(Debug, Clone, Default)]
pub enum ServerStatus {
    #[default]
    Starting,
    Listening(u16),
    Failed(String),
}

pub struct Denial {
    pub reason: DenyReason,
    pub retry_after: Duration,
}

impl From<DenyReason> for Denial {
    fn from(reason: DenyReason) -> Self {
        Self {
            reason,
            retry_after: Duration::ZERO,
        }
    }
}

/// Everything the desktop window shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub host_name: String,
    pub os: &'static str,
    pub version: &'static str,
    /// Address to type by hand, without the QR secret.
    pub url: Option<String>,
    pub qr: Option<Qr>,
    pub pin: String,
    pub error: Option<String>,
    pub addresses: Vec<Address>,
    /// Interface behind `url`.
    pub interface: Option<String>,
    pub devices: Vec<DeviceView>,
    /// Days without use after which a device is forgotten; `None` is never.
    pub forget_after_days: Option<u32>,
    pub paused: bool,
    pub input_ready: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub connected: bool,
    pub last_seen: u64,
}

/// A QR code as rows of modules, so the window can draw it in its own style.
#[derive(Debug, Serialize)]
pub struct Qr {
    pub size: usize,
    /// Row-major, `1` for dark.
    pub modules: String,
}

impl Qr {
    fn encode(text: &str) -> Option<Self> {
        let code = QrCode::with_error_correction_level(text, EcLevel::M).ok()?;
        Some(Self {
            size: code.width(),
            modules: code
                .to_colors()
                .into_iter()
                .map(|c| if c == Color::Dark { '1' } else { '0' })
                .collect(),
        })
    }
}

impl Host {
    pub fn new(input: Input, store: Store) -> Self {
        Self {
            name: whoami::devicename(),
            os: match std::env::consts::OS {
                "macos" => "mac",
                "windows" => "windows",
                _ => "linux",
            },
            input,
            store: Mutex::new(store),
            codes: Mutex::default(),
            throttle: Mutex::default(),
            sessions: Mutex::default(),
            next_session: AtomicU64::new(1),
            paused: AtomicBool::new(false),
            point_page: POINT_PAGE.into(),
            rtc: Mutex::default(),
            server: Mutex::default(),
            revision: watch::channel(0).0,
        }
    }

    /// Use a different secure page, for tests.
    pub fn with_point_page(mut self, page: String) -> Self {
        self.point_page = page;
        self
    }

    pub fn rtc_identity(&self) -> Option<RtcIdentity> {
        lock(&self.store).rtc_identity()
    }

    pub fn set_rtc(&self, fingerprint: String, port: u16) {
        *lock(&self.rtc) = Some((fingerprint, port));
    }

    /// The origin of the secure page.
    pub fn point_origin(&self) -> &str {
        let after_scheme = self.point_page.find("://").map_or(0, |i| i + 3);
        let end = self.point_page[after_scheme..].find('/');
        &self.point_page[..end.map_or(self.point_page.len(), |i| after_scheme + i)]
    }

    pub fn point_info(&self) -> Option<PointInfo> {
        let (fingerprint, port) = lock(&self.rtc).clone()?;
        let addresses = net::addresses();
        let mut store = lock(&self.store);
        let ip = net::select(&addresses, store.interface())?.ip;
        Some(PointInfo {
            page: self.point_page.clone(),
            ip: ip.to_string(),
            port,
            fingerprint,
            password: store.rtc_identity()?.password,
        })
    }

    pub fn watch(&self) -> watch::Receiver<u64> {
        self.revision.subscribe()
    }

    pub fn notify(&self) {
        self.revision.send_modify(|n| *n += 1);
    }

    pub fn snapshot(&self) -> Snapshot {
        let addresses = net::addresses();
        let store = lock(&self.store);
        let codes = lock(&self.codes);
        let sessions = lock(&self.sessions);
        let server = lock(&self.server).clone();

        let selected = net::select(&addresses, store.interface()).cloned();
        let (url, error) = match (&server, &selected) {
            (ServerStatus::Failed(message), _) => (None, Some(message.clone())),
            (ServerStatus::Starting, _) => (None, None),
            (ServerStatus::Listening(port), Some(a)) => {
                (Some(format!("http://{}:{port}", a.ip)), None)
            }
            (ServerStatus::Listening(_), None) => (
                None,
                Some("This computer isn’t on a network. Connect to Wi-Fi to continue.".into()),
            ),
        };

        let mut devices: Vec<DeviceView> = store
            .devices()
            .iter()
            .map(|d| DeviceView {
                id: d.id.clone(),
                name: d.name.clone(),
                connected: sessions.values().any(|id| *id == d.id),
                last_seen: d.last_seen,
            })
            .collect();
        devices.sort_by_key(|d| (!d.connected, std::cmp::Reverse(d.last_seen)));

        Snapshot {
            host_name: self.name.clone(),
            os: self.os,
            version: env!("CARGO_PKG_VERSION"),
            qr: url
                .as_ref()
                .and_then(|url| Qr::encode(&pairing_link(url, &codes))),
            url,
            pin: codes.pin.clone(),
            error,
            interface: selected.map(|a| a.interface),
            addresses,
            devices,
            forget_after_days: store.forget_after_days(),
            paused: self.is_paused(),
            input_ready: self.input.is_ready(),
        }
    }

    /// The link inside the QR code. Anyone holding it can pair once.
    pub fn pairing_link(&self) -> Option<String> {
        let url = self.snapshot().url?;
        Some(pairing_link(&url, &lock(&self.codes)))
    }

    pub fn set_server(&self, status: ServerStatus) {
        *lock(&self.server) = status;
        self.notify();
    }

    pub fn has_devices(&self) -> bool {
        !lock(&self.store).devices().is_empty()
    }

    // --- Things the user does in the window ------------------------------

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    /// Ignore all input from phones, without disconnecting them. Each
    /// connection lets go of what it holds when it notices.
    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Relaxed);
        self.notify();
    }

    /// Unpair a device. Its open connections notice through [`Self::watch`].
    pub fn forget(&self, id: &str) {
        lock(&self.store).remove(id);
        self.notify();
    }

    /// Replace the PIN and QR code, for when someone else may have seen them.
    /// Phones that are already paired are not affected.
    pub fn renew_codes(&self) {
        *lock(&self.codes) = Codes::default();
        self.notify();
    }

    pub fn set_forget_after_days(&self, days: Option<u32>) {
        lock(&self.store).set_forget_after_days(days);
        self.forget_unused(unix_now());
        self.notify();
    }

    /// Unpair devices that have gone unused for longer than the user allows.
    /// `now` is in Unix seconds.
    pub fn forget_unused(&self, now: u64) {
        // Not in the condition, which would hold the lock while notifying.
        let changed = lock(&self.store).forget_unused(now);
        if changed {
            self.notify();
        }
    }

    pub fn set_interface(&self, name: Option<String>) {
        lock(&self.store).set_interface(name);
        self.notify();
    }

    // --- Things phones do ------------------------------------------------

    /// Check a pairing proof and, if it holds, remember the device.
    /// Returns the new device's ID.
    pub fn pair(
        &self,
        address: &str,
        method: PairMethod,
        name: &str,
        server_nonce: &str,
        client_nonce: &str,
        proof: &str,
    ) -> Result<String, Denial> {
        let now = Instant::now();
        let mut throttle = lock(&self.throttle);
        let mut codes = lock(&self.codes);

        let secret = match method {
            PairMethod::Qr => codes.qr.clone(),
            PairMethod::Pin => {
                if let Some(retry_after) = throttle.retry_after(address, now) {
                    return Err(Denial {
                        reason: DenyReason::LockedOut,
                        retry_after,
                    });
                }
                codes.pin.clone()
            }
        };

        if !verify_pair(&secret, server_nonce, client_nonce, proof) {
            // The QR secret cannot be guessed, so a failure there only means an
            // old code was scanned. It should not count towards a lockout.
            if method == PairMethod::Pin {
                if let Some(retry_after) = throttle.fail(address, now) {
                    // Retiring the PIN means guesses spread over several
                    // addresses never add up against the same one.
                    codes.pin = Codes::default().pin;
                    self.notify();
                    return Err(Denial {
                        reason: DenyReason::LockedOut,
                        retry_after,
                    });
                }
            }
            return Err(DenyReason::WrongCode.into());
        }

        throttle.succeed(address);
        *codes = Codes::default();
        // `snapshot` locks the store before the codes; never hold both here.
        drop(codes);
        let id = random_hex(8);
        let key = device_key(&secret, server_nonce, client_nonce);
        lock(&self.store).add(id.clone(), name, key);
        self.notify();
        Ok(id)
    }

    /// Check that a returning device still holds its key.
    pub fn resume(&self, id: &str, server_nonce: &str, proof: &str) -> Result<(), Denial> {
        // The computer may have been asleep since the last regular check.
        self.forget_unused(unix_now());
        let mut store = lock(&self.store);
        match store.device(id) {
            Some(device) if verify_resume(&device.key, server_nonce, id, proof) => {
                store.touch(id);
                Ok(())
            }
            _ => Err(DenyReason::UnknownDevice.into()),
        }
    }

    /// Note that a device is in use right now.
    pub fn touch(&self, id: &str) {
        lock(&self.store).touch(id);
    }

    pub fn is_paired(&self, id: &str) -> bool {
        lock(&self.store).device(id).is_some()
    }

    /// Track an authenticated connection until the returned guard is dropped,
    /// at which point anything it was holding down is released.
    pub fn begin_session(&self, device: &str) -> Session<'_> {
        let id = self.next_session.fetch_add(1, Ordering::Relaxed);
        lock(&self.sessions).insert(id, device.to_string());
        self.notify();
        Session {
            host: self,
            id,
            device: device.to_string(),
        }
    }
}

fn pairing_link(url: &str, codes: &Codes) -> String {
    format!("{url}/#{}", codes.qr)
}

pub struct Session<'a> {
    host: &'a Host,
    pub id: SessionId,
    pub device: String,
}

impl Drop for Session<'_> {
    fn drop(&mut self) {
        self.host.input.release(self.id);
        lock(&self.host.sessions).remove(&self.id);
        self.host.notify();
    }
}
