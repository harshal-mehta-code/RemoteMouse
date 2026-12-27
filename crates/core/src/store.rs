//! Paired devices and preferences, kept in one small JSON file.

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

/// Longest device name kept, in characters.
const MAX_NAME: usize = 40;
/// Long enough for a holiday, short enough that a lost phone does not stay a
/// key to this computer for good.
const FORGET_AFTER_DAYS: u32 = 30;
const DAY: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    /// Shared secret proving this device was paired. Never leaves this file.
    pub key: String,
    /// Unix seconds.
    pub paired_at: u64,
    pub last_seen: u64,
}

/// What lets a phone recognise this computer over WebRTC, and the password for
/// knocking. Kept so that a page left open still works after a restart.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RtcIdentity {
    pub certificate: String,
    pub private_key: String,
    pub password: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    devices: Vec<Device>,
    /// Network interface the user chose to advertise, if not automatic.
    interface: Option<String>,
    /// Forget devices that have not been used for this long. `None` is never.
    forget_after_days: Option<u32>,
    rtc: Option<RtcIdentity>,
}

impl Default for Data {
    fn default() -> Self {
        Self {
            devices: vec![],
            interface: None,
            forget_after_days: Some(FORGET_AFTER_DAYS),
            rtc: None,
        }
    }
}

pub struct Store {
    /// `None` keeps everything in memory, for tests.
    path: Option<PathBuf>,
    data: Data,
}

pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Store {
    /// Load from `path`. A missing or unreadable file means starting empty: the
    /// worst outcome is pairing again, which beats refusing to launch.
    pub fn open(path: Option<PathBuf>) -> Self {
        let data = path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|bytes| match serde_json::from_slice(&bytes) {
                Ok(data) => Some(data),
                Err(e) => {
                    eprintln!("RemoteMouse: ignoring unreadable settings: {e}");
                    None
                }
            })
            .unwrap_or_default();
        Self { path, data }
    }

    pub fn devices(&self) -> &[Device] {
        &self.data.devices
    }

    pub fn device(&self, id: &str) -> Option<&Device> {
        self.data.devices.iter().find(|d| d.id == id)
    }

    /// Add a device, numbering its name if another already uses it.
    pub fn add(&mut self, id: String, name: &str, key: String) {
        let name = self.unique_name(name);
        let now = unix_now();
        self.data.devices.push(Device {
            id,
            name,
            key,
            paired_at: now,
            last_seen: now,
        });
        self.save();
    }

    pub fn remove(&mut self, id: &str) {
        self.data.devices.retain(|d| d.id != id);
        self.save();
    }

    pub fn touch(&mut self, id: &str) {
        if let Some(device) = self.data.devices.iter_mut().find(|d| d.id == id) {
            device.last_seen = unix_now();
            self.save();
        }
    }

    pub fn forget_after_days(&self) -> Option<u32> {
        self.data.forget_after_days
    }

    pub fn set_forget_after_days(&mut self, days: Option<u32>) {
        self.data.forget_after_days = days;
        self.save();
    }

    /// Remove devices last used too long before `now`, in Unix seconds.
    /// Returns whether there were any.
    pub fn forget_unused(&mut self, now: u64) -> bool {
        let Some(days) = self.data.forget_after_days else {
            return false;
        };
        let limit = u64::from(days) * DAY;
        let before = self.data.devices.len();
        // Saturating, because a corrected clock can put `last_seen` ahead.
        self.data
            .devices
            .retain(|d| now.saturating_sub(d.last_seen) < limit);
        let changed = self.data.devices.len() != before;
        if changed {
            self.save();
        }
        changed
    }

    pub fn interface(&self) -> Option<&str> {
        self.data.interface.as_deref()
    }

    pub fn set_interface(&mut self, name: Option<String>) {
        self.data.interface = name;
        self.save();
    }

    /// This computer's WebRTC identity, made the first time it is needed.
    pub fn rtc_identity(&mut self) -> Option<RtcIdentity> {
        if self.data.rtc.is_none() {
            self.data.rtc = crate::rtc::new_identity();
            self.save();
        }
        self.data.rtc.clone()
    }

    fn unique_name(&self, name: &str) -> String {
        let cleaned: String = name
            .chars()
            .filter(|c| !c.is_control())
            .take(MAX_NAME)
            .collect();
        let base = match cleaned.trim() {
            "" => "Phone",
            trimmed => trimmed,
        };
        let taken = |n: &str| self.data.devices.iter().any(|d| d.name == n);
        if !taken(base) {
            return base.to_string();
        }
        (2..)
            .map(|i| format!("{base} {i}"))
            .find(|n| !taken(n))
            .expect("unbounded range")
    }

    fn save(&self) {
        if let Some(path) = &self.path {
            if let Err(e) = write_private(path, &self.data) {
                eprintln!("RemoteMouse: could not save settings: {e}");
            }
        }
    }
}

