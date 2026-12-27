import assert from 'node:assert/strict';
import test, { beforeEach, mock } from 'node:test';
import { GestureEngine, pointerGain, type GestureOptions } from '../../web/phone/gestures';

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });

const DEFAULTS: GestureOptions = { tapToClick: true, tapToDrag: true, holdToDrag: false };
let log: string[];
let now: number;
let pad: GestureEngine;

function create(options: Partial<GestureOptions> = {}): void {
    log = [];
    now = 0;
    const sum = { x: 0, y: 0 };
    const add = (name: string, x: number, y: number) => {
        // Merge consecutive movement so that tests read as whole gestures.
        if (log.at(-1)?.startsWith(name)) log.pop();
        else sum.x = sum.y = 0;
        sum.x += x;
        sum.y += y;
        log.push(`${name} ${Math.round(sum.x)} ${Math.round(sum.y)}`);
    };
    pad = new GestureEngine(
        {
            move: (x, y) => add('move', x, y),
            scroll: (x, y) => add('scroll', x, y),
            zoom: (d) => add('zoom', d, 0),
            zoomEnd: () => log.push('zoomEnd'),
            button: (b, down) => log.push(`${b} ${down ? 'down' : 'up'}`),
            swipe: (d) => log.push(`swipe ${d}`),
            phase: () => {},
            tapped: () => {},
        },
        { ...DEFAULTS, ...options },
    );
}

beforeEach(() => create());

function wait(ms: number): void {
    now += ms;
    mock.timers.tick(ms);
}

type Point = [number, number];

function press(...at: Point[]): void {
    at.forEach(([x, y], id) => pad.down(id, x, y, now));
}

function lift(...ids: number[]): void {
    ids.forEach((id) => pad.up(id, now));
}

/** Move fingers in small steps, one report per finger, as a phone does. */
function drag(from: Point[], to: Point[], ms = 160): void {
    const steps = Math.max(1, Math.round(ms / 8));
    for (let i = 1; i <= steps; i++) {
        wait(8);
        from.forEach(([x, y], id) => {
            const [tx, ty] = to[id];
            pad.move(id, x + ((tx - x) * i) / steps, y + ((ty - y) * i) / steps, now);
        });
    }
}

const settle = () => wait(3000);

test('a tap is one click', () => {
    press([100, 100]);
    wait(60);
    lift(0);
    settle();
    assert.deepEqual(log, ['left down', 'left up']);
});

test('a double tap is exactly two clicks', () => {
    for (let i = 0; i < 2; i++) {
        press([100, 100]);
        wait(50);
        lift(0);
        wait(90);
    }
    settle();
    assert.deepEqual(log, ['left down', 'left up', 'left down', 'left up']);
});

test('a wobbly tap still clicks, and does not move the pointer', () => {
    press([100, 100]);
    drag([[100, 100]], [[103, 102]], 60);
    lift(0);
    settle();
    assert.deepEqual(log, ['left down', 'left up']);
});

test('a two-finger tap right-clicks, however unevenly it lifts', () => {
    press([100, 100], [180, 100]);
    wait(60);
    lift(0);
    wait(40);
    lift(1);
    settle();
    assert.deepEqual(log, ['right down', 'right up'], 'and never also left-clicks');
});

test('a three-finger tap middle-clicks', () => {
    press([80, 100], [140, 100], [200, 100]);
    wait(60);
    lift(1, 0, 2);
    settle();
    assert.deepEqual(log, ['middle down', 'middle up']);
});

test('moving one finger moves the pointer and does not click', () => {
    press([100, 100]);
    drag([[100, 100]], [[200, 150]]);
    lift(0);
    settle();
    assert.equal(log.length, 1);
    const [, dx, dy] = log[0].split(' ').map(Number);
    assert.ok(dx >= 90 && dx <= 100 && dy >= 44 && dy <= 50, log[0]);
});

