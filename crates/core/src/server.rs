//! Serves the phone client and its WebSocket.

use crate::host::{Denial, Host, ServerStatus, Session};
use crate::pairing::random_hex;
use crate::protocol::{parse, ClientMessage, ServerMessage, MAX_FRAME_BYTES, PROTOCOL_VERSION};
use crate::store::unix_now;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::serve::ListenerExt;
use axum::Router;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::time::timeout;

/// Preferred port. A phone stores its pairing per address and port, so the same
/// one is tried first on every launch.
pub const DEFAULT_PORT: u16 = 3005;
const PORT_ATTEMPTS: u16 = 10;

/// Phones ping every 2.5 seconds, so this much silence means one is gone and
/// any button it was holding must be let go.
const SILENCE: Duration = Duration::from_secs(8);
/// Open sockets allowed at once, authenticated or not.
const MAX_SOCKETS: usize = 64;
/// How often to look for phones that have gone unused for too long.
const FORGET_CHECK: Duration = Duration::from_secs(60);
/// How often to record that a connected phone is in use. Each time writes a
/// file, and what depends on it is measured in days.
const TOUCH_EVERY: Duration = Duration::from_secs(5 * 60);

#[derive(rust_embed::RustEmbed)]
#[folder = "../../dist/phone"]
struct Assets;

struct App {
    host: Arc<Host>,
    sockets: AtomicUsize,
}

/// Bind the first free port at or after `port`; 0 lets the OS choose.
pub async fn bind(port: u16) -> std::io::Result<TcpListener> {
    let last = if port == 0 { 0 } else { port + PORT_ATTEMPTS };
    let mut candidate = port;
    loop {
        match TcpListener::bind((Ipv4Addr::UNSPECIFIED, candidate)).await {
            Err(_) if candidate < last => candidate += 1,
            result => return result,
        }
    }
}

/// Run until the process exits, reporting progress through `host`.
pub async fn run(host: Arc<Host>, port: u16) {
    match bind(port).await {
        Ok(listener) => serve(host, listener).await,
        Err(e) => host.set_server(ServerStatus::Failed(format!(
            "RemoteMouse couldn’t open a network port: {e}"
        ))),
    }
}

pub async fn serve(host: Arc<Host>, listener: TcpListener) {
    let port = listener.local_addr().map_or(DEFAULT_PORT, |a| a.port());
    host.set_server(ServerStatus::Listening(port));

    let mut ready = host.input.watch_ready();
    let watcher = host.clone();
    tokio::spawn(async move {
        while ready.changed().await.is_ok() {
            watcher.notify();
        }
    });

    let cleaner = host.clone();
    tokio::spawn(async move {
        let mut checks = tokio::time::interval(FORGET_CHECK);
        loop {
            checks.tick().await;
            cleaner.forget_unused(unix_now());
        }
    });

    let app = Router::new()
        .route("/ws", get(upgrade))
        .fallback(asset)
        .layer(middleware::from_fn(check_host))
        .with_state(Arc::new(App {
            host: host.clone(),
            sockets: AtomicUsize::new(0),
        }));

    // Nagle's algorithm would hold back exactly the small, frequent packets
    // this protocol is made of.
    let listener = listener.tap_io(|stream| {
        let _ = stream.set_nodelay(true);
    });
    let service = app.into_make_service_with_connect_info::<SocketAddr>();
    if let Err(e) = axum::serve(listener, service).await {
        host.set_server(ServerStatus::Failed(format!("The server stopped: {e}")));
    }
}

/// Hostname part of a `Host` or `Origin` authority.
fn hostname(authority: &str) -> &str {
    match authority.rsplit_once(':') {
        Some((host, port)) if port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => authority,
    }
}

/// Only names that cannot belong to a public website: IP addresses, `.local`
/// names, and bare hostnames. This stops a web page from reaching the server by
/// pointing its own domain at a LAN address (DNS rebinding).
fn is_local_name(name: &str) -> bool {
    name.trim_matches(['[', ']']).parse::<IpAddr>().is_ok()
        || (!name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            && (!name.contains('.') || name.ends_with(".local")))
}

async fn check_host(request: Request, next: Next) -> Response {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    if is_local_name(hostname(host)) {
        next.run(request).await
    } else {
        StatusCode::MISDIRECTED_REQUEST.into_response()
    }
}

async fn asset(method: Method, headers: HeaderMap, uri: axum::http::Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let path = match uri.path().trim_start_matches('/') {
        "" => "index.html",
        path => path,
    };
    // Paths are looked up in an embedded table, never on disk in release
    // builds; debug builds read from `dist/phone`, where rust-embed checks that
    // the resolved path stays inside the folder.
    let Some(file) = Assets::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // `check_host` has already limited this to characters safe in a CSP.
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .unwrap_or_default();
    Response::builder()
        .header(header::CONTENT_TYPE, file.metadata.mimetype())
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(
            header::CONTENT_SECURITY_POLICY,
            format!(
                "default-src 'none'; script-src 'self'; style-src 'self'; \
                 img-src 'self' data:; manifest-src 'self'; \
                 connect-src 'self' ws://{host}; base-uri 'none'; \
                 form-action 'none'; frame-ancestors 'none'"
            ),
        )
        .body(Body::from(file.data))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn upgrade(
    State(app): State<Arc<App>>,
    ConnectInfo(address): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    // Browsers always send Origin. Requiring it to match keeps other sites
    // open in the same browser from talking to this server.
    let header = |name| headers.get(name).and_then(|h| h.to_str().ok());
    if let Some(origin) = header(header::ORIGIN) {
        if origin.strip_prefix("http://") != header(header::HOST) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }

    ws.max_message_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| async move {
            if app.sockets.fetch_add(1, Ordering::Relaxed) < MAX_SOCKETS {
                let mut connection = Connection {
                    host: &app.host,
                    socket,
                    address: address.ip().to_string(),
                    nonce: random_hex(16),
                };
                // An error only means the phone went away.
                let _ = connection.run().await;
            }
            app.sockets.fetch_sub(1, Ordering::Relaxed);
        })
}

