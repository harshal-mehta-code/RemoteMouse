import type { Os } from '../shared/protocol';
import { Connection, type Status } from './connection';
import { DirectLink, SocketLink } from './links';
import { Outbox } from './outbox';
import { arrive } from './secure-page';
import { load, loadSettings, save } from './settings';
import { Decks } from './ui/decks';
import { $, buzz } from './ui/dom';
import { Pad } from './ui/pad';
import { Pairing } from './ui/pairing';
import { Pointing } from './ui/pointing';
import { SettingsSheet } from './ui/settings-sheet';
import { TypingPanel } from './ui/typing-panel';

/** Reconnecting usually beats this, in which case nothing is shown at all. */
const QUIET_MS = 700;
/** After this long, stop saying "reconnecting" and help find the problem. */
const TROUBLE_MS = 6000;

const app = $('#app');
/** Set on the secure page, which exists for pointing. Read before the rest. */
const secure = arrive();
const settings = loadSettings();
const host = load<{ name: string; os: Os }>('host') ?? { name: 'your computer', os: 'mac' as Os };
let computer = { input: true, paused: false };
let latency = 0;

// The secret in the QR code's link. Taken out of the address bar at once, so it
// is not bookmarked, shared, or kept in history.
const secret = /^#([0-9a-f]{32})$/.exec(location.hash)?.[1] ?? null;
if (location.hash) history.replaceState(null, '', location.pathname);

const connection = new Connection(
    {
        status: (status) => onStatus(status),
        host: (name, os) => {
            Object.assign(host, { name, os });
            save('host', host);
            showHost();
        },
        state: (state) => {
            computer = state;
            if (state.screen) pad.screen = state.screen;
            render();
        },
        denied: (reason, retryAfter, method) => pairing.denied(reason, retryAfter, method),
        removed: () => pairing.explain('This phone was removed on the computer.'),
        latency: (ms) => {
            latency = ms;
            renderDetail();
        },
    },
    describeDevice(),
    secret,
    () => (secure?.point ? new DirectLink(secure.point) : new SocketLink()),
);

const outbox = new Outbox(
    (message) => connection.send(message),
    () => connection.idle,
);
const typing = new TypingPanel(outbox, settings);
const pad = new Pad(outbox, settings, () => host.os, () => typing.clear());
new Decks(outbox, () => host.os);
const pairing = new Pairing((pin) => connection.pair('pin', pin));
const pointing = new Pointing(pad, outbox, settings, connection, secure !== null, () => render());
const sheet = new SettingsSheet(settings, applySettings);
sheet.onDisconnect(() => connection.stop());
sheet.onMatch(() => pointing.match());
sheet.onForget(() => {
    pairing.reset();
    connection.forget();
});

// --- Status ----------------------------------------------------------------

let connectingSince = 0;
let renderTimers: ReturnType<typeof setTimeout>[] = [];

function onStatus(status: Status): void {
    renderTimers.forEach(clearTimeout);
    renderTimers = [];
    if (status === 'connecting') {
        connectingSince = performance.now();
        renderTimers = [QUIET_MS, TROUBLE_MS].map((ms) => setTimeout(render, ms + 10));
    }
    if (status !== 'ready') pad.cancel();
    if (status === 'ready') {
        if (app.dataset.screen === 'pairing') buzz(25);
        pairing.reset();
        app.dataset.screen = 'remote';
    } else if (status === 'pairing') {
        typing.close();
        app.dataset.screen = 'pairing';
        pairing.show();
    } else if (status === 'stopped') {
        typing.close();
    }
    pointing.refresh();
    void stayAwake();
    sheet.setPaired(status !== 'pairing' && load('credentials') !== null);
    render();
}

interface Notice {
    detail: string;
    tone?: 'ok' | 'bad';
    /** Shown over the trackpad, when it cannot be used. */
    title?: string;
    text?: string;
    action?: [label: string, run: () => void];
}