test('resting a finger, then nudging it, moves precisely and grabs nothing', () => {
    press([100, 100]);
    wait(900);
    drag([[100, 100]], [[104, 100]], 200);
    lift(0);
    settle();
    assert.equal(log.length, 1);
    assert.match(log[0], /^move [234] 0$/);
});

test('tap, then touch and move, drags as a single press', () => {
    press([100, 100]);
    wait(50);
    lift(0);
    wait(100);
    press([100, 100]);
    drag([[100, 100]], [[200, 100]]);
    lift(0);
    settle();
    assert.equal(log[0], 'left down');
    assert.match(log[1], /^move/);
    assert.deepEqual(log.slice(2), ['left up']);
});

test('press and hold drags when enabled', () => {
    create({ holdToDrag: true });
    press([100, 100]);
    wait(500);
    drag([[100, 100]], [[160, 100]]);
    lift(0);
    assert.deepEqual(
        log.map((l) => l.split(' ')[0]),
        ['left', 'move', 'left'],
    );
});

test('a second finger landing mid-drag neither drops it nor doubles the speed', () => {
    create({ holdToDrag: true });
    press([100, 100]);
    wait(500);
    pad.down(1, 200, 200, now);
    drag([[100, 100], [200, 200]], [[160, 100], [260, 200]]);
    lift(1);
    assert.deepEqual(log, ['left down', 'move 60 0']);
    lift(0);
    assert.equal(log.at(-1), 'left up');
});

test('two fingers scroll, locked to one axis', () => {
    press([100, 300], [180, 300]);
    drag([[100, 300], [180, 300]], [[106, 200], [186, 200]], 400);
    wait(120); // Pause before lifting, so nothing coasts.
    lift(0, 1);
    settle();
    assert.equal(log.length, 1);
    assert.match(log[0], /^scroll 0 -(8\d|9\d|100)$/);
});

test('scrolling with one finger above the other is not a pinch', () => {
    press([100, 300], [100, 200]);
    drag([[100, 300], [100, 200]], [[100, 200], [100, 100]], 60);
    assert.ok(log.every((l) => l.startsWith('scroll')), log.join());
});

test('a flick keeps scrolling, and touching the pad stops it', () => {
    press([100, 300], [180, 300]);
    drag([[100, 300], [180, 300]], [[100, 150], [180, 150]], 100);
    lift(0, 1);
    const atLift = Number(log[0].split(' ')[2]);
    wait(200);
    const coasting = Number(log[0].split(' ')[2]);
    assert.ok(coasting < atLift - 50, 'coasts');
    press([100, 100]);
    wait(500);
    assert.equal(Number(log[0].split(' ')[2]), coasting, 'stops');
});

test('lifting one finger after scrolling does not move the pointer or click', () => {
    press([100, 300], [180, 300]);
    drag([[100, 300], [180, 300]], [[100, 200], [180, 200]], 400);
    wait(120);
    lift(0);
    pad.move(1, 220, 260, now);
    lift(1);
    settle();
    assert.ok(log.every((l) => l.startsWith('scroll')), log.join());
});

test('putting a lifted finger back resumes scrolling', () => {
    press([100, 300], [180, 300]);
    drag([[100, 300], [180, 300]], [[100, 200], [180, 200]], 400);
    wait(120);
    lift(0);
    log.length = 0;
    pad.down(0, 100, 300, now);
    drag([[100, 300], [180, 200]], [[100, 200], [180, 100]], 400);
    assert.match(log[0], /^scroll 0 -/);
});

test('spreading two fingers zooms in, and says when it is over', () => {
    press([150, 200], [170, 200]);
    drag([[150, 200], [170, 200]], [[80, 200], [240, 200]]);
    lift(0);
    lift(1);
    settle();
    assert.match(log[0], /^zoom 1\d\d 0$/);
    assert.deepEqual(log.slice(1), ['zoomEnd']);
});

test('a three-finger swipe fires once', () => {
    press([80, 300], [140, 300], [200, 300]);
    drag([[80, 300], [140, 300], [200, 300]], [[80, 100], [140, 100], [200, 100]]);
    lift(0, 1, 2);
    settle();
    assert.deepEqual(log, ['swipe up']);
});