/// Write to a sibling file and rename over the original, so a crash cannot
/// leave a truncated file, readable only by the current user where supported.
fn write_private(path: &PathBuf, data: &Data) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension("tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp)?;
    file.write_all(&serde_json::to_vec_pretty(data)?)?;
    file.sync_all()?;
    std::fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_file(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("remotemouse-{}-{name}/s.json", std::process::id()))
    }

    #[test]
    fn survives_a_restart() {
        let path = temp_file("restart");
        let mut store = Store::open(Some(path.clone()));
        store.add("id1".into(), "iPhone", "k1".into());
        store.add("id2".into(), "iPhone", "k2".into());
        store.set_interface(Some("en0".into()));
        store.remove("id1");
        let certificate = store.rtc_identity().unwrap().certificate;

        let mut reopened = Store::open(Some(path.clone()));
        assert_eq!(reopened.rtc_identity().unwrap().certificate, certificate);
        assert_eq!(reopened.devices(), store.devices());
        assert_eq!(reopened.device("id2").unwrap().name, "iPhone 2");
        assert_eq!(reopened.interface(), Some("en0"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "keys must not be world-readable");
        }
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn tolerates_a_corrupt_file() {
        let path = temp_file("corrupt");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{ nope").unwrap();
        assert!(Store::open(Some(path.clone())).devices().is_empty());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn forgets_devices_nobody_uses() {
        let mut store = Store::open(None);
        store.add("old".into(), "Old", "k".into());
        store.add("new".into(), "New", "k".into());
        let now = store.device("new").unwrap().last_seen + 30 * DAY;
        store.data.devices[0].last_seen -= 1;
        store.data.devices[1].last_seen += 1;

        store.set_forget_after_days(None);
        assert!(!store.forget_unused(now), "never means never");
        store.set_forget_after_days(Some(30));
        assert!(store.forget_unused(now));
        assert!(store.device("old").is_none());
        assert!(store.device("new").is_some());
        assert!(!store.forget_unused(now), "nothing left to do");
        assert!(!store.forget_unused(0), "a clock set back forgets nobody");
    }

    #[test]
    fn the_time_limit_is_on_unless_turned_off() {
        let path = temp_file("limit");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, br#"{ "devices": [], "interface": null }"#).unwrap();
        let mut store = Store::open(Some(path.clone()));
        assert_eq!(store.forget_after_days(), Some(FORGET_AFTER_DAYS));
        store.set_forget_after_days(None);
        assert_eq!(Store::open(Some(path.clone())).forget_after_days(), None);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn cleans_names() {
        let mut store = Store::open(None);
        store.add("1".into(), " \n\t ", "k".into());
        store.add("2".into(), &"x".repeat(500), "k".into());
        assert_eq!(store.device("1").unwrap().name, "Phone");
        assert_eq!(store.device("2").unwrap().name.len(), MAX_NAME);
    }
}
