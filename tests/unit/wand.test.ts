import assert from 'node:assert/strict';
import test from 'node:test';
import { Wand } from '../../web/phone/wand';

type Vector = [number, number, number];
const RADIANS = Math.PI / 180;

/** A phone in a hand: `noise` is its trembling, in degrees per second. */
function setup(beta = 20, gamma = 0) {
    const at = { x: 0, y: 0 };
    const events: string[] = [];
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    const wand = new Wand(
        (dx, dy) => {
            at.x += dx;
            at.y += dy;
            events.push('move');
        },
        () => events.push('broke'),
    );
    wand.tilt(beta, gamma);
    /** Turn steadily, at 60 readings a second. */
    const turn = (rate: Vector, ms: number, noise = 1) => {
        for (let passed = 0; passed < ms; passed += 1000 / 60) {
            wand.turn(rate.map((r) => r + random() * noise) as Vector, 1 / 60);
        }
    };
    const settle = () => turn([0, 0, 0], 700);
    settle();
    at.x = at.y = events.length = 0;
    return { wand, at, turn, settle, events };
}

/** Turning to the right about the true vertical, as the phone's sensor sees it. */
function right(degreesPerSecond: number, beta: number, gamma: number): Vector {
    const [b, g] = [beta * RADIANS, gamma * RADIANS];
    const up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    return up.map((v) => -v * degreesPerSecond) as Vector;
}

const near = (at: { x: number; y: number }, x: number, y: number, slack = 0.4, what = '') =>
    assert.ok(Math.hypot(at.x - x, at.y - y) < slack, `${what} ${JSON.stringify(at)}, not ${x}, ${y}`);

test('turning right goes right, however the phone is held', () => {
    for (const [beta, gamma] of [[0, 0], [20, 0], [60, 0], [20, 45], [10, -70], [-15, 20], [88, 0]]) {
        const { at, turn, settle } = setup(beta, gamma);
        turn(right(40, beta, gamma), 500);
        settle();
        near(at, 20, 0, 1, `beta ${beta}, gamma ${gamma}:`);
    }
});

test('raising the tip goes up, also when the phone lies on its side', () => {
    const flat = setup(20, 0);
    flat.turn([40, 0, 0], 500);
    flat.settle();
    near(flat.at, 0, -20, 1);
    const side = setup(0, 90);
    side.turn([0, 0, 40], 500);
    side.settle();
    near(side.at, 0, -20, 1);
});

test('the same angle covers the same distance, slow or fast, there and back', () => {
    const { at, turn, settle } = setup(0);
    turn([0, 0, -5], 4000);
    settle();
    near(at, 20, 0);
    turn([0, 0, 200], 100);
    settle();
    near(at, 0, 0, 0.8);
});

test('a sweep is followed closely', () => {
    const { at, turn } = setup(0);
    turn([0, 0, -100], 300);
    assert.ok(at.x > 28, `behind by ${30 - at.x} degrees`);
});

test('trembling is mostly smoothed away', () => {
    const { wand, at } = setup(0);
    const seen: number[] = [];
    for (let i = 0; i < 300; i++) {
        // 9 Hz, by a tenth of a degree either way.
        const rate = 0.1 * 2 * Math.PI * 9 * Math.cos((2 * Math.PI * 9 * i) / 60);
        wand.turn([0, 0, rate], 1 / 60);
        if (i > 60) seen.push(at.x);
    }
    const swing = Math.max(...seen) - Math.min(...seen);
    assert.ok(swing < 0.2 * 0.5, `${swing} of 0.2 degrees`);
});

test('a press keeps the pointer where it was just before the thumb landed', () => {
    const { wand, at, turn, settle, events } = setup();
    turn([0, 0, -20], 500);
    settle();
    const aimed = { ...at };
    turn([-8, 0, 0], 50);
    wand.hold();
    near(at, aimed.x, aimed.y, 0.1, 'undone:');
    const pressed = { ...at };
    turn([-10, 0, 0], 80);
    wand.release();
    turn([14, 0, 0], 80);
    assert.deepEqual(at, pressed, 'and a second tap lands there, too');
    turn([0, 0, 0], 1000);
    assert.ok(!events.includes('broke'));
});

test('a clear movement while pressed drags, without losing alignment', () => {
    const { wand, at, turn, settle, events } = setup();
    wand.hold();
    events.length = 0;
    turn([0, 0, -30], 400);
    settle();
    assert.equal(events[0], 'broke', 'told before anything moves');
    // The phone is tilted up by 20 degrees, so its z axis is not quite vertical.
    near(at, 12 * Math.cos(20 * RADIANS), 0, 0.5);
});

test('scrolling holds the pointer firmly, and it returns to where the phone points', () => {
    const { wand, at, turn } = setup(0);
    wand.hold(true);
    const { x } = at;
    turn([0, 0, -20], 500);
    assert.equal(at.x, x);
    wand.release();
    turn([0, 0, 0], 1200);
    near(at, 10, 0, 0.6);
});

test('repositioning does not move the pointer, then or later', () => {
    const { wand, at, turn } = setup(0);
    wand.hold(true);
    const { x, y } = at;
    turn([30, 0, -30], 500);
    wand.realign();
    turn([0, 0, 0], 1000);
    near(at, x, y, 0.3);
});

test('lying on a table: the sensor’s own drift is learned, and a bump is ignored', () => {
    const { at, turn } = setup(0);
    const drift: Vector = [0.4, -0.3, 0.6];
    turn(drift, 4000, 0.05);
    const rested = { ...at };
    turn(drift, 60_000, 0.05);
    turn([0.4, -0.3, 20], 60);
    turn(drift, 3000, 0.05);
    assert.deepEqual(at, rested);
    turn([0.4, -0.3, -29.4], 500);
    turn(drift, 1000, 1);
    near(at, rested.x + 14, rested.y, 1.6, 'picked up:');
});

test('lowering an arm leaves the pointer alone', () => {
    const { wand, at, turn } = setup(0);
    wand.tilt(-70, 0);
    turn([0, 0, 0], 50);
    const { x, y } = at;
    turn([-60, 0, 0], 500);
    turn([60, 0, 0], 500);
    assert.deepEqual(at, { x, y });
    wand.tilt(0, 0);
    turn([0, 0, 0], 1000);
    near(at, 0, 0, 0.6, 'and it is still aligned:');
});
