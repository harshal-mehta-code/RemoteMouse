//! A second way in, for pages served over HTTPS.
//!
//! Browsers only share motion sensors with secure pages, and secure pages may
//! not open a plain WebSocket to a local address. They may open a WebRTC data
//! channel, which is encrypted and goes straight to this computer.
//!
//! WebRTC normally needs a third party to introduce the two sides. Here the
//! phone already has everything it needs, from a page this computer served: the
//! address, the fingerprint of our certificate, and a password. It writes our
//! half of the introduction itself, and we learn its half from its first packet.
//! We cannot check *its* certificate, but do not need to: phones prove who they
//! are with their pairing key, exactly as they do over the WebSocket.

use crate::host::Host;
use crate::server::{Connection, Link};
use crate::store::RtcIdentity;
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::channel::{ChannelConfig, ChannelId, Reliability};
use str0m::config::{CryptoProvider, DtlsCert, Fingerprint};
use str0m::ice::{IceCreds, StunMessage};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc, RtcConfig};
use tokio::net::UdpSocket;
use tokio::sync::mpsc::{channel, unbounded_channel, Sender, UnboundedSender};

/// Name for our side of the connection. Not a secret; the password is.
/// `web/phone/links.ts` uses the same one.
const USER: &str = "remotemouse";
const MAX_PEERS: usize = 32;
/// Time to finish connecting. Phones try from several addresses and use one.
const HANDSHAKE: Duration = Duration::from_secs(10);
/// How long a connection we ended stays around to deliver its last words.
const FAREWELL: Duration = Duration::from_secs(1);
/// Messages waiting for a connection. It only ever hands them on, so a full
/// queue means something is very wrong.
const QUEUE: usize = 1024;

/// Text for one phone. `None` ends the connection.
type Outgoing = (u64, Option<String>);

/// What a connection needs to answer its phone.
pub struct RtcReply {
    peer: u64,
    out: UnboundedSender<Outgoing>,
}

impl RtcReply {
    /// Returns whether there is still anyone to send it to.
    pub fn send(&self, text: String) -> bool {
        self.out.send((self.peer, Some(text))).is_ok()
    }
}

impl Drop for RtcReply {
    fn drop(&mut self) {
        let _ = self.out.send((self.peer, None));
    }
}

struct Peer {
    id: u64,
    rtc: Rtc,
    /// Reliable and in order, like the WebSocket.
    control: ChannelId,
    session: Option<Sender<String>>,
    expires: Option<Instant>,
}

pub fn new_identity() -> Option<RtcIdentity> {
    let cert = str0m::crypto::from_feature_flags()
        .dtls_provider
        .generate_certificate()?;
    Some(RtcIdentity {
        certificate: hex(&cert.certificate),
        private_key: hex(&cert.private_key),
        password: crate::pairing::random_hex(16),
    })
}

struct Endpoint {
    crypto: Arc<CryptoProvider>,
    cert: DtlsCert,
    creds: IceCreds,
    /// Stands in for whichever of our addresses a packet was sent to. It is
    /// only ever compared with itself; the OS picks the real one for replies.
    local: SocketAddr,
}

impl Endpoint {
    fn new(identity: &RtcIdentity, port: u16) -> Option<Self> {
        Some(Self {
            crypto: Arc::new(str0m::crypto::from_feature_flags()),
            cert: DtlsCert {
                certificate: unhex(&identity.certificate)?,
                private_key: unhex(&identity.private_key)?,
            },
            creds: IceCreds {
                ufrag: USER.into(),
                pass: identity.password.clone(),
            },
            local: (Ipv4Addr::new(192, 0, 2, 1), port).into(),
        })
    }

    fn fingerprint(&self) -> String {
        hex(&self.crypto.sha256_provider.sha256(&self.cert.certificate))
    }

    /// Whether this is a phone knocking that knows our password, and if so the
    /// name it goes by.
    fn greeting(&self, packet: &[u8]) -> Option<String> {
        let message = StunMessage::parse(packet).ok()?;
        let (ours, theirs) = message.split_username()?;
        let known = ours == USER
            && message.is_binding_request()
            && message.verify(self.creds.pass.as_bytes(), |key, data| {
                self.crypto.sha1_hmac_provider.sha1_hmac(key, data)
            });
        known.then(|| theirs.to_string())
    }

    fn accept(&self, id: u64, from: SocketAddr, name: String, now: Instant) -> Option<Peer> {
        let mut rtc = RtcConfig::new()
            .set_crypto_provider(self.crypto.clone())
            .set_dtls_cert(self.cert.clone())
            .set_local_ice_credentials(self.creds.clone())
            // Only answer; never go looking for the phone.
            .set_ice_lite(true)
            .set_fingerprint_verification(false)
            .clear_codecs()
            .build(now);
        rtc.add_local_candidate(Candidate::host(self.local, "udp").ok()?);
        rtc.add_remote_candidate(Candidate::host(from, "udp").ok()?);

        let mut direct = rtc.direct_api();
        // Unknown, and never used, but the library wants something.
        direct.set_remote_fingerprint(Fingerprint {
            hash_func: "sha-256".into(),
            bytes: vec![0; 32],
        });
        direct.set_remote_ice_credentials(IceCreds {
            ufrag: name,
            pass: "unknown".into(),
        });
        direct.set_ice_controlling(false);
        direct.start_dtls(false).ok()?;
        direct.start_sctp(false);
        let mut channel = |id, label: &str, ordered, reliability| {
            direct.create_data_channel(ChannelConfig {
                label: label.into(),
                ordered,
                reliability,
                negotiated: Some(id),
                protocol: String::new(),
            })
        };
        let control = channel(0, "control", true, Reliability::Reliable);
        // Pointer positions, for which late is worse than never.
        channel(
            1,
            "pointer",
            false,
            Reliability::MaxRetransmits { retransmits: 0 },
        );
        Some(Peer {
            id,
            rtc,
            control,
            session: None,
            expires: Some(now + HANDSHAKE),
        })
    }
}

