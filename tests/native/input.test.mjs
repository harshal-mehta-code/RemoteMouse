/**
 * A simulated phone controls a real browser window through the operating system.
 *
 * Takes over the mouse and keyboard while it runs: `npm run test:native`.
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { chromium } from 'playwright';
import { closeBrowser, eventually, newPhone, startComputer } from '../e2e/harness.mjs';

const MAC = process.platform === 'darwin';
let computer, phone, browser, target;

/** Everything the window received since last asked. */
const take = () => target.evaluate(() => window.log.splice(0));

/** Wait until what the window received matches. */
async function received(pattern) {
    const seen = [];
    await eventually(async () => {
        seen.push(...(await take()));
        return pattern.test(seen.join(' '));
    }, pattern).catch((e) => {
        throw new Error(`${e.message}, received: ${seen.join(' ')}`);
    });
    await phone.page.waitForTimeout(200);
    seen.push(...(await take()));
    return seen.join(' ');
}

before(async () => {
    browser = await chromium.launch({
        headless: false,
        executablePath: process.env.CHROMIUM_PATH,
        args: ['--window-position=0,40', '--window-size=900,700'],
    });
    target = await browser.newPage({ viewport: null });
    await target.setContent(`
        <body style="margin:0;height:6000px">
        <textarea style="position:fixed;inset:0 0 auto 0;height:60vh;width:100%;font-size:20px"
                  autocorrect="off" spellcheck="false"></textarea>
        <script>
            window.log = [];
            window.at = null;
            for (const type of ['mousedown', 'mouseup', 'dblclick', 'contextmenu'])
                addEventListener(type, (e) => {
                    log.push(type + e.button);
                    if (type === 'contextmenu') e.preventDefault();
                }, true);
            addEventListener('mousemove', (e) => (at = [e.clientX, e.clientY]), true);
            addEventListener('wheel', (e) => {
                log.push(e.ctrlKey ? 'zoomwheel' : 'wheel');
                if (e.ctrlKey) e.preventDefault();
            }, { passive: false });
            addEventListener('keydown', (e) => {
                log.push('key:' + [e.ctrlKey && 'ctrl', e.metaKey && 'meta', e.key].filter(Boolean).join('+'));
                if (e.metaKey && e.key === '=') e.preventDefault();
            }, true);
        </script>`);
    await target.bringToFront();

    computer = await startComputer(0, { record: false });
    phone = await newPhone();
    await phone.page.goto(computer.link);
    await phone.ready();
});

after(async () => {
    await computer?.stop();
    await browser?.close();
    await closeBrowser();
});

