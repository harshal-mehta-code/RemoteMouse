import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { closeBrowser, eventually, newPhone, openPanel, startComputer } from './harness.mjs';

const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

/** How a pinch reaches this computer. */
const ZOOM = process.platform === 'darwin'
    ? /meta down\nkey [=-]\nmeta up/
    : /ctrl down\n(wheel -?\d+\n)+ctrl up/;

let computer;
before(async () => (computer = await startComputer()));
after(async () => {
    await computer.stop();
    await closeBrowser();
});

async function audit(page, screen) {
    // Colours that are still fading in would be judged halfway.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await page.evaluate(`${axe};0`);
    const problems = await page.evaluate(async () => {
        const { violations } = await axe.run(document, {
            runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
        });
        return violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target} ${n.failureSummary}`));
    });
    assert.deepEqual(problems, [], screen);
}

for (const os of ['mac', 'windows']) {
    test(`every screen on the phone passes an audit, connected to ${os}`, async () => {
        const phone = await newPhone();
        const { page } = phone;
        await page.routeWebSocket(/\/ws$/, (socket) => {
            const server = socket.connectToServer();
            server.onMessage((m) => socket.send(String(m).replace('"os":"linux"', `"os":"${os}"`)));
        });
        await page.goto(computer.url);
        await eventually(async () => (await phone.detail()) === 'Not paired yet');
        await audit(page, 'pairing');
        await page.locator('#pin-input').pressSequentially(computer.state.pin);
        await phone.ready();
        for (const deck of ['Media', 'Slides', 'Pointer']) {
            await page.getByRole('radio', { name: deck }).tap();
            await audit(page, deck);
        }
        await page.getByRole('button', { name: 'Keyboard' }).tap();
        await audit(page, 'keyboard');
        await page.getByRole('button', { name: 'Close keyboard' }).tap();
        await page.getByRole('button', { name: 'Settings' }).tap();
        await audit(page, 'settings');
        await page.getByRole('button', { name: 'Disconnect' }).tap();
        await page.getByRole('button', { name: 'Connect', exact: true }).waitFor();
        await audit(page, 'disconnected');
        await page.context().close();
    });
}

test('the page can be zoomed, and zoomed back out from the trackpad', async () => {
    const phone = await newPhone();
    const { page } = phone;
    const scale = () => page.evaluate(() => visualViewport.scale);
    const height = () => page.locator('#app').evaluate((e) => e.offsetHeight);
    const pinch = async (y, from, to) => {
        const { width } = page.viewportSize();
        const at = (gap) => [[width / 2 - gap / 2, y], [width / 2 + gap / 2, y]];
        await phone.slide(at(from), at(to));
    };
    await page.goto(computer.link);
    await phone.ready();
    const full = await height();
    computer.input.length = 0;

    const [, middle] = await phone.at(0.5, 0.5);
    await pinch(middle, 80, 240);
    assert.equal(await scale(), 1, 'a pinch on the trackpad zooms the computer');
    await computer.expect(ZOOM);

    const bar = await page.locator('#link').boundingBox();
    await pinch(bar.y + bar.height / 2, 80, 240);
    await eventually(async () => (await scale()) > 1.5, 'the page to zoom in');
    assert.equal(await height(), full, 'the layout stays as it was');

    computer.input.length = 0;
    await eventually(() => page.locator('#app.zoomed').count());
    for (let i = 0; i < 4 && (await scale()) > 1; i++) await pinch(middle, 300, 60);
    await eventually(async () => (await scale()) === 1, 'the page to zoom out');
    assert.doesNotMatch(computer.input.join('\n'), /wheel|down/, 'none of it reaches the computer');

    await eventually(async () => !(await page.locator('#app.zoomed').count()));
    await pinch(middle, 80, 240);
    await computer.expect(ZOOM);
    assert.deepEqual(phone.errors, []);
    await page.context().close();
});

for (const colorScheme of ['light', 'dark']) {
    test(`the window on the computer passes an audit in ${colorScheme}`, async () => {
        const { page, errors } = await openPanel(computer, { colorScheme });
        await audit(page, 'phones');
        await page.getByRole('button', { name: 'Pair another phone' }).click();
        await audit(page, 'pairing');
        assert.deepEqual(errors, []);
        await page.context().close();
    });
}
