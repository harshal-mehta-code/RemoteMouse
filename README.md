# RemoteMouse

[![CI](https://github.com/harshal-mehta-code/RemoteMouse/actions/workflows/ci.yml/badge.svg)](https://github.com/harshal-mehta-code/RemoteMouse/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/tag/harshal-mehta-code/RemoteMouse?label=release&color=ffcb47)](https://github.com/harshal-mehta-code/RemoteMouse/releases)

Use your phone as a trackpad, keyboard, media remote and slide clicker for your
computer. There is nothing to install on the phone: scan a code and its browser
becomes the remote.

![The trackpad, media and slides screens on a phone, and the window on the computer](docs/screenshots.png)

## Get started

1. Install RemoteMouse on your computer from
   [Releases](https://github.com/harshal-mehta-code/RemoteMouse/releases) and
   open it. A window appears next to the tray or menu bar icon.
2. Put your phone on the same Wi-Fi and scan the code with its camera. No
   camera? Open the address under the code and type the PIN.

That is all. The phone is remembered, so next time just open the page.

**Add the page to your home screen** to open it with one tap. On an iPhone this
also hides the browser's bars, and the icon may ask you to pair once more. The
icon always opens the address it was made from, so if your computer gets a new
address, scan the code again and replace the icon. [Troubleshooting](#troubleshooting)
says how to keep the address from changing.

**On a Mac**, macOS asks for Accessibility permission the first time. Allow it in
*System Settings → Privacy & Security → Accessibility*. There is no need to
restart the app.

## What it does

| Gesture | Result |
| --- | --- |
| Slide one finger | Move the pointer |
| Tap, double tap | Click, double-click |
| Two-finger tap | Right-click |
| Three-finger tap | Middle-click |
| Two fingers, or one finger along the right edge | Scroll, with momentum |
| Pinch | Zoom |
| Tap, then hold and slide | Drag |
| Three fingers sideways | Switch desktop |
| Three fingers up or down | Window overview, and the desktop or app windows |

- **Pointer** has left, middle and right buttons. Hold one with a thumb while
  another finger moves to drag precisely.
- **Media** plays, pauses, skips and sets the volume.
- **Slides** has a large Next button and a timer that starts with the first slide.
- **Keyboard** types whatever you type on the phone, including swipe typing,
  autocorrect, dictation and emoji. Modifier keys and common shortcuts sit above
  it. Tap a modifier to use it once, tap it twice to keep it down.

### Point at the screen

Tap **Point** at the top of the phone to use it like a laser pointer.

| Do this | Result |
| --- | --- |
| Point the top of the phone | The pointer follows, all the time |
| Tap anywhere on the pad | Click. The pointer holds still for it |
| Press and move | Drag |
| Two fingers, or one along the right edge | Scroll, while the pointer waits |
| Hold **Reposition** | Shift your grip without moving the pointer |

It is ready to use for a laptop on your desk or a television across the room. To
match your screen exactly, open the phone's settings, tap **Match pointing to my
screen** and aim at two corners. If the pointer ends up beside where you point,
push it against the edge of the screen and keep going until they line up.

The pointer also waits while you type, or when you lay the phone down or lower
your arm. The buttons, Media, Slides and the keyboard all keep working. Most
phones ask to share motion the first time.

Browsers only share a phone's motion with secure pages, so Point opens the same
remote from the web (GitHub Pages). That takes internet access for a moment. What
you do on it still goes straight to your computer over Wi-Fi, encrypted. The phone
needs a gyroscope, which nearly all have.

Speeds, scroll direction and gestures can be changed in the phone's settings.

## Security

- Pairing takes the code or PIN from your computer's screen. Each works once, and
  wrong guesses lock further attempts for increasingly long.
- Paired phones prove who they are with a key that is never sent over the
  network. You can remove a phone, or stop all control, from the window on your
  computer.
- A phone that has not been used for 30 days is forgotten, in case it was lost.
  Change that, or turn it off, in the same window.
- *Get a new code* replaces the code and PIN if someone else may have seen them.
- Nothing leaves your local network, and there are no accounts or analytics.

- The page that Point opens talks to your computer directly, over an encrypted
  connection that checks it has reached the right one. The website it is loaded
  from never receives your pairing key or anything you do.

**What it does not do:** the ordinary connection is plain HTTP, because browsers offer no
way to encrypt a connection to a local address without a certificate. Someone
else on the same network who can capture its traffic could read what you type, and
someone able to alter it could take over a session. Capturing the moment a phone
pairs *by PIN* is also enough to work out its key, so prefer scanning the code,
which does not have that weakness. Use RemoteMouse on networks you trust, and do
not type passwords through it on others.

## Troubleshooting

**The phone cannot open the page.** Check that both devices are on the same
network. Guest networks often keep devices apart. If the window on your computer
offers a choice of networks, try the other one. On Windows, allow RemoteMouse
through the firewall for private networks.

**It worked before, but now the page does not load.** Routers sometimes give a
computer a new address. Scan the code again. Reserving an address for your
computer in the router's settings stops it from happening.

**It is connected, but the pointer does not move.** On a Mac, check the
Accessibility permission above. If RemoteMouse is already listed there after an
update, remove it from the list and add it again. On Windows, apps running as
administrator ignore input from apps that are not.

**macOS says the app is damaged.** The app is not signed with a paid Apple
certificate, so macOS quarantines it. Move it to Applications, then run:

```bash
xattr -cr /Applications/RemoteMouse.app
```

**Shortcuts do the wrong thing on a Mac.** They follow key positions on a US
keyboard, so some differ on layouts such as AZERTY. Typing text is not affected.

**Point says it can’t reach the computer.** Its connection uses UDP on the same
port as the page, 3005, so a firewall must allow both. Chrome may ask to find
devices on your local network; allow it.

**The phone's screen turns off.** It stays on while you use Point. Browsers do not
let the ordinary page do that, so raise the phone's own auto-lock time. RemoteMouse reconnects when you wake
it.

## Linux

Releases cover macOS and Windows. On Linux, build it from source. It needs an X11
session; Wayland does not let apps control the pointer this way.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