test('real input', async (t) => {
    const { at, tap, slide, page } = phone;
    const step = (name, run) =>
        t.test(name, async () => {
            try {
                await run();
            } catch (e) {
                await mkdir('dist/native', { recursive: true });
                const file = `dist/native/${name.replaceAll(' ', '-')}`;
                await target.screenshot({ path: `${file}-window.png` }).catch(() => {});
                await page.screenshot({ path: `${file}-phone.png` }).catch(() => {});
                throw e;
            }
        });

    await step('the computer accepts input', () =>
        eventually(() => computer.state.inputReady, 'permission to control the computer'));

    await step('move', async () => {
        // The pointer could be anywhere. Put it in the corner, then bring it out.
        for (let i = 0; i < 8; i++) await slide([await at(0.8, 0.9)], [await at(0.05, 0.05)], { steps: 5 });
        await target.evaluate(() => (window.at = null));
        await eventually(async () => {
            await slide([await at(0.2, 0.2)], [await at(0.45, 0.4)], { steps: 6 });
            const p = await target.evaluate(() => window.at);
            return p && p[0] > 60 && p[1] > 60;
        }, 'the pointer to reach the window').catch(async (e) => {
            const where = await target.evaluate(() => ({
                seen: window.at,
                window: [screenX, screenY, outerWidth, outerHeight],
                screen: [screen.width, screen.height],
                focused: document.hasFocus(),
            }));
            throw new Error(`${e.message}: ${JSON.stringify(where)}`);
        });
        // The pointer glides on for a moment after the finger stops.
        await phone.page.waitForTimeout(200);
        const [x, y] = await target.evaluate(() => window.at);
        await slide([await at(0.3, 0.3)], [await at(0.6, 0.3)]);
        await phone.page.waitForTimeout(200);
        const [x2, y2] = await target.evaluate(() => window.at);
        assert.ok(x2 > x + 40, `moved right, from ${x} to ${x2}`);
        assert.ok(Math.abs(y2 - y) <= 1, `not up or down, from ${y} to ${y2}`);
    });

    await step('click', async () => {
        await tap(await at(0.4, 0.5));
        assert.equal(await received(/mouseup0/), 'mousedown0 mouseup0');
        await target.waitForTimeout(700);
    });
    await step('double click', async () => {
        await tap(await at(0.4, 0.5));
        await tap(await at(0.4, 0.5));
        assert.equal(await received(/dblclick/), 'mousedown0 mouseup0 mousedown0 mouseup0 dblclick0');
    });
    await step('right click', async () => {
        await tap(await at(0.3, 0.5), await at(0.6, 0.5));
        const events = (await received(/mouseup2/)).split(' ').sort();
        assert.deepEqual(events, ['contextmenu2', 'mousedown2', 'mouseup2']);
    });

    await step('typing', async () => {
        const value = () => target.locator('textarea').inputValue();
        await target.locator('textarea').focus();
        await page.getByRole('button', { name: 'Keyboard' }).tap();
        const text = page.locator('#text');
        const message = 'Hello, Wörld! {[~|\\]} €5 日本 😀 teh';
        await text.pressSequentially(message);
        await eventually(async () => (await value()) === message, 'the text').catch(async () => {
            assert.equal(await value(), message);
        });
        await text.press('Backspace');
        await text.press('Backspace');
        await text.pressSequentially('he');
        const fixed = message.replace(/teh$/, 'the');
        await eventually(async () => (await value()) === fixed, 'the correction').catch(async () => {
            assert.equal(await value(), fixed);
        });
    });
    await step('shortcuts and keys', async () => {
        await take();
        await page.getByRole('button', { name: 'Select all' }).tap();
        await received(MAC ? /key:meta\+a/ : /key:ctrl\+a/);
        await page.getByRole('button', { name: 'Del', exact: true }).tap();
        await eventually(async () => (await target.locator('textarea').inputValue()) === '', 'the text to be deleted');
        await page.getByRole('button', { name: 'Close keyboard' }).tap();
    });

    await step('scroll', async () => {
        const top = () => target.evaluate(() => scrollY);
        await slide([await at(0.3, 0.8), await at(0.5, 0.8)], [await at(0.3, 0.4), await at(0.5, 0.4)], { hold: 150 });
        await eventually(async () => (await top()) > 100, 'the page to scroll down');
        await slide([await at(0.3, 0.2), await at(0.5, 0.2)], [await at(0.3, 0.9), await at(0.5, 0.9)], { hold: 150 });
        await eventually(async () => (await top()) < 20, 'the page to scroll back');
    });
    await step('zoom', async () => {
        await take();
        await slide([await at(0.4, 0.5), await at(0.5, 0.5)], [await at(0.1, 0.5), await at(0.8, 0.5)]);
        await received(MAC ? /key:meta\+=/ : /zoomwheel/);
    });

    await step('a lost phone lets go of the button', async () => {
        await take();
        const box = await page.locator('[data-button=left]').boundingBox();
        await phone.touch('touchStart', [[box.x + 30, box.y + 30]]);
        await received(/^mousedown0/);
        await page.context().close();
        await eventually(async () => (await take()).join(' ') === 'mouseup0', 'the button to be released');
    });
});
