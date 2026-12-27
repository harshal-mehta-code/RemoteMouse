import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { closeBrowser, eventually, newPhone, startComputer, total } from './harness.mjs';

let computer;
before(async () => (computer = await startComputer()));
after(async () => {
    await computer.stop();
    await closeBrowser();
});

async function pairedPhone(options) {
    const phone = await newPhone(options);
    const { link } = computer;
    await phone.page.goto(link);
    await phone.ready();
    await eventually(() => computer.link !== link, 'the code to be replaced');
    computer.input.length = 0;
    return phone;
}

async function finish(phone) {
    assert.deepEqual(phone.errors, [], 'no errors in the page');
    await phone.page.context().close();
}

test('scanning the code connects without typing anything', async () => {
    const phone = await pairedPhone();
    assert.equal(new URL(phone.page.url()).hash, '', 'the secret leaves the address bar');
    assert.ok(computer.state.devices.some((d) => d.name.startsWith('iPhone') && d.connected));

    // And from then on, just opening the page is enough.
    await phone.page.reload();
    await phone.ready();
    await finish(phone);
});

test('typing the PIN connects on the last digit; a wrong one says so', async () => {
    const phone = await newPhone();
    await phone.page.goto(computer.url);
    await phone.page.locator('#pin-input').waitFor({ state: 'attached' });
    const { pin } = computer.state;
    const wrong = pin === '111111' ? '222222' : '111111';
    await eventually(async () => (await phone.detail()) === 'Not paired yet');
    await phone.page.locator('#pin-input').pressSequentially(wrong);
    await phone.page.getByText('That PIN isn’t right').waitFor();
    await phone.page.locator('#pin-input').pressSequentially(pin);
    await phone.ready();
    await finish(phone);
});

test('an expired code explains itself', async () => {
    const { link } = computer;
    await finish(await pairedPhone());
    const phone = await newPhone();
    await phone.page.goto(link);
    await phone.page.getByText('That code has expired').waitFor();
    await finish(phone);
});

