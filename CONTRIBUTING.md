# Contributing to RemoteMouse

## Getting set up

You need [Node.js](https://nodejs.org/) LTS, stable [Rust](https://rust-lang.org/),
and the tools Tauri needs on your OS:

- **macOS**: `xcode-select --install`
- **Windows**: [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
- **Linux**: `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`

```bash
npm install
npm run dev        # the whole app
npm run headless   # just the server, without a window
npm run watch:web  # rebuild the pages as you edit; reload the phone to see it
npm run build      # an installer for this OS
```

`npm run headless -- -- --record` prints input instead of performing it, which is
the easy way to work on the phone page without fighting over the pointer.

## How it fits together

| Path | What it is |
| --- | --- |
| `crates/core/` | Everything that matters on the computer: server, pairing, input. Knows nothing about windows. |
| `src-tauri/` | The tray icon and the panel around it |
| `web/phone/` | The page the phone opens. Plain TypeScript, no framework |
| `web/desktop/` | The page inside the panel |
| `web/shared/protocol.ts` | The messages between phone and computer |
| `tests/` | Unit tests for the phone page, and browser tests against the real server |

The phone turns touches into messages (`gestures.ts`, `typing.ts`), batches them
once per frame (`outbox.ts`) and sends them over one WebSocket. The server checks
each message (`protocol.rs`) and passes it to a worker thread (`input/mod.rs`),
which tracks what is held down so that it can always be let go again, and calls
the OS (`input/native.rs`).

A protocol change goes in both `web/shared/protocol.ts` and
`crates/core/src/protocol.rs`. If old pages would misunderstand it, raise the
version in both; open pages then reload themselves.

## Before you open a PR

```bash
npm run typecheck
npm test            # unit, Rust and browser tests
cargo clippy --workspace --all-targets -- -D warnings
```

The browser tests need a Chromium: `npx playwright install chromium`.

`npm run test:native` goes one step further and performs real input: a simulated
phone controls a real browser window. `npm run test:pointer` checks that the
pointer goes exactly as far as it is told. They take over your mouse and keyboard
for a few seconds, so they are not part of `npm test`. CI runs both on all three
systems.

## Pointing with the phone

Browsers only share motion sensors with HTTPS pages, and those cannot open a
WebSocket to a local address. So **Point** moves to a copy of the phone page on
GitHub Pages (`npm run build:pages`, published by `pages.yml`), which reaches the
computer over WebRTC. No server introduces the two: the link carries all the page
needs to write the computer's half of the introduction itself (`links.ts`,
`rtc.rs`). The messages are the same either way.

To try it without publishing, start the server with
`npm run headless -- -- --point-page=URL`. Browsers treat `http://127.0.0.1` like
HTTPS, which is what the tests in `tests/e2e/pointing.test.mjs` rely on. A phone
needs a real HTTPS address.

The published page can be newer than someone's installed app, so within one
protocol version, only add to the protocol.

## Things to know

**Input differs on every OS.** A change that works on your machine can silently do
nothing on another. Where the same behaviour is impossible, fall back to something
useful and write down why.

**Try input mechanisms, do not reason about them.** OS input APIs are full of
surprises: macOS discards synthesized magnify gestures, for example. Write a small
program that tries each candidate, and record the dead ends in a comment.

**Input runs on its own thread.** Some macOS APIs abort the process when called
off the main thread. `enigo`'s `Key::Unicode` is one, because it looks up the
keyboard layout. Use `Keyboard::raw` with a key code there. A small test program
will not always show the problem.

**The server is open to the whole local network.** Every message is untrusted
until `protocol.rs` has accepted it. Before allowing a new key or a longer
message, consider what a hostile device on the same Wi-Fi could do with it.

## Commits

Use conventional prefixes (`fix:`, `feat:`, `docs:`, `test:`, `chore:`), say *why*
in the body, and keep unrelated changes apart.
