import assert from 'node:assert/strict';
import test from 'node:test';
import { Wand } from '../../web/phone/wand';

type Vector = [number, number, number];
const RADIANS = Math.PI / 180;

function setup(beta = 20, gamma = 0) {
    const at = { x: 0, y: 0 };
    let t = 0;
    const wand = new Wand((dx, dy) => {
        at.x += dx;
        at.y += dy;
    });
    wand.tilt(beta, gamma);
    /** Turn steadily, at 60 readings a second. */
    const turn = (rate: Vector, ms: number, noise = 0) => {
        for (let passed = 0; passed < ms; passed += 1000 / 60) {
            t += 1000 / 60;
            wand.turn(rate.map((r) => r + (Math.random() - 0.5) * noise) as Vector, 1 / 60, t);
        }
    };
    return { wand, at, turn };
}

/** Turning to the right about the true vertical, as the phone's sensor sees it. */
function right(degreesPerSecond: number, beta: number, gamma: number): Vector {
    const [b, g] = [beta * RADIANS, gamma * RADIANS];
    const up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    return up.map((v) => -v * degreesPerSecond) as Vector;
}

test('turning right moves right, however the phone is held', () => {
    for (const [beta, gamma] of [[0, 0], [20, 0], [60, 0], [20, 45], [10, -70], [-15, 20], [88, 0]]) {
        const { wand, at, turn } = setup(beta, gamma);
        wand.start();
        turn(right(40, beta, gamma), 500);
        const held = `beta ${beta}, gamma ${gamma}: ${at.x}, ${at.y}`;
        assert.ok(at.x > 300, held);
        assert.ok(Math.abs(at.y) < at.x * 0.02, held);
    }
});

test('raising the tip moves up, also when the phone lies on its side', () => {
    const flat = setup(20, 0);
    flat.wand.start();
    flat.turn([40, 0, 0], 500);
    assert.ok(flat.at.y < -300 && Math.abs(flat.at.x) < 5, JSON.stringify(flat.at));

    const side = setup(0, 90);
    side.wand.start();
    side.turn([0, 0, 40], 500);
    assert.ok(side.at.y < -300 && Math.abs(side.at.x) < 5, JSON.stringify(side.at));
});

test('nothing moves unless held', () => {
    const { wand, at, turn } = setup();
    turn([100, 100, 100], 500);
    assert.deepEqual(at, { x: 0, y: 0 });
    wand.start();
    wand.stop();
    turn([100, 100, 100], 500);
    assert.deepEqual(at, { x: 0, y: 0 });
});

test('a hand held still, with a drifting sensor, stays put', () => {
    const { wand, at, turn } = setup();
    wand.start();
    turn([0.3, 0.2, -0.3], 5000, 1.5);
    assert.ok(Math.hypot(at.x, at.y) < 12, JSON.stringify(at));
});

test('aiming is fine and sweeping is fast, over the same angle', () => {
    const slow = setup(0);
    slow.wand.start();
    slow.turn([0, 0, -5], 2000);
    const fast = setup(0);
    fast.wand.start();
    fast.turn([0, 0, -100], 100 + 70);
    assert.ok(slow.at.x > 100 && slow.at.x < 200, `10 degrees slowly: ${slow.at.x}`);
    assert.ok(fast.at.x > slow.at.x * 2, `17 degrees fast: ${fast.at.x}`);
});

test('the nudge of letting go is undone, but a real movement is not', () => {
    const { wand, at, turn } = setup();
    wand.start();
    turn([0, 0, -40], 600);
    turn([0, 0, 0], 400);
    const aimed = { ...at };
    turn([8, 0, 0], 50);
    assert.notDeepEqual(at, aimed);
    wand.stop();
    assert.ok(Math.hypot(at.x - aimed.x, at.y - aimed.y) < 1, JSON.stringify([aimed, at]));

    wand.start();
    turn([0, 0, -100], 300);
    const swept = at.x;
    wand.stop();
    assert.equal(at.x, swept);
});
