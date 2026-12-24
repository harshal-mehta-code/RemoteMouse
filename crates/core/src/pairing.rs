//! Pairing codes, challenge–response proofs, and brute-force throttling.
//!
//! The page is served over plain HTTP, so anyone on the same network can read
//! traffic. Codes and device keys are therefore never sent: each side proves it
//! knows the secret by HMAC-ing a one-time challenge, and both derive the
//! long-lived device key locally. The QR secret travels in the URL fragment,
//! which browsers do not send to the server.
//!
//! What this does not do, and the README says so:
//! - Hide input. Someone capturing traffic can read keystrokes.
//! - Protect a PIN pairing that was captured. Six digits can be tried offline
//!   against the proof, which yields the device key. The QR secret is 128 bits,
//!   so pairing by scanning does not have this weakness.

use hmac::{Hmac, Mac};
use rand::RngExt;
use sha2::Sha256;
use std::collections::HashMap;
use std::time::{Duration, Instant};

type HmacSha256 = Hmac<Sha256>;

/// Failed attempts allowed from one address before it is locked out.
const MAX_ATTEMPTS: u32 = 5;
/// First lockout; doubles each time the same address earns another.
const BASE_LOCKOUT: Duration = Duration::from_secs(30);
const MAX_LOCKOUT: Duration = Duration::from_secs(15 * 60);
/// Cap on tracked addresses, so spoofed clients cannot grow the map forever.
const MAX_TRACKED: usize = 1024;

pub fn random_hex(bytes: usize) -> String {
    let mut rng = rand::rng();
    (0..bytes)
        .map(|_| format!("{:02x}", rng.random::<u8>()))
        .collect()
}

fn random_pin() -> String {
    format!("{:06}", rand::rng().random_range(0..1_000_000u32))
}

fn mac(secret: &str, message: &str) -> HmacSha256 {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC takes any key length");
    mac.update(message.as_bytes());
    mac
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

/// Constant-time check that `proof` is the HMAC of `message` under `secret`.
fn verify(secret: &str, message: &str, proof: &str) -> bool {
    from_hex(proof).is_some_and(|p| mac(secret, message).verify_slice(&p).is_ok())
}

pub fn verify_pair(secret: &str, server_nonce: &str, client_nonce: &str, proof: &str) -> bool {
    verify(
        secret,
        &format!("pair/{server_nonce}/{client_nonce}"),
        proof,
    )
}

pub fn verify_resume(key: &str, server_nonce: &str, id: &str, proof: &str) -> bool {
    verify(key, &format!("resume/{server_nonce}/{id}"), proof)
}

/// The device key both sides compute after a successful pairing.
pub fn device_key(secret: &str, server_nonce: &str, client_nonce: &str) -> String {
    let message = format!("device/{server_nonce}/{client_nonce}");
    to_hex(&mac(secret, &message).finalize().into_bytes())
}

/// The codes currently shown on the computer. Each works once.
pub struct Codes {
    pub pin: String,
    pub qr: String,
}

impl Default for Codes {
    fn default() -> Self {
        Self {
            pin: random_pin(),
            qr: random_hex(16),
        }
    }
}

#[derive(Default)]
struct Attempts {
    failures: u32,
    lockouts: u32,
    locked_until: Option<Instant>,
}

/// Failed attempts, keyed by address so that reconnecting does not reset them.
#[derive(Default)]
pub struct Throttle {
    records: HashMap<String, Attempts>,
}

impl Throttle {
    /// Time left before `address` may try again, or `None` if it may now.
    pub fn retry_after(&self, address: &str, now: Instant) -> Option<Duration> {
        self.records
            .get(address)?
            .locked_until?
            .checked_duration_since(now)
            .filter(|d| !d.is_zero())
    }

    /// Record a failure. Returns the lockout it triggered, if any.
    pub fn fail(&mut self, address: &str, now: Instant) -> Option<Duration> {
        if self.records.len() >= MAX_TRACKED && !self.records.contains_key(address) {
            self.records
                .retain(|_, r| r.locked_until.is_some_and(|t| t > now));
        }
        let record = self.records.entry(address.to_string()).or_default();
        record.failures += 1;
        if record.failures < MAX_ATTEMPTS {
            return None;
        }
        let lockout = BASE_LOCKOUT
            .saturating_mul(2u32.saturating_pow(record.lockouts.min(16)))
            .min(MAX_LOCKOUT);
        record.failures = 0;
        record.lockouts += 1;
        record.locked_until = Some(now + lockout);
        Some(lockout)
    }

    pub fn succeed(&mut self, address: &str) {
        self.records.remove(address);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same vectors are asserted in `tests/unit/proof.test.ts`, which is
    /// what keeps the Rust and TypeScript implementations in agreement.
    #[test]
    fn matches_shared_vectors() {
        assert_eq!(
            device_key("123456", "aa", "bb"),
            to_hex(&mac("123456", "device/aa/bb").finalize().into_bytes())
        );
        // RFC 4231, test case 2.
        assert_eq!(
            to_hex(
                &mac("Jefe", "what do ya want for nothing?")
                    .finalize()
                    .into_bytes()
            ),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn proofs_are_bound_to_secret_and_challenge() {
        let proof = to_hex(&mac("123456", "pair/s1/c1").finalize().into_bytes());
        assert!(verify_pair("123456", "s1", "c1", &proof));
        assert!(!verify_pair("123457", "s1", "c1", &proof), "wrong code");
        assert!(!verify_pair("123456", "s2", "c1", &proof), "replayed");
        assert!(!verify_pair("123456", "s1", "c1", "zz"), "not hex");
        assert!(!verify_pair("123456", "s1", "c1", ""), "empty");
        assert!(
            !verify_pair("123456", "s1", "c1", &proof[..32]),
            "truncated"
        );
        assert!(!verify_pair("123456", "s1", "c1", "éé"), "multi-byte");
    }

    #[test]
    fn throttle_locks_out_and_escalates() {
        let mut throttle = Throttle::default();
        let mut now = Instant::now();
        let mut lockouts = vec![];
        for _ in 0..3 {
            for _ in 0..MAX_ATTEMPTS - 1 {
                assert_eq!(throttle.fail("a", now), None);
                assert_eq!(throttle.retry_after("a", now), None);
            }
            let lockout = throttle.fail("a", now).expect("fifth failure locks out");
            assert_eq!(throttle.retry_after("a", now), Some(lockout));
            assert_eq!(throttle.retry_after("b", now), None, "others unaffected");
            lockouts.push(lockout.as_secs());
            now += lockout;
            assert_eq!(throttle.retry_after("a", now), None);
        }
        assert_eq!(lockouts, [30, 60, 120]);

        throttle.succeed("a");
        for _ in 0..MAX_ATTEMPTS - 1 {
            throttle.fail("a", now);
        }
        assert_eq!(throttle.fail("a", now).unwrap().as_secs(), 30, "reset");
    }

    #[test]
    fn pins_are_six_digits() {
        for _ in 0..200 {
            let pin = Codes::default().pin;
            assert!(pin.len() == 6 && pin.bytes().all(|b| b.is_ascii_digit()));
        }
    }
}
