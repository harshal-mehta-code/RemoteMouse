import assert from 'node:assert/strict';
import { createConnection, createServer } from 'node:net';
import test, { after } from 'node:test';
import { closeBrowser, eventually, newPhone, startComputer } from './harness.mjs';

after(closeBrowser);

/** Forwards to the server, and can break the connection the way Wi-Fi does. */
async function flakyNetwork(target) {
    const sockets = new Set();
    let down = false;
    const server = createServer((client) => {
        if (down) return client.destroy();
        const upstream = createConnection(target, '127.0.0.1');
        for (const s of [client, upstream]) {
            sockets.add(s);
            s.on('error', () => {}).on('close', () => {
                sockets.delete(s);
                client.destroy();
                upstream.destroy();
            });
        }
        client.pipe(upstream).pipe(client);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return {
        port: server.address().port,
        cut() {
            down = true;
            sockets.forEach((s) => s.destroy());
        },
        restore: () => (down = false),
        close: () => server.close(),
    };
}

test('a dropped connection lets go of the mouse and comes back by itself', async () => {
    const computer = await startComputer();
    const network = await flakyNetwork(Number(new URL(computer.url).port));
    const phone = await newPhone();
    await phone.page.goto(`http://127.0.0.1:${network.port}/${new URL(computer.link).hash}`);
    await phone.ready();

    const box = await phone.page.locator('[data-button=left]').boundingBox();
    await phone.touch('touchStart', [[box.x + 20, box.y + 20]]);
    await computer.expect(/left down/);
    network.cut();
    await computer.expect(/left up/);
    await phone.touch('touchEnd', []);
    await phone.page.getByText('Reconnecting…').waitFor();

    network.restore();
    await phone.ready();
    assert.equal(await phone.page.locator('#pairing').isVisible(), false, 'no PIN asked for');
    await phone.tap(await phone.at(0.4, 0.5));
    await computer.expect(/^left down\nleft up$/);

    network.cut();
    await phone.page.getByText('Can’t reach').waitFor({ timeout: 9000 });
    network.restore();
    await phone.page.getByRole('button', { name: 'Try again' }).tap();
    await phone.ready();
    assert.deepEqual(phone.errors, []);

    network.close();
    await phone.page.context().close();
    await computer.stop();
});

test('five wrong PINs lock out with a countdown, and the code still works', async () => {
    const computer = await startComputer();
    const phone = await newPhone();
    await phone.page.goto(computer.url);
    await eventually(async () => (await phone.detail()) === 'Not paired yet');
    const before = computer.state.pin;
    const input = phone.page.locator('#pin-input');
    for (let i = 0; i < 5; i++) {
        await eventually(() => input.isEnabled());
        await input.pressSequentially(before === '111111' ? '222222' : '111111');
        await eventually(async () => (await input.inputValue()) === '', 'an answer');
    }
    await phone.page.getByText(/Try again in \d+ seconds/).waitFor();
    assert.equal(await input.isEnabled(), false);
    await eventually(() => computer.state.pin !== before, 'the PIN to change');

    const second = await newPhone();
    await second.page.goto(computer.link);
    await second.ready();
    await phone.page.context().close();
    await second.page.context().close();
    await computer.stop();
});
