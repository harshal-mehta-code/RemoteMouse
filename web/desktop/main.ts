/** The tray panel: pairing, paired phones, and a few switches. */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Os } from '../shared/protocol';

interface Device {
    id: string;
    name: string;
    connected: boolean;
    /** Unix seconds. */
    lastSeen: number;
}

/** Mirrors `Snapshot` in `crates/core/src/host.rs`. */
interface Snapshot {
    hostName: string;
    os: Os;
    version: string;
    url: string | null;
    qr: { size: number; modules: string } | null;
    pin: string;
    error: string | null;
    addresses: { interface: string; ip: string }[];
    interface: string | null;
    devices: Device[];
    /** `null` is never. */
    forgetAfterDays: number | null;
    paused: boolean;
    inputReady: boolean;
}

/** Networks come and go without telling us, so look again now and then. */
const REFRESH_MS = 3000;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const addressButtons = document.querySelectorAll<HTMLElement>('.address');

let state: Snapshot;
/** Whether the user asked for the code even though phones are already paired. */
let pairing = false;
/** Device whose removal is waiting for a second click. */
let confirming: string | null = null;
let shown = '';

async function refresh(): Promise<void> {
    const next = await invoke<Snapshot>('snapshot');
    // A phone just paired: the code has done its job.
    if (state && next.devices.length > state.devices.length) pairing = false;
    state = next;
    render();
}

function render(): void {
    // Rebuilding identical content would lose focus and flicker.
    const key = JSON.stringify([state, pairing, confirming]);
    if (key === shown) return;
    shown = key;

    const { devices, error, qr, url, pin, inputReady, paused, os } = state;

    $('permission').hidden = inputReady;
    $('permission-open').hidden = os !== 'mac';
    $('permission-text').textContent =
        os === 'mac'
            ? 'To move the pointer and type, RemoteMouse needs to be turned on under Accessibility.'
            : 'RemoteMouse can’t control the mouse and keyboard here. On Linux it needs an X11 session.';

    $('error').hidden = !error;
    $('error').firstElementChild!.textContent = error;

    $('devices').hidden = devices.length === 0;
    $('devices').querySelector('ul')!.replaceChildren(...devices.map(deviceRow));

    const pairable = qr !== null && url !== null;
    const showCode = pairable && (pairing || devices.length === 0);
    $('pair').hidden = !showCode;
    $('connect').hidden = !pairable || showCode;
    // Makes room for the code.
    $('forget-after').hidden = showCode;
    $('forget-after').querySelector('select')!.value = String(state.forgetAfterDays ?? '');
    if (pairable) {
        $('pair-lead').textContent =
            devices.length > 0
                ? 'Scan to open the remote. New phones are paired, too'
                : 'Scan with your phone’s camera, on the same Wi-Fi';
        $('qr').replaceChildren(drawQr(qr));
        for (const button of addressButtons) button.textContent = url.replace('http://', '');
        $('pin').textContent = `${pin.slice(0, 3)} ${pin.slice(3)}`;
    }

    $('network').hidden = state.addresses.length < 2;
    const select = $('network').querySelector('select')!;
    select.replaceChildren(
        ...state.addresses.map((a) => new Option(`${a.interface} (${a.ip})`, a.interface)),
    );
    select.value = state.interface ?? '';

    $<HTMLInputElement>('allow').checked = !paused;
    $('version').textContent = `Version ${state.version}`;
}

function deviceRow(device: Device): HTMLElement {
    const row = document.createElement('li');
    row.className = device.connected ? 'connected' : '';
    const info = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = device.name;
    const status = document.createElement('div');
    status.className = 'status';
    status.textContent = device.connected ? 'Connected' : lastSeen(device.lastSeen);
    info.append(name, status);

    const remove = document.createElement('button');
    remove.type = 'button';
    const sure = confirming === device.id;
    remove.className = sure ? 'confirm' : 'quiet';
    remove.textContent = sure ? 'Remove?' : 'Remove';
    remove.setAttribute('aria-label', `Remove ${device.name}${sure ? ', confirm' : ''}`);
    remove.addEventListener('click', () => {
        if (sure) void invoke('forget_device', { id: device.id });
        confirming = sure ? null : device.id;
        render();
    });
    row.append(info, remove);
    return row;
}

function lastSeen(seconds: number): string {
    const minutes = Math.round((Date.now() / 1000 - seconds) / 60);
    if (minutes < 2) return 'Used just now';
    const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
    if (minutes < 60) return `Used ${format.format(-minutes, 'minute')}`;
    if (minutes < 60 * 24) return `Used ${format.format(-Math.round(minutes / 60), 'hour')}`;
    return `Used ${format.format(-Math.round(minutes / 60 / 24), 'day')}`;
}

function drawQr({ size, modules }: NonNullable<Snapshot['qr']>): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
    const path = document.createElementNS(ns, 'path');
    let d = '';
    for (let i = 0; i < modules.length; i++) {
        if (modules[i] === '1') d += `M${i % size} ${Math.floor(i / size)}h1v1h-1z`;
    }
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
}

$('hide').addEventListener('click', () => void invoke('hide'));
$('quit').addEventListener('click', () => void invoke('quit'));
$('permission-open').addEventListener('click', () => void invoke('open_permission_settings'));
$('pair-another').addEventListener('click', () => {
    pairing = true;
    render();
    $('pair').scrollIntoView({ block: 'end' });
});
$('renew').addEventListener('click', () => void invoke('renew_codes'));
$('forget-after').addEventListener('change', (event) => {
    const { value } = event.target as HTMLSelectElement;
    void invoke('set_forget_after_days', { days: value ? Number(value) : null });
});
$('allow').addEventListener('change', (event) => {
    void invoke('set_paused', { paused: !(event.target as HTMLInputElement).checked });
});
$('network').addEventListener('change', (event) => {
    void invoke('set_interface', { name: (event.target as HTMLSelectElement).value });
});

const autostart = $<HTMLInputElement>('autostart');
autostart.addEventListener('change', async () => {
    try {
        await invoke('set_autostart', { enabled: autostart.checked });
    } finally {
        autostart.checked = await invoke<boolean>('autostart');
    }
});

addressButtons.forEach((button) => button.addEventListener('click', async () => {
    const address = button.textContent!;
    await navigator.clipboard.writeText(`http://${address}`);
    button.textContent = 'Copied';
    setTimeout(() => {
        if (button.textContent === 'Copied') button.textContent = address;
    }, 1200);
}));

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') void invoke('hide');
});
document.addEventListener('contextmenu', (event) => event.preventDefault());

void listen('changed', () => void refresh());
setInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
}, REFRESH_MS);
void refresh();
void invoke<boolean>('autostart').then((on) => (autostart.checked = on));
