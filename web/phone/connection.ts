/**
 * The link to the computer: pairing, silent resume, and staying connected.
 *
 * Phones drop sockets constantly, on every screen lock and app switch. The aim
 * is that nobody notices: a returning phone proves it was paired and is back in
 * control within a round trip, without asking for a code again.
 */
import {
    PROTOCOL_VERSION,
    type ClientMessage,
    type DenyReason,
    type Os,
    type PairMethod,
    type PointInfo,
    type ServerMessage,
} from '../shared/protocol';
import { hmacHex, randomHex } from './hmac';
import type { Link } from './links';
import { clear, load, save, type Credentials } from './settings';

export type Status =
    /** Trying to reach the computer. */
    | 'connecting'
    /** Reached it; it wants a code. */
    | 'pairing'
    | 'ready'
    /** The user chose to disconnect. */
    | 'stopped';

export interface ConnectionEvents {
    status(status: Status): void;
    host(name: string, os: Os): void;
    /** The computer's own condition: whether it will act on input. */
    state(state: { input: boolean; paused: boolean; screen?: [number, number] }): void;
    denied(reason: DenyReason, retryAfter: number, method: PairMethod | null): void;
    removed(): void;
    latency(ms: number): void;
}

const PING_MS = 2500;
/** With no word from the computer for this long, assume the socket is dead. */
const DEAD_MS = 6000;
/** Same, just after the page wakes up, when a dead socket is likely. */
const WAKE_DEAD_MS = 1200;
const OPEN_TIMEOUT_MS = 4000;
const RETRY_MS = [100, 400, 1000, 2000, 4000];

export class Connection {
    private link: Link | null = null;
    /** How to reach the computer from the secure page, once it has said. */
    point: PointInfo | null = null;
    private current: Status = 'stopped';
    private nonce = '';
    private attempt: { method: PairMethod; code: string; clientNonce: string; nonce: string } | null = null;
    private failures = 0;
    private latency = 0;
    private retryTimer?: ReturnType<typeof setTimeout>;
    private deadTimer?: ReturnType<typeof setTimeout>;
    private pingTimer?: ReturnType<typeof setInterval>;

    constructor(
        private readonly events: ConnectionEvents,
        private readonly deviceName: string,
        /** Secret from a scanned QR code, tried once if this phone is unknown. */
        private qrSecret: string | null,
        private readonly connect: () => Link,
    ) {
        // Each of these can be the first sign that the page is awake again.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') this.wake();
        });
        window.addEventListener('pageshow', (event) => event.persisted && this.wake());
        window.addEventListener('online', () => this.wake());
    }

    get status(): Status {
        return this.current;
    }

    start(): void {
        this.failures = 0;
        this.open();
    }

    /** Disconnect and stay that way until `start`. */
    stop(): void {
        this.close();
        this.setStatus('stopped');
    }

    /** Forget this computer, and have it forget this phone if it is listening. */
    forget(): void {
        this.send({ t: 'unpair' });
        clear('credentials');
        this.qrSecret = null;
        this.start();
    }

    pair(method: PairMethod, code: string): void {
        const clientNonce = randomHex(16);
        this.attempt = { method, code, clientNonce, nonce: this.nonce };
        this.transmit({
            t: 'pair',
            method,
            name: this.deviceName,
            nonce: clientNonce,
            proof: hmacHex(code, `pair/${this.nonce}/${clientNonce}`),
        });
    }

    send(message: ClientMessage): void {
        if (this.current !== 'ready') return;
        if (message.t === 'move' && this.link?.move) this.link.move(message.dx, message.dy);
        else this.transmit(message);
    }

    /** Whether everything sent so far has left the phone. */
    get idle(): boolean {
        return !this.link || this.link.buffered < 2048;
    }

    private transmit(message: ClientMessage): void {
        this.link?.send(JSON.stringify(message));
    }

    private setStatus(status: Status): void {
        if (this.current === status) return;
        this.current = status;
        this.events.status(status);
    }

    private open(): void {
        this.close();
        this.setStatus('connecting');
        const link = this.connect();
        this.link = link;
        this.expectWithin(OPEN_TIMEOUT_MS);

        link.onmessage = (data) => {
            this.expectWithin(DEAD_MS);
            this.receive(JSON.parse(data) as ServerMessage);
        };
        link.onclose = () => this.lost();
        this.pingTimer = setInterval(() => this.ping(), PING_MS);
    }

    /** Detach from the socket without treating it as a failure. */
    private close(): void {
        clearTimeout(this.retryTimer);
        clearTimeout(this.deadTimer);
        clearInterval(this.pingTimer);
        this.link?.close();
        this.link = null;
    }

    private lost(): void {
        this.close();
        this.setStatus('connecting');
        const delay = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
        this.retryTimer = setTimeout(() => this.open(), delay);
    }

    private wake(): void {
        if (this.current === 'stopped') return;
        if (this.current === 'connecting') return this.start();
        // The socket may look open and be long gone. Find out quickly.
        this.ping();
        this.expectWithin(WAKE_DEAD_MS);
    }

    private ping(): void {
        this.transmit({ t: 'ping', ts: performance.now() });
    }

    private expectWithin(ms: number): void {
        clearTimeout(this.deadTimer);
        this.deadTimer = setTimeout(() => this.lost(), ms);
    }

    private receive(message: ServerMessage): void {
        switch (message.t) {
            case 'hello':
                if (message.version !== PROTOCOL_VERSION) return reloadOnce(message.version);
                this.nonce = message.nonce;
                this.events.host(message.host, message.os);
                this.identify();
                break;
            case 'paired': {
                const { code, nonce, clientNonce } = this.attempt!;
                // The computer derives this same key; it is never sent.
                const key = hmacHex(code, `device/${nonce}/${clientNonce}`);
                save('credentials', { id: message.id, key } satisfies Credentials);
                this.qrSecret = null;
                break;
            }
            case 'ready':
                this.failures = 0;
                this.point = message.point ?? null;
                this.attempt = null;
                this.setStatus('ready');
                this.ping();
                break;
            case 'denied': {
                this.nonce = message.nonce;
                const method = this.attempt?.method ?? null;
                this.attempt = null;
                if (message.reason === 'unknownDevice') clear('credentials');
                if (method === 'qr') this.qrSecret = null;
                // An unknown phone that just scanned a code has another chance.
                if (!(method === null && this.qrSecret)) {
                    this.events.denied(message.reason, message.retryAfter, method);
                }
                this.identify();
                break;
            }
            case 'state':
                this.events.state(message);
                break;
            case 'pong': {
                const sample = performance.now() - message.ts;
                this.latency = this.latency ? this.latency * 0.7 + sample * 0.3 : sample;
                this.events.latency(this.latency);
                break;
            }
            case 'removed':
                clear('credentials');
                this.events.removed();
                break;
        }
    }

    /** Answer the challenge with the best thing this phone has. */
    private identify(): void {
        const credentials = load<Credentials>('credentials');
        if (credentials) {
            const { id, key } = credentials;
            this.transmit({ t: 'resume', id, proof: hmacHex(key, `resume/${this.nonce}/${id}`) });
        } else if (this.qrSecret) {
            this.pair('qr', this.qrSecret);
        } else {
            this.failures = 0;
            this.setStatus('pairing');
        }
    }
}

/** The computer was updated while this page was open. Load the matching page. */
function reloadOnce(version: number): void {
    const key = `reloaded-for-${version}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    location.reload();
}
