/** Pointing with the phone: a made-up gyroscope, and a real direct connection. */
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test, { after, before } from 'node:test';
import { closeBrowser, eventually, newPhone, startComputer, total } from './harness.mjs';

let computer;
before(async () => {
    const port = await new Promise((resolve) => {
        const probe = createServer().listen(0, () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
    // Browsers trust 127.0.0.1 like HTTPS, so it can stand in for the web.
    computer = await startComputer(port, { args: [`--point-page=http://127.0.0.1:${port}/index.html`] });
});
after(async () => {
    await computer.stop();
    await closeBrowser();
});

/** Turn the phone at some degrees per second about its x, y and z axes. */
async function turn(page, rate, ms = 400) {
    await page.evaluate(([[alpha, beta, gamma], ms]) => new Promise((done) => {
        const started = performance.now();
        const tick = () => {
            window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: 0, gamma: 0 }));
            window.dispatchEvent(new DeviceMotionEvent('devicemotion', { rotationRate: { alpha, beta, gamma } }));
            if (performance.now() - started < ms) requestAnimationFrame(tick);
            else done();
        };
        tick();
    }), [rate, ms]);
}

/** A sensor at rest, as one always is running. */
const sensor = (page) => page.addInitScript(() => {
    setInterval(() => window.dispatchEvent(new DeviceMotionEvent('devicemotion', {
        rotationRate: { alpha: 0, beta: 0, gamma: 0 },
    })), 100);
});

/** `asks` is how the browser says that it needs a tap first, if it does. */
async function pointingPhone({ asks = null } = {}) {
    const phone = await newPhone();
    const { page } = phone;
    const sockets = [];
    page.on('websocket', (ws) => ws.url().endsWith('/ws') && sockets.push(ws));
    await sensor(page);
    await page.addInitScript((asks) => {
        DeviceMotionEvent.requestPermission = asks && (async () => {
            if (navigator.userActivation.isActive) return window.answer ?? 'granted';
            if (asks === 'throws') throw new Error('needs a tap');
            return 'prompt';
        });
    }, asks);
    await page.goto(computer.link);
    await phone.ready();
    sockets.length = 0;
    await page.getByRole('button', { name: 'Point', exact: true }).tap();
    await page.waitForURL(/index\.html/);
    await phone.ready();
    assert.equal(new URL(page.url()).hash, '', 'the key leaves the address bar');
    assert.equal(sockets.length, 0, 'connected directly, not through the WebSocket');
    computer.input.length = 0;
    return phone;
}

const pressed = (page) => page.locator('#point[aria-pressed=true]').waitFor();

test('hold to point, let go to freeze, tap to click', async () => {
    const phone = await pointingPhone();
    const { page, at, touch, tap } = phone;
    await pressed(page);

    await turn(page, [0, 0, -60]);
    await page.waitForTimeout(100);
    assert.deepEqual(computer.input, [], 'nothing moves until held');

    const thumb = await at(0.5, 0.6);
    await touch('touchStart', [thumb]);
    await turn(page, [0, 0, -60]);
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    const [x, y] = total(computer.input, 'move');
    assert.ok(x > 250 && x < 1200 && Math.abs(y) < 5, `to the right: ${x}, ${y}`);
    assert.ok(computer.input.every((l) => l.startsWith('move')), 'and no click');
    computer.input.length = 0;

    await turn(page, [0, 0, -60]);
    await tap(thumb);
    await computer.expect(/^left down\nleft up$/);
    assert.deepEqual(phone.errors, []);
    await page.context().close();
});

test('tap, then hold and turn, drags; the button follows the last movement', async () => {
    const phone = await pointingPhone();
    const { page, at, touch, tap } = phone;
    await pressed(page);
    const thumb = await at(0.5, 0.6);
    await tap(thumb);
    await touch('touchStart', [thumb]);
    await turn(page, [60, 0, 0]);
    await touch('touchEnd', []);
    await computer.expect(/^left down\n(move -?\d+ -\d+\n)+left up$/);
    await page.context().close();
});

for (const [browser, asks] of [['Safari', 'throws'], ['Chrome', 'prompts']]) test(`${browser} asks for permission, once tapped`, async () => {
    const phone = await pointingPhone({ asks });
    const { page } = phone;
    await page.getByRole('button', { name: 'Start pointing' }).tap();
    await pressed(page);
    assert.equal(await page.locator('#notice').isVisible(), false);

    // Back to a trackpad, on the same page.
    await page.getByRole('button', { name: 'Point', exact: true }).tap();
    await phone.slide([await phone.at(0.2, 0.3)], [await phone.at(0.7, 0.3)]);
    await eventually(() => total(computer.input, 'move')[0] > 100, 'movement by touch');
    await page.context().close();
});

test('refusing motion access leaves a working trackpad', async () => {
    const phone = await pointingPhone({ asks: 'throws' });
    const { page } = phone;
    await page.evaluate(() => (window.answer = 'denied'));
    await page.getByRole('button', { name: 'Start pointing' }).tap();
    await page.getByText('Motion access is off').waitFor();
    await page.getByRole('button', { name: 'Use the trackpad' }).tap();
    await phone.tap(await phone.at(0.4, 0.5));
    await computer.expect(/^left down\nleft up$/);
    await page.context().close();
});

test('removing the phone on the computer also ends a direct connection', async () => {
    const phone = await pointingPhone();
    const { page, at, touch } = phone;
    const box = await page.locator('[data-button=left]').boundingBox();
    await touch('touchStart', [[box.x + 30, box.y + 30]]);
    await computer.expect(/^left down$/);
    computer.command('forget');
    await computer.expect(/^left up$/);
    await page.getByText('This phone was removed on the computer.').waitFor();
    void at;
    await page.context().close();
});

test('without the internet, pointing explains itself', async () => {
    const phone = await newPhone();
    const { page } = phone;
    await page.goto(computer.link);
    await phone.ready();
    await page.route(/index\.html/, (route) => route.abort());
    await page.getByRole('button', { name: 'Point', exact: true }).tap();
    await page.getByText('Pointing needs the internet to start').waitFor();
    await page.getByRole('button', { name: 'Use the trackpad' }).tap();
    assert.equal(await page.locator('#notice').isVisible(), false);
    await page.context().close();
});
