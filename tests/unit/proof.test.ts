import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { hmacHex, randomHex } from '../../web/phone/hmac';

test('matches RFC 4231, as the Rust side does', () => {
    assert.equal(
        hmacHex('Jefe', 'what do ya want for nothing?'),
        '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
});

test('matches Node at every length around the block boundaries', () => {
    for (const keyLength of [0, 1, 32, 63, 64, 65, 200]) {
        for (let length = 0; length < 140; length++) {
            const [key, message] = ['k'.repeat(keyLength), 'm'.repeat(length)];
            const expected = createHmac('sha256', key).update(message).digest('hex');
            assert.equal(hmacHex(key, message), expected, `${keyLength}/${length}`);
        }
    }
});

test('nonces are random hex', () => {
    assert.match(randomHex(16), /^[0-9a-f]{32}$/);
    assert.notEqual(randomHex(16), randomHex(16));
});