test('touch gestures', async (t) => {
    const phone = await pairedPhone();
    const { at, tap, slide } = phone;

    await t.test('tap', async () => {
        await tap(await at(0.4, 0.5));
        await computer.expect(/^left down\nleft up$/);
    });
    await t.test('double tap', async () => {
        await tap(await at(0.4, 0.5));
        await tap(await at(0.4, 0.5));
        await computer.expect(/^left down\nleft up\nleft down\nleft up$/);
    });
    await t.test('two-finger tap', async () => {
        await tap(await at(0.3, 0.5), await at(0.6, 0.5));
        await computer.expect(/^right down\nright up$/);
        await phone.page.waitForTimeout(250);
        assert.deepEqual(computer.input, []);
    });
    await t.test('move', async () => {
        await slide([await at(0.2, 0.3)], [await at(0.7, 0.3)]);
        await eventually(() => total(computer.input, 'move')[0] > 150, 'movement');
        // The pointer glides on for a moment after the finger stops.
        await phone.page.waitForTimeout(150);
        assert.ok(computer.input.every((l) => l.startsWith('move')));
        assert.equal(total(computer.input, 'move')[1], 0);
        computer.input.length = 0;
    });
    await t.test('tap and drag', async () => {
        await tap(await at(0.2, 0.5));
        await slide([await at(0.2, 0.5)], [await at(0.6, 0.5)]);
        await computer.expect(/^left down\n(move \d+ 0\n)+left up$/);
    });
    await t.test('two-finger scroll', async () => {
        await slide([await at(0.3, 0.8), await at(0.5, 0.8)], [await at(0.3, 0.4), await at(0.5, 0.4)], { hold: 150 });
        await eventually(() => total(computer.input, 'scroll')[1] < -200, 'scrolling');
        assert.ok(computer.input.every((l) => l.startsWith('scroll 0')), computer.input.join());
        computer.input.length = 0;
    });
    await t.test('scroll strip', async () => {
        const x = 1 - 15 / 374;
        await slide([await at(x, 0.8)], [await at(x, 0.4)]);
        await eventually(() => total(computer.input, 'scroll')[1] < -200, 'scrolling');
        assert.ok(computer.input.every((l) => l.startsWith('scroll 0')));
        // The ridges roll in place: repeated, and never moved by a whole one.
        const ridges = await phone.page.locator('#strip').evaluate((e) => {
            const { backgroundRepeat, backgroundPositionY, backgroundSize } = getComputedStyle(e);
            return { backgroundRepeat, rolled: parseFloat(backgroundPositionY), height: parseFloat(backgroundSize.split(' ')[1]) };
        });
        assert.equal(ridges.backgroundRepeat, 'repeat-y');
        assert.ok(Math.abs(ridges.rolled) < ridges.height, JSON.stringify(ridges));
        computer.input.length = 0;
    });
    await t.test('pinch', async () => {
        await slide([await at(0.4, 0.5), await at(0.5, 0.5)], [await at(0.1, 0.5), await at(0.8, 0.5)]);
        const pattern = process.platform === 'darwin'
            ? /meta down\nkey =\nmeta up/
            : /^ctrl down\n(wheel \d\n)+ctrl up$/;
        await computer.expect(pattern);
    });
    await t.test('holding the left button while moving drags', async () => {
        const box = await phone.page.locator('[data-button=left]').boundingBox();
        const thumb = [box.x + 30, box.y + 30];
        const from = await at(0.2, 0.4);
        const to = await at(0.6, 0.4);
        await phone.touch('touchStart', [thumb]);
        await phone.touch('touchStart', [thumb, from]);
        for (let i = 1; i <= 8; i++) {
            await phone.touch('touchMove', [thumb, [from[0] + ((to[0] - from[0]) * i) / 8, from[1]]]);
            await phone.page.waitForTimeout(12);
        }
        await phone.touch('touchEnd', []);
        await computer.expect(/^left down\n(move \d+ 0\n)+left up$/);
    });
    await finish(phone);
});

test('typing', async (t) => {
    const phone = await pairedPhone();
    const { page } = phone;
    await page.getByRole('button', { name: 'Keyboard' }).tap();
    const text = page.locator('#text');

    await t.test('leaves room for the phone’s own keyboard on every deck', async () => {
        const { width, height } = page.viewportSize();
        await page.setViewportSize({ width, height: 320 });
        for (const deck of ['Media', 'Slides', 'Pointer']) {
            await page.getByRole('button', { name: 'Close keyboard' }).tap();
            await page.getByRole('radio', { name: deck }).evaluate((e) => e.click());
            await page.getByRole('button', { name: 'Keyboard' }).evaluate((e) => e.click());
            const box = await text.boundingBox();
            assert.ok(box.y + box.height <= 320, `${deck}: field ends at ${box.y + box.height}`);
        }
        await page.setViewportSize({ width, height });
    });
    await t.test('text and corrections', async () => {
        await text.pressSequentially('helo');
        await page.keyboard.press('Backspace');
        await page.keyboard.insertText('lo wörld 👋');
        await computer.expect(/text h\ntext e\ntext l\ntext o\nkey backspace\ntext lo wörld 👋$/);
    });
    await t.test('enter finishes the line', async () => {
        await page.keyboard.press('Enter');
        await computer.expect(/^key enter$/);
        assert.equal((await text.inputValue()).replaceAll('\u200b', ''), '');
    });
    await t.test('backspace works with nothing typed here', async () => {
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Backspace');
        await computer.expect(/^key backspace\nkey backspace$/);
    });
    await t.test('a modifier applies to the next key only', async () => {
        await page.getByRole('button', { name: 'Ctrl' }).or(page.getByRole('button', { name: 'Command' })).first().tap();
        await page.keyboard.insertText('A');
        await page.keyboard.insertText('b');
        await computer.expect(/^(ctrl|meta) down\nkey a\n(ctrl|meta) up\ntext b$/);
    });
    await t.test('shortcuts and special keys keep the keyboard open', async () => {
        await page.getByRole('button', { name: 'Copy' }).tap();
        await page.getByRole('button', { name: 'Esc' }).tap();
        await computer.expect(/^(ctrl|meta) down\nkey c\n(ctrl|meta) up\nkey escape$/);
        assert.ok(await text.evaluate((e) => e === document.activeElement));
    });
    await t.test('clicking elsewhere leaves earlier text alone', async () => {
        await page.keyboard.insertText('one');
        await phone.tap(await phone.at(0.4, 0.5));
        await page.keyboard.insertText('two');
        await computer.expect(/^text one\nleft down\nleft up\ntext two$|^text one\nleft down\ntext two\nleft up$/);
    });
    await finish(phone);
});

