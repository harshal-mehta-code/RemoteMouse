//! Paired devices and preferences, kept in one small JSON file.

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

/// Longest device name kept, in characters.
const MAX_NAME: usize = 40;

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

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Data {
    devices: Vec<Device>,
    /// Network interface the user chose to advertise, if not automatic.
    interface: Option<String>,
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

    pub fn interface(&self) -> Option<&str> {
        self.data.interface.as_deref()
    }

    pub fn set_interface(&mut self, name: Option<String>) {
        self.data.interface = name;
        self.save();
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

        let reopened = Store::open(Some(path.clone()));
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
    fn cleans_names() {
        let mut store = Store::open(None);
        store.add("1".into(), " \n\t ", "k".into());
        store.add("2".into(), &"x".repeat(500), "k".into());
        assert_eq!(store.device("1").unwrap().name, "Phone");
        assert_eq!(store.device("2").unwrap().name.len(), MAX_NAME);
    }
}