function describe(): Notice {
    if (secure && !secure.point) {
        return {
            detail: 'Not connected',
            title: 'Start from your computer',
            text: 'Scan the code in the RemoteMouse window with your phone’s camera, then tap Point.',
        };
    }
    switch (connection.status) {
        case 'connecting': {
            const waited = performance.now() - connectingSince;
            const known = load('credentials') !== null;
            if (waited < QUIET_MS) return { detail: known ? '' : 'Connecting…' };
            if (waited < TROUBLE_MS) return { detail: known ? 'Reconnecting…' : 'Connecting…' };
            return {
                detail: 'Not reachable',
                tone: 'bad',
                title: `Can’t reach ${host.name}`,
                text: secure
                    ? 'Check that both are on the same Wi-Fi. If your computer’s address has changed, scan its code again.'
                    : 'Check that it’s awake, RemoteMouse is running, and both are on the same Wi-Fi.',
                action: ['Try again', () => connection.start()],
            };
        }
        case 'stopped':
            return {
                detail: 'Disconnected',
                title: 'Disconnected',
                text: `This phone is still paired with ${host.name}.`,
                action: ['Connect', () => connection.start()],
            };
        case 'pairing':
            return { detail: 'Not paired yet' };
        case 'ready':
            if (computer.paused) {
                return {
                    detail: 'Paused',
                    title: 'Paused on the computer',
                    text: 'Turn control back on in the RemoteMouse window.',
                };
            }
            if (!computer.input) {
                return {
                    detail: 'Needs permission',
                    tone: 'bad',
                    title: `${host.name} needs your OK`,
                    text:
                        host.os === 'mac'
                            ? 'On the Mac, open System Settings, then Privacy & Security, then Accessibility, and turn on RemoteMouse.'
                            : 'The computer isn’t accepting mouse and keyboard input right now.',
                };
            }
            if (pointing.obstacle) return { detail: 'Connected', tone: 'ok', ...pointing.obstacle };
            // A number only when it explains something being sluggish.
            return latency > 80
                ? { detail: `Slow Wi-Fi, ${Math.round(latency)} ms` }
                : { detail: 'Connected', tone: 'ok' };
    }
}

function render(): void {
    const notice = describe();
    renderDetail(notice);
    const box = $('#notice');
    box.hidden = !notice.title;
    if (!notice.title) return;
    $('#notice-title').textContent = notice.title;
    $('#notice-text').textContent = notice.text ?? '';
    const button = $('#notice-action');
    button.hidden = !notice.action;
    if (notice.action) {
        const [label, run] = notice.action;
        button.textContent = label;
        button.onclick = run;
    }
}

function renderDetail(notice = describe()): void {
    const detail = $('#link-detail');
    if (detail.textContent !== notice.detail) detail.textContent = notice.detail;
    detail.className = notice.tone ?? '';
}

function showHost(): void {
    $('#link-name').textContent = host.name === 'your computer' ? 'RemoteMouse' : host.name;
    pairing.setHost(host.name);
    typing.setHost(host.name);
    typing.setOs(host.os);
    sheet.setHost(host.name, host.os);
}

function applySettings(): void {
    app.classList.toggle('no-buttons', !settings.mouseButtons);
    $('#strip').hidden = !settings.scrollStrip;
    buzz.enabled = settings.vibrate;
    typing.applySettings();
}

/** What the computer lists this phone as. */
function describeDevice(): string {
    const ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    // Older Android browsers include the model; newer ones only say "K".
    const model = /Android [^;]+; ([^;)]+?)(?: Build[^;)]*)?\)/.exec(ua)?.[1];
    if (model && model !== 'K') return model;
    return /Android/.test(ua) ? 'Android phone' : 'Browser';
}

/** Secure pages may keep the screen on. A dark phone cannot point. */
async function stayAwake(): Promise<void> {
    const wanted = connection.status === 'ready' && document.visibilityState === 'visible';
    if (!wanted || !('wakeLock' in navigator)) return;
    try {
        // Released by the browser whenever the page is hidden.
        await navigator.wakeLock.request('screen');
    } catch {
        /* low battery, or not allowed */
    }
}
document.addEventListener('visibilitychange', () => void stayAwake());

// --- Viewport --------------------------------------------------------------

/** Fit the space left above the phone's keyboard, on every browser. */
function fit(): void {
    const view = window.visualViewport;
    if (!view) return;
    // Zooming in also shrinks what is visible. Following it would undo it.
    const zoomed = view.scale > 1.01;
    app.classList.toggle('zoomed', zoomed);
    if (zoomed) return;
    app.style.setProperty('--height', `${view.height}px`);
    app.style.setProperty('--offset', `${view.offsetTop}px`);
    app.classList.toggle('keyboard-up', window.innerHeight - view.height > 120);
}
window.visualViewport?.addEventListener('resize', fit);
window.visualViewport?.addEventListener('scroll', fit);

fit();
showHost();
applySettings();
$('#point-speed').hidden = !secure;
$('#point-match').hidden = !secure;
if (secure && !secure.point) {
    app.dataset.screen = 'remote';
    render();
} else {
    connection.start();
}
