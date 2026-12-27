import assert from 'node:assert/strict';
import test from 'node:test';
import { Wand } from '../../web/phone/wand';

type Vector = [number, number, number];
const RADIANS = Math.PI / 180;

/** A phone in a hand: `noise` is its trembling, in degrees per second. */
function setup(beta = 20, gamma = 0) {
    const at = { x: 0, y: 0 };
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    const wand = new Wand((dx, dy) => {
        at.x += dx;
        at.y += dy;
    });
    wand.tilt(beta, gamma);
    /** Turn steadily, at 60 readings a second. */
    const turn = (rate: Vector, ms: number, noise = 1) => {
        for (let passed = 0; passed < ms; passed += 1000 / 60) {
            wand.turn(rate.map((r) => r + random() * noise) as Vector, 1 / 60);
        }
    };
    const settle = () => turn([0, 0, 0], 700);
    settle();
    at.x = at.y = 0;
    return { wand, at, turn, settle };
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

test('a hand that is never still does not move a parked pointer', () => {
    const { wand, at, turn, settle } = setup(0);
    turn([0, 0, -40], 400);
    settle();
    const parked = { ...at };
    // A minute of swaying by a degree and trembling by a tenth.
    for (let i = 0; i < 3600; i++) {
        const t = i / 60;
        const wave = (degrees: number, hz: number) =>
            degrees * 2 * Math.PI * hz * Math.cos(2 * Math.PI * hz * t);
        wand.turn([wave(0.6, 0.23) + wave(0.1, 8), 0, wave(1, 0.15) + wave(0.1, 9)], 1 / 60);
    }
    assert.deepEqual(at, parked);
    turn([0, 0, -40], 400);
    settle();
    near(at, parked.x + 16, parked.y, 1.6, 'a clear turn moves it on:');
});

test('leaving a parked spot starts smoothly', () => {
    const { wand, at } = setup(0);
    let [last, biggest] = [at.x, 0];
    for (let i = 0; i < 30; i++) {
        wand.turn([0, 0, -30], 1 / 60);
        biggest = Math.max(biggest, at.x - last);
        last = at.x;
    }
    // Half a degree per reading is what the phone itself does.
    assert.ok(biggest < 0.85, `${biggest} degrees at once`);
    assert.ok(at.x > 14, `and catches up: ${at.x}`);
});

test('while touched, turning does nothing, then or later', () => {
    const { wand, at, turn, settle } = setup(0);
    turn([0, 0, -20], 500);
    wand.touch();
    const { x, y } = at;
    turn([30, 0, -30], 500);
    wand.lift();
    settle();
    assert.deepEqual(at, { x, y });
    turn([0, 0, -30], 500);
    settle();
    near(at, x + 15, y, 1, 'and it goes on from there:');
});

test('a thumb landing mid-turn does not nudge the pointer', () => {
    const { wand, at, turn } = setup(0);
    turn([0, 0, -30], 500);
    turn([0, 0, 0], 60, 0);
    turn([-8, 0, 0], 50, 0);
    const nudged = at.y;
    wand.steady();
    assert.ok(nudged > 0.1 && at.y < nudged / 2, `${nudged}, then ${at.y}`);
});

test('lying on a table reveals the drift of the sensor, which is then removed', () => {
    const { at, turn } = setup(0);
    const drift: Vector = [0.4, -0.3, 0.6];
    turn(drift, 60_000, 0.05);
    const rested = { ...at };
    turn([0.4, -0.3, -29.4], 1000);
    turn(drift, 1000);
    near(at, rested.x + 30, rested.y, 0.6);
});

test('lowering an arm leaves the pointer alone', () => {
    const { wand, at, turn, settle } = setup(0);
    wand.tilt(-70, 0);
    turn([0, 0, 0], 50);
    const before = { ...at };
    turn([-60, 0, 0], 500);
    turn([60, 0, 0], 500);
    wand.tilt(0, 0);
    settle();
    near(at, before.x, before.y, 0.1);
});
