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
    await page.evaluate(async ([rate, ms]) => {
        window.rate = rate;
        await new Promise((done) => setTimeout(done, ms));
        window.rate = [0, 0, 0];
    }, [rate, ms]);
    // The pointer trails a little, by design.
    await page.waitForTimeout(500);
}

/** A sensor in a hand, which is never perfectly still. */
const sensor = (page) => page.addInitScript(() => {
    window.rate = [0, 0, 0];
    setInterval(() => {
        const [alpha, beta, gamma] = window.rate.map((r) => r + Math.random() - 0.5);
        window.dispatchEvent(new DeviceMotionEvent('devicemotion', { rotationRate: { alpha, beta, gamma } }));
    }, 16);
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

const near = ([x, y], [wantX, wantY], slack, what) =>
    assert.ok(Math.abs(x - wantX) < slack && Math.abs(y - wantY) < slack, `${what}: ${x}, ${y}`);

test('the pointer follows the phone, and stays put for a click', async () => {
    const phone = await pointingPhone();
    const { page, at, touch } = phone;
    await pressed(page);

    // The usual 28 degrees across the 1440 pixels that the test computer has.
    await turn(page, [0, 0, -50]);
    near(total(computer.input, 'move'), [20 * 1440 / 28, 0], 160, '20 degrees right');

    // A thumb landing tilts the phone a little.
    computer.input.length = 0;
    await touch('touchStart', [await at(0.5, 0.6)]);
    await turn(page, [-8, 0, 0], 100);
    await touch('touchEnd', []);
    // With no movement in between.
    await computer.expect(/left down\nleft up/);
    assert.deepEqual(phone.errors, []);
    await page.context().close();
});

test('pressing and turning drags, and the button goes first', async () => {
    const phone = await pointingPhone();
    const { page, at, touch } = phone;
    await pressed(page);
    await touch('touchStart', [await at(0.5, 0.6)]);
    await turn(page, [40, 0, 0]);
    await touch('touchEnd', []);
    await eventually(() => computer.input.includes('left up'), 'letting go');
    const from = computer.input.indexOf('left down');
    const dragged = total(computer.input.slice(from, computer.input.indexOf('left up')), 'move');
    near(dragged, [0, -16 * 1440 / 28], 160, '16 degrees up');
    await page.context().close();
});

test('holding Reposition leaves the pointer alone', async () => {
    const phone = await pointingPhone();
    const { page, touch } = phone;
    await pressed(page);
    const box = await page.getByRole('button', { name: 'Hold to reposition' }).boundingBox();
    await touch('touchStart', [[box.x + 30, box.y + 30]]);
    await turn(page, [0, 0, 60]);
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    near(total(computer.input, 'move'), [0, 0], 40, 'still');
    assert.ok(!computer.input.some((l) => l.includes('down')), 'and no click');
    await page.context().close();
});

test('aiming at two corners matches pointing to the screen', async () => {
    const phone = await pointingPhone();
    const { page } = phone;
    await pressed(page);
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await page.getByRole('button', { name: 'Match pointing to my screen' }).tap();
    await page.getByText('Aim at the top left corner').waitFor();
    await page.getByRole('button', { name: 'Set', exact: true }).tap();
    await page.getByText('Aim at the bottom right corner').waitFor();
    // Half as large as usual: 14 degrees wide.
    await turn(page, [-22, 0, -35]);
    await page.getByRole('button', { name: 'Done' }).tap();
    await page.locator('#notice').waitFor({ state: 'hidden' });
    await computer.expect(/move/);
    await page.waitForTimeout(300);
    computer.input.length = 0;
    await turn(page, [0, 0, 25]);
    near(total(computer.input, 'move'), [-10 * 1440 / 14, 0], 200, '10 degrees left');
    const span = await page.evaluate(() => JSON.parse(localStorage.getItem('settings')).pointSpan);
    assert.ok(span > 11 && span < 17, `${span} degrees`);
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
    await touch('touchStart', [await at(0.5, 0.6)]);
    await computer.expect(/left down$/);
    computer.command('forget');
    await computer.expect(/left up$/);
    await page.getByText('This phone was removed on the computer.').waitFor();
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
