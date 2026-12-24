/**
 * HMAC-SHA256 over ASCII strings, returning hex.
 *
 * `crypto.subtle` would do this, but browsers only expose it on HTTPS pages and
 * this one is served over plain HTTP by the computer being controlled.
 */
export function hmacHex(key: string, message: string): string {
    let k = ascii(key);
    if (k.length > 64) k = sha256(k);
    const inner = new Uint8Array(64).fill(0x36);
    const outer = new Uint8Array(64).fill(0x5c);
    k.forEach((byte, i) => {
        inner[i] ^= byte;
        outer[i] ^= byte;
    });
    return hex(sha256(concat(outer, sha256(concat(inner, ascii(message))))));
}

export function randomHex(bytes: number): string {
    // Unlike `subtle`, this is available without HTTPS.
    return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

function ascii(text: string): Uint8Array {
    return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function hex(bytes: Uint8Array): string {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
}

/** The first 32 bits of the fractional part of `n`. */
const fraction = (n: number) => ((n - Math.floor(n)) * 2 ** 32) | 0;

/** SHA-256's constants are roots of the first 64 primes. */
const PRIMES: number[] = [];
for (let n = 2; PRIMES.length < 64; n++) {
    if (PRIMES.every((p) => n % p !== 0)) PRIMES.push(n);
}
const ROUND = PRIMES.map((p) => fraction(Math.cbrt(p)));
const INITIAL = PRIMES.slice(0, 8).map((p) => fraction(Math.sqrt(p)));

const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function sha256(data: Uint8Array): Uint8Array {
    const padded = new Uint8Array(((data.length + 72) >> 6) << 6);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 4, data.length * 8);

    const hash = [...INITIAL];
    const w = new Int32Array(64);
    for (let block = 0; block < padded.length; block += 64) {
        for (let i = 0; i < 64; i++) {
            if (i < 16) {
                w[i] = view.getInt32(block + i * 4);
                continue;
            }
            const a = w[i - 15];
            const b = w[i - 2];
            const s0 = rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3);
            const s1 = rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }

        let [a, b, c, d, e, f, g, h] = hash;
        for (let i = 0; i < 64; i++) {
            const s1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
            const t1 = (h + s1 + ((e & f) ^ (~e & g)) + ROUND[i] + w[i]) | 0;
            const s0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
            const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
            [h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
        }
        [a, b, c, d, e, f, g, h].forEach((v, i) => (hash[i] = (hash[i] + v) | 0));
    }

    const out = new DataView(new ArrayBuffer(32));
    hash.forEach((v, i) => out.setInt32(i * 4, v));
    return new Uint8Array(out.buffer);
}