/// The peer is gone, or is not worth talking to any more.
struct Closed;
type Step<T = ()> = Result<T, Closed>;

struct Connection<'a> {
    host: &'a Host,
    socket: WebSocket,
    address: String,
    /// Challenge for the next pairing or resume attempt.
    nonce: String,
}

impl<'a> Connection<'a> {
    async fn run(&mut self) -> Step {
        let hello = ServerMessage::Hello {
            version: PROTOCOL_VERSION,
            nonce: &self.nonce,
            host: &self.host.name,
            os: self.host.os,
        };
        send(&mut self.socket, &hello).await?;
        let session = self.authenticate().await?;
        self.accept_input(&session).await
    }

    /// Next valid message. Malformed frames are skipped.
    async fn receive(&mut self) -> Step<ClientMessage> {
        loop {
            match timeout(SILENCE, self.socket.recv()).await {
                Ok(Some(Ok(Message::Text(frame)))) => {
                    if let Some(message) = parse(&frame) {
                        return Ok(message);
                    }
                }
                Ok(Some(Ok(Message::Close(_)) | Err(_)) | None) | Err(_) => return Err(Closed),
                Ok(Some(Ok(_))) => {}
            }
        }
    }

    async fn authenticate(&mut self) -> Step<Session<'a>> {
        loop {
            let outcome = match self.receive().await? {
                ClientMessage::Ping { ts } => {
                    send(&mut self.socket, &ServerMessage::Pong { ts }).await?;
                    continue;
                }
                ClientMessage::Input(_) | ClientMessage::Unpair => continue,
                ClientMessage::Resume { id, proof } => {
                    self.host.resume(&id, &self.nonce, &proof).map(|()| id)
                }
                ClientMessage::Pair {
                    method,
                    name,
                    nonce,
                    proof,
                } => {
                    let paired =
                        self.host
                            .pair(&self.address, method, &name, &self.nonce, &nonce, &proof);
                    if let Ok(id) = &paired {
                        send(&mut self.socket, &ServerMessage::Paired { id }).await?;
                    }
                    paired
                }
            };
            match outcome {
                Ok(id) => return Ok(self.host.begin_session(&id)),
                Err(Denial {
                    reason,
                    retry_after,
                }) => {
                    self.nonce = random_hex(16);
                    let denied = ServerMessage::Denied {
                        reason,
                        retry_after: retry_after.as_secs_f64().ceil() as u64,
                        nonce: &self.nonce,
                    };
                    send(&mut self.socket, &denied).await?;
                }
            }
        }
    }

    async fn accept_input(&mut self, session: &Session<'_>) -> Step {
        let mut changes = self.host.watch();
        // The device may have been removed since it proved itself, before this
        // was watching. Check once straight away.
        changes.mark_changed();
        send(&mut self.socket, &ServerMessage::Ready).await?;
        let mut sent = None;
        // Connecting counted as use. From here on only input does, so a page
        // left open does not keep a phone paired for ever.
        let mut touched = Instant::now();

        loop {
            let state = (self.host.input.is_ready(), self.host.is_paused());
            if sent != Some(state) {
                let (input, paused) = state;
                if paused {
                    // Done here rather than where pausing happens, so that it
                    // comes after everything this connection has sent.
                    self.host.input.release(session.id);
                }
                send(&mut self.socket, &ServerMessage::State { input, paused }).await?;
                sent = Some(state);
            }

            tokio::select! {
                message = self.receive() => match message? {
                    ClientMessage::Input(input) => {
                        if !self.host.is_paused() {
                            self.host.input.send(session.id, input);
                            if touched.elapsed() >= TOUCH_EVERY {
                                self.host.touch(&session.device);
                                touched = Instant::now();
                            }
                        }
                    }
                    ClientMessage::Ping { ts } => {
                        send(&mut self.socket, &ServerMessage::Pong { ts }).await?;
                    }
                    ClientMessage::Unpair => {
                        self.host.forget(&session.device);
                        return Err(Closed);
                    }
                    ClientMessage::Pair { .. } | ClientMessage::Resume { .. } => {}
                },
                _ = changes.changed() => {
                    if !self.host.is_paired(&session.device) {
                        send(&mut self.socket, &ServerMessage::Removed).await?;
                        return Err(Closed);
                    }
                }
            }
        }
    }
}

async fn send(socket: &mut WebSocket, message: &ServerMessage<'_>) -> Step {
    let json = serde_json::to_string(message).map_err(|_| Closed)?;
    match timeout(SILENCE, socket.send(Message::Text(json.into()))).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(Closed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_names_are_served() {
        for ok in [
            "192.168.1.5:3005",
            "[::1]:3005",
            "localhost",
            "my-pc:80",
            "mac.local",
        ] {
            assert!(is_local_name(hostname(ok)), "{ok}");
        }
        for bad in [
            "",
            "evil.com",
            "evil.com:3005",
            "a.local.evil.com",
            "x;y",
            "192.168.1.5.nip.io",
        ] {
            assert!(!is_local_name(hostname(bad)), "{bad}");
        }
    }
}
