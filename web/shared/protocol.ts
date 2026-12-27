/**
 * The wire protocol: one JSON object per message, tagged by `t`.
 * Mirrors `crates/core/src/protocol.rs`, which is what validates it.
 */

export const PROTOCOL_VERSION = 3;

/** Longest `text` accepted in one message, in Unicode code points. */
export const MAX_TEXT_CHARS = 1000;
/** Most deletions accepted in one message. */
export const MAX_DELETE = 1000;

export type Os = 'mac' | 'windows' | 'linux';
export type Button = 'left' | 'middle' | 'right';
export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta';
export type PairMethod = 'qr' | 'pin';
export type DenyReason = 'wrongCode' | 'lockedOut' | 'unknownDevice';

export type InputMessage =
    | { t: 'move'; dx: number; dy: number }
    | { t: 'button'; button: Button; down: boolean }
    /** Positive `dy` moves content down, as a finger dragging it would. */
    | { t: 'scroll'; dx: number; dy: number }
    | { t: 'zoom'; delta: number }
    | { t: 'zoomEnd' }
    /** Delete `del` characters before the caret, then type `text`. */
    | { t: 'text'; del: number; text: string }
    | { t: 'key'; key: string; mods?: Modifier[] };

export type ClientMessage =
    | InputMessage
    | { t: 'pair'; method: PairMethod; name: string; nonce: string; proof: string }
    | { t: 'resume'; id: string; proof: string }
    | { t: 'ping'; ts: number }
    /** Where the pointer has got to since `ready`. See `links.ts`. */
    | { t: 'at'; n: number; x: number; y: number }
    | { t: 'unpair' };

/** Everything needed to reach the computer from the secure page. */
export interface PointInfo {
    page: string;
    ip: string;
    port: number;
    fingerprint: string;
    password: string;
}

export type ServerMessage =
    | { t: 'hello'; version: number; nonce: string; host: string; os: Os }
    | { t: 'paired'; id: string }
    | { t: 'ready'; point?: PointInfo }
    | { t: 'denied'; reason: DenyReason; retryAfter: number; nonce: string }
    /** `screen` is the size of the main one, in the pixels the pointer moves by. */
    | { t: 'state'; input: boolean; paused: boolean; screen?: [number, number] }
    | { t: 'pong'; ts: number }
    | { t: 'removed' };
