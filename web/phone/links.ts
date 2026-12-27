/**
 * Ways to exchange messages with the computer.
 *
 * Its own page uses a WebSocket. The secure page, the only kind that may read
 * the motion sensors, is not allowed one to a local address, so it uses a WebRTC
 * data channel. That is encrypted, and also goes straight to the computer.
 */
import type { PointInfo } from '../shared/protocol';

export interface Link {
    onmessage: ((data: string) => void) | null;
    /** Called once, whether it was closed or never opened. */
    onclose: (() => void) | null;
    send(data: string): void;
    /** Present if pointer movement has a faster way to travel. */
    move?(dx: number, dy: number): void;
    close(): void;
    /** Bytes that have not left the phone yet. */
    readonly buffered: number;
}

export class SocketLink implements Link {
    onmessage: Link['onmessage'] = null;
    onclose: Link['onclose'] = null;
    private readonly socket = new WebSocket(`ws://${location.host}/ws`);

    constructor() {
        this.socket.onmessage = (event) => this.onmessage?.(event.data as string);
        // Always follows `error`, so this alone covers every ending.
        this.socket.onclose = () => this.onclose?.();
    }

    send(data: string): void {
        if (this.socket.readyState === WebSocket.OPEN) this.socket.send(data);
    }

    close(): void {
        this.onmessage = this.onclose = null;
        this.socket.close();
    }

    get buffered(): number {
        return this.socket.bufferedAmount;
    }
}

/** Repeat the last position after these many ms, in case it was lost. */
const REPEAT_MS = [30, 90, 250];

/**
 * Pointer positions, as opposed to movements.
 *
 * They travel on a channel that never resends, so a lost packet holds nothing
 * up. The next position makes up for it, and the last one is repeated.
 */
export class Positions {
    private n = 0;
    private x = 0;
    private y = 0;
    private settled = true;
    private timers: ReturnType<typeof setTimeout>[] = [];

    constructor(private readonly sendFast: (data: string) => void) {}

    move(dx: number, dy: number): void {
        this.x += dx;
        this.y += dy;
        this.settled = false;
        this.stop();
        this.sendFast(this.next());
        this.timers = REPEAT_MS.map((ms) => setTimeout(() => this.sendFast(this.next()), ms));
    }

    /** What must reach the computer before anything else does, if anything. */
    settle(): string | null {
        if (this.settled) return null;
        this.settled = true;
        this.stop();
        return this.next();
    }

    stop(): void {
        this.timers.forEach(clearTimeout);
        this.timers = [];
    }

    private next(): string {
        return JSON.stringify({ t: 'at', n: ++this.n, x: this.x, y: this.y });
    }
}

export class DirectLink implements Link {
    onmessage: Link['onmessage'] = null;
    onclose: Link['onclose'] = null;
    private readonly peer = new RTCPeerConnection();
    /** Reliable and in order, like a WebSocket. */
    private readonly control = this.peer.createDataChannel('control', { negotiated: true, id: 0 });
    private readonly pointer = this.peer.createDataChannel('pointer', {
        negotiated: true,
        id: 1,
        ordered: false,
        maxRetransmits: 0,
    });
    private readonly positions = new Positions((data) => {
        if (this.pointer.readyState === 'open') this.pointer.send(data);
    });

    constructor(info: PointInfo) {
        this.control.onmessage = (event) => {
            // The computer says goodbye with an empty message.
            if (event.data === '') this.ended();
            else this.onmessage?.(event.data as string);
        };
        this.control.onclose = () => this.ended();
        this.peer.onconnectionstatechange = () => {
            if (this.peer.connectionState === 'failed') this.ended();
        };
        void this.introduce(info).catch(() => this.ended());
    }

    send(data: string): void {
        if (this.control.readyState !== 'open') return;
        const position = this.positions.settle();
        if (position) this.control.send(position);
        this.control.send(data);
    }

    move(dx: number, dy: number): void {
        this.positions.move(dx, dy);
    }

    close(): void {
        this.onmessage = this.onclose = null;
        this.positions.stop();
        if (this.control.readyState === 'open') this.control.send('');
        this.peer.close();
    }

    get buffered(): number {
        return this.control.bufferedAmount + this.pointer.bufferedAmount;
    }

    private ended(): void {
        const { onclose } = this;
        this.close();
        onclose?.();
    }

    /**
     * The two sides normally swap descriptions through a server. We know enough
     * to write the computer's ourselves, and it learns ours when we call.
     */
    private async introduce(info: PointInfo): Promise<void> {
        await this.peer.setLocalDescription(await this.peer.createOffer());
        const offer = this.peer.localDescription!.sdp;
        await this.peer.setRemoteDescription({ type: 'answer', sdp: describe(info, offer) });
    }
}

/** The computer's side of the introduction. The user name matches `rtc.rs`. */
export function describe(info: PointInfo, offer: string): string {
    const mid = /^a=mid:(\S+)/m.exec(offer)?.[1] ?? '0';
    const fingerprint = info.fingerprint.toUpperCase().match(/../g)!.join(':');
    return [
        'v=0',
        'o=- 1 1 IN IP4 0.0.0.0',
        's=-',
        't=0 0',
        'a=ice-lite',
        `a=group:BUNDLE ${mid}`,
        'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
        'c=IN IP4 0.0.0.0',
        `a=mid:${mid}`,
        'a=ice-ufrag:remotemouse',
        `a=ice-pwd:${info.password}`,
        `a=fingerprint:sha-256 ${fingerprint}`,
        'a=setup:passive',
        'a=sctp-port:5000',
        'a=max-message-size:65536',
        `a=candidate:1 1 udp 2130706431 ${info.ip} ${info.port} typ host`,
        'a=end-of-candidates',
        '',
    ].join('\r\n');
}