/// Answer phones on `socket` until the process exits.
pub async fn serve(host: Arc<Host>, socket: UdpSocket, port: u16) {
    let Some(endpoint) = host
        .rtc_identity()
        .and_then(|identity| Endpoint::new(&identity, port))
    else {
        eprintln!("RemoteMouse: pointing is unavailable: no certificate");
        return;
    };
    host.set_rtc(endpoint.fingerprint(), port);

    let (out, mut outgoing) = unbounded_channel::<Outgoing>();
    let mut peers: HashMap<SocketAddr, Peer> = HashMap::new();
    let mut next_id = 0;
    let mut buffer = vec![0; 2048];

    loop {
        let mut wake = Instant::now() + Duration::from_secs(1);
        let mut gone = vec![];
        for (address, peer) in &mut peers {
            match drive(peer, *address, &socket, &host, &out) {
                Some(at) => wake = wake.min(at),
                None => gone.push(*address),
            }
        }
        for address in gone {
            peers.remove(&address);
        }

        tokio::select! {
            received = socket.recv_from(&mut buffer) => match received {
                Ok((length, from)) => {
                    let packet = &buffer[..length];
                    let now = Instant::now();
                    if !peers.contains_key(&from) && peers.len() < MAX_PEERS {
                        let peer = endpoint.greeting(packet).and_then(|name| {
                            next_id += 1;
                            endpoint.accept(next_id, from, name, now)
                        });
                        peers.extend(peer.map(|peer| (from, peer)));
                    }
                    if let (Some(peer), Ok(contents)) = (peers.get_mut(&from), packet.try_into()) {
                        let input = Input::Receive(now, Receive {
                            proto: Protocol::Udp,
                            source: from,
                            destination: endpoint.local,
                            contents,
                        });
                        if peer.rtc.handle_input(input).is_err() {
                            peers.remove(&from);
                        }
                    }
                }
                // Windows reports a phone that went away here. Nothing to do,
                // but do not spin if something worse is wrong.
                Err(_) => tokio::time::sleep(Duration::from_millis(5)).await,
            },
            Some((id, text)) = outgoing.recv() => {
                if let Some(peer) = peers.values_mut().find(|p| p.id == id) {
                    // An empty message says goodbye.
                    if text.is_none() {
                        peer.session = None;
                        peer.expires = Some(Instant::now() + FAREWELL);
                    }
                    if let Some(mut control) = peer.rtc.channel(peer.control) {
                        let _ = control.write(false, text.unwrap_or_default().as_bytes());
                    }
                }
            }
            () = tokio::time::sleep_until(wake.into()) => {}
        }

        let now = Instant::now();
        peers.retain(|_, peer| {
            peer.expires.is_none_or(|at| now < at)
                && peer.rtc.handle_input(Input::Timeout(now)).is_ok()
        });
    }
}

/// Send and handle whatever is due. Returns when to look again, or `None` if
/// the phone has gone.
fn drive(
    peer: &mut Peer,
    address: SocketAddr,
    socket: &UdpSocket,
    host: &Arc<Host>,
    out: &UnboundedSender<Outgoing>,
) -> Option<Instant> {
    loop {
        if !peer.rtc.is_alive() {
            return None;
        }
        match peer.rtc.poll_output().ok()? {
            Output::Timeout(at) => return Some(at),
            Output::Transmit(packet) => {
                // If the OS cannot take it now, it is as good as lost, which
                // the protocol handles.
                let _ = socket.try_send_to(&packet.contents, packet.destination);
            }
            Output::Event(Event::ChannelOpen(id, _)) if id == peer.control => {
                let (session, incoming) = channel(QUEUE);
                peer.session = Some(session);
                peer.expires = None;
                let link = Link::Rtc {
                    incoming,
                    reply: RtcReply {
                        peer: peer.id,
                        out: out.clone(),
                    },
                };
                let host = host.clone();
                tokio::spawn(async move {
                    // An error only means the phone went away.
                    let _ = Connection::new(&host, link, address.ip()).run().await;
                });
            }
            Output::Event(Event::ChannelData(message)) => {
                if message.id == peer.control && message.data.is_empty() {
                    return None;
                }
                if let (Some(session), Ok(text)) =
                    (&peer.session, String::from_utf8(message.data.to_vec()))
                {
                    session.try_send(text).ok()?;
                }
            }
            Output::Event(
                Event::ChannelClose(_)
                | Event::IceConnectionStateChange(IceConnectionState::Disconnected),
            ) => return None,
            _ => {}
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_identity_survives_being_stored() {
        let identity = new_identity().unwrap();
        let fingerprint = |i: &RtcIdentity| Endpoint::new(i, 1).unwrap().fingerprint();
        assert_eq!(fingerprint(&identity).len(), 64);
        assert_eq!(fingerprint(&identity), fingerprint(&identity.clone()));
        assert_ne!(
            fingerprint(&identity),
            fingerprint(&new_identity().unwrap())
        );
        assert!(unhex("0g").is_none() && unhex("abc").is_none() && unhex("é").is_none());
    }

    #[test]
    fn strangers_get_no_answer() {
        let endpoint = Endpoint::new(&new_identity().unwrap(), 1).unwrap();
        for packet in [&b""[..], b"hello", &[0; 20], &[0xff; 200]] {
            assert!(endpoint.greeting(packet).is_none());
        }
    }
}