test('media and slide controls', async () => {
    const phone = await pairedPhone();
    const { page } = phone;
    await page.getByRole('radio', { name: 'Media' }).tap();
    await page.getByRole('button', { name: 'Play or pause' }).tap();
    await page.getByRole('button', { name: 'Volume up' }).tap();
    await computer.expect(/^key playpause\nkey volumeup$/);

    await page.getByRole('radio', { name: 'Slides' }).tap();
    await page.getByRole('button', { name: 'Next slide' }).tap();
    await computer.expect(/^key right$/);
    assert.match(await page.locator('#timer').getAttribute('class'), /running/);
    await finish(phone);
});

test('disconnecting stays disconnected until asked', async () => {
    const phone = await pairedPhone();
    const { page } = phone;
    await page.getByRole('button', { name: 'Settings' }).tap();
    await page.getByRole('button', { name: 'Disconnect' }).tap();
    await page.waitForTimeout(1200);
    assert.equal(await phone.detail(), 'Disconnected');
    await page.getByRole('button', { name: 'Connect', exact: true }).tap();
    await phone.ready();
    await finish(phone);
});

test('the computer can pause and remove phones', async () => {
    const phone = await pairedPhone();
    computer.command('pause');
    await phone.page.getByText('Paused on the computer').waitFor();
    computer.command('resume');
    await phone.ready();
    computer.command('forget');
    await phone.page.getByText('This phone was removed').waitFor();
    await eventually(async () => (await phone.detail()) === 'Not paired yet');
    await finish(phone);
});

test('forgetting the computer also removes the phone from it', async () => {
    const phone = await pairedPhone();
    const connected = () => computer.state.devices.filter((d) => d.connected);
    const [{ id }] = connected();
    await phone.page.getByRole('button', { name: 'Settings' }).tap();
    await phone.page.getByRole('button', { name: 'Forget this computer' }).tap();
    await eventually(async () => (await phone.detail()) === 'Not paired yet');
    await eventually(() => !computer.state.devices.some((d) => d.id === id), 'the phone to be removed');
    await finish(phone);
});

test('settings apply at once and persist', async () => {
    const phone = await pairedPhone();
    const { page } = phone;
    await page.getByRole('button', { name: 'Settings' }).tap();
    await page.getByText('Mouse buttons').tap();
    await page.getByText('Natural scrolling').tap();
    await page.getByRole('button', { name: 'Close settings' }).tap();
    assert.equal(await page.locator('#deck-pointer').isVisible(), false);

    await page.reload();
    await phone.ready();
    assert.equal(await page.locator('#deck-pointer').isVisible(), false);
    computer.input.length = 0;
    await phone.slide(
        [await phone.at(0.3, 0.8), await phone.at(0.5, 0.8)],
        [await phone.at(0.3, 0.4), await phone.at(0.5, 0.4)],
    );
    await eventually(() => total(computer.input, 'scroll')[1] > 200, 'reversed scrolling');
    await finish(phone);
});
