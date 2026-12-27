//! Runs the server without a window.
//!
//! ```text
//! cargo run --example headless             # controls this computer
//! cargo run --example headless -- --record # prints input instead
//! ```
//!
//! Prints one JSON object per line, starting with the current state, and reads
//! commands from stdin: `pause`, `resume`, `forget`, `renew`,
//! `forget-after <days>`, `quit`. The browser tests
//! in `tests/e2e` drive it this way.

use remotemouse_core::host::Host;
use remotemouse_core::input::{Input, NativeDriver, RecordingDriver};
use remotemouse_core::server;
use remotemouse_core::store::Store;
use std::io::BufRead;
use std::sync::mpsc::channel;
use std::sync::Arc;

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let input = if args.iter().any(|a| a == "--record") {
        let (tx, rx) = channel::<String>();
        std::thread::spawn(move || {
            for line in rx {
                println!("{}", serde_json::json!({ "input": line }));
            }
        });
        Input::start(move |_| Ok(RecordingDriver(tx.clone())))
    } else {
        Input::start(NativeDriver::connect)
    };
    let port = args
        .iter()
        .find_map(|a| a.strip_prefix("--port=")?.parse().ok())
        .unwrap_or(server::DEFAULT_PORT);

    let mut host = Host::new(input, Store::open(None));
    if let Some(page) = args.iter().find_map(|a| a.strip_prefix("--point-page=")) {
        host = host.with_point_page(page.into());
    }
    let host = Arc::new(host);

    let commands = host.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            match line.trim() {
                "pause" => commands.set_paused(true),
                "resume" => commands.set_paused(false),
                "forget" => {
                    for device in commands.snapshot().devices {
                        commands.forget(&device.id);
                    }
                }
                "renew" => commands.renew_codes(),
                "quit" => std::process::exit(0),
                line => {
                    if let Some(days) = line.strip_prefix("forget-after ") {
                        commands.set_forget_after_days(days.parse().ok());
                    }
                }
            }
        }
    });

    let printer = host.clone();
    tokio::spawn(async move {
        let mut changes = printer.watch();
        while changes.changed().await.is_ok() {
            // The QR modules spell out this same link.
            println!(
                "{}",
                serde_json::json!({ "state": printer.snapshot(), "link": printer.pairing_link() })
            );
        }
    });

    server::run(host, port).await;
}
