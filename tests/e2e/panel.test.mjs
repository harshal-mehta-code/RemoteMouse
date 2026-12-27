import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { closeBrowser, eventually, newPhone, openPanel, startComputer } from './harness.mjs';

let computer;
before(async () => (computer = await startComputer()));
after(async () => {
    await computer.stop();
    await closeBrowser();
});

test('a new code replaces the one on screen, and the old one stops working', async () => {
    const { page, errors } = await openPanel(computer);
    const { link, state } = computer;
    const shown = async () => (await page.locator('#pin').textContent()).replace(' ', '');
    assert.equal(await shown(), state.pin);
    const drawing = await page.locator('#qr path').getAttribute('d');

    await page.getByRole('button', { name: 'Get a new code' }).click();
    await eventually(() => computer.link !== link, 'a new code');
    await eventually(async () => (await shown()) === computer.state.pin, 'the new PIN to show');
    assert.notEqual(await page.locator('#qr path').getAttribute('d'), drawing);

    const phone = await newPhone();
    await phone.page.goto(link);
    await phone.page.getByText('That code has expired').waitFor();
    await phone.page.locator('#pin-input').pressSequentially(await shown());
    await phone.ready();
    await phone.page.context().close();
    assert.deepEqual(errors, []);
    await page.context().close();
});

test('how long unused phones are kept can be changed and turned off', async () => {
    const { page, errors } = await openPanel(computer);
    const choice = page.getByLabel('Forget unused phones');
    assert.equal(await choice.inputValue(), '30');
    await choice.selectOption('never');
    await eventually(() => computer.state.forgetAfterDays === null);
    await choice.selectOption('after a week');
    await eventually(() => computer.state.forgetAfterDays === 7);
    assert.equal(computer.state.devices.length, 1, 'a phone just used stays');

    // Someone who closed the page on their phone needs a way back.
    const address = new URL(computer.state.url).host;
    await page.locator('#connect').getByText(address).waitFor();
    await page.getByRole('button', { name: 'Connect a phone' }).click();
    await page.locator('#qr').waitFor();
    assert.deepEqual(errors, []);
    await page.context().close();
});