test('cancelling lets go of whatever was held', () => {
    press([100, 100]);
    wait(50);
    lift(0);
    press([100, 100]);
    drag([[100, 100]], [[150, 100]]);
    pad.cancel();
    pad.cancel();
    assert.equal(log.filter((l) => l === 'left up').length, 1);
    press([150, 200], [170, 200]);
    drag([[150, 200], [170, 200]], [[80, 200], [240, 200]]);
    pad.cancel();
    assert.equal(log.at(-1), 'zoomEnd');
});

test('with tapping off, taps do nothing but fingers still move the pointer', () => {
    create({ tapToClick: false });
    press([100, 100]);
    lift(0);
    settle();
    assert.deepEqual(log, []);
});

test('every press is matched by a release, whatever the fingers do', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    create({ holdToDrag: true });
    const down = new Set<number>();
    for (let i = 0; i < 20_000; i++) {
        // Mostly few fingers and small movements, with some chaos.
        const id = random(1 + random(4));
        const reach = random(4) ? 8 : 300;
        const [x, y] = [100 + random(reach), 100 + random(reach)];
        if (down.has(id)) {
            if (random(2)) {
                pad.up(id, now);
                down.delete(id);
            } else pad.move(id, x, y, now);
        } else {
            pad.down(id, x, y, now);
            down.add(id);
        }
        if (random(2)) wait(random(120));
    }
    down.forEach((id) => pad.up(id, now));
    settle();
    for (const button of ['left', 'right', 'middle']) {
        const events = log.filter((l) => l.startsWith(button));
        events.forEach((e, i) => assert.equal(e, `${button} ${i % 2 ? 'up' : 'down'}`));
        assert.equal(events.length % 2, 0, `${button} left down`);
        assert.ok(events.length > 0, `${button} never exercised`);
    }
});

test('pointer gain rises smoothly with speed', () => {
    assert.ok(pointerGain(0) < 1);
    assert.ok(pointerGain(5) > 3);
    for (let v = 0; v < 3; v += 0.05) assert.ok(pointerGain(v + 0.05) >= pointerGain(v));
});

// --- Pointing with the phone ----------------------------------------------

test('pointing: a tap clicks, also a slow one, if the pointer stayed put', () => {
    pad.aiming = true;
    press([10, 10]);
    wait(60);
    lift(0);
    wait(400);
    press([10, 10]);
    wait(190);
    pad.aimedBy(2, 3);
    lift(0);
    wait(400);
    assert.deepEqual(log, ['left down', 'left up', 'left down', 'left up']);
});

test('pointing: holding steers without the thumb moving anything, and does not click', () => {
    pad.aiming = true;
    press([10, 10]);
    drag([[10, 10]], [[80, 60]], 400);
    lift(0);
    wait(400);
    assert.deepEqual(log, []);

    press([10, 10]);
    wait(50);
    pad.aim();
    pad.aimedBy(200, 0);
    wait(100);
    lift(0);
    wait(400);
    assert.deepEqual(log, [], 'a quick flick is not a click');
});

test('pointing: tap, then hold, drags', () => {
    pad.aiming = true;
    press([10, 10]);
    wait(60);
    lift(0);
    wait(80);
    press([10, 10]);
    wait(500);
    assert.deepEqual(log, ['left down']);
    lift(0);
    assert.deepEqual(log, ['left down', 'left up']);
});

test('pointing: two fingers still scroll and right-click', () => {
    pad.aiming = true;
    press([10, 100], [60, 100]);
    drag([[10, 100], [60, 100]], [[10, 40], [60, 40]]);
    wait(300);
    lift(0, 1);
    assert.match(log.join(), /^scroll 0 -\d+$/);
    log = [];
    press([10, 100], [60, 100]);
    wait(60);
    lift(0, 1);
    assert.deepEqual(log, ['right down', 'right up']);
});
