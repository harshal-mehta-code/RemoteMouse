import assert from 'node:assert/strict';
import test from 'node:test';
import { Outbox } from '../../web/phone/outbox';
import type { InputMessage } from '../../web/shared/protocol';

function setup(clear = () => true) {
    const sent: InputMessage[] = [];
    let frame: (() => void) | null = null;
    const outbox = new Outbox((m) => sent.push(m), clear, (run) => (frame = run));
    const tick = () => {
        const run = frame;
        frame = null;
        run?.();
    };
    return { sent, outbox, tick };
}

test('sends one move per frame', () => {
    const { sent, outbox, tick } = setup();
    outbox.move(1, 2);
    outbox.move(3, 4);
    assert.deepEqual(sent, []);
    tick();
    assert.deepEqual(sent, [{ t: 'move', dx: 4, dy: 6 }]);
    tick();
    assert.equal(sent.length, 1);
});

test('slow movement adds up instead of vanishing', () => {
    const { sent, outbox, tick } = setup();
    for (let i = 0; i < 10; i++) {
        outbox.move(0.25, -0.25);
        tick();
    }
    const total = sent.reduce((sum, m) => sum + (m.t === 'move' ? m.dx : 0), 0);
    assert.equal(total, 2);
});

test('a click goes after the movement that led to it', () => {
    const { sent, outbox } = setup();
    outbox.move(5, 0);
    outbox.post({ t: 'button', button: 'left', down: true });
    assert.deepEqual(sent.map((m) => m.t), ['move', 'button']);
});

test('movement waits while the network is backed up', () => {
    let clear = false;
    const { sent, outbox, tick } = setup(() => clear);
    outbox.move(5, 0);
    tick();
    outbox.move(5, 0);
    assert.deepEqual(sent, []);
    clear = true;
    tick();
    assert.deepEqual(sent, [{ t: 'move', dx: 10, dy: 0 }]);
});
