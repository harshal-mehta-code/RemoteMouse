/** Runs the real server (recording input) and the real client in Chromium. */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chromium, devices } from 'playwright';

const BINARY = `target/debug/examples/headless${process.platform === 'win32' ? '.exe' : ''}`;
const TIMEOUT = 5000;

/** Poll until `check` returns something truthy. */
export async function eventually(check, what = 'condition') {
    const deadline = Date.now() + TIMEOUT;
    for (;;) {
        const result = await check();
        if (result) return result;
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 15));
    }
}

const children = new Set();
// Whatever happens to a test, do not leave its server running.
process.on('exit', () => children.forEach((child) => child.kill()));

/** `record` lists input in `computer.input` instead of performing it. */
export async function startComputer(port = 0, { record = true, args: extra = [] } = {}) {
    const args = [`--port=${port}`, ...(record ? ['--record'] : []), ...extra];
    const child = spawn(BINARY, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    children.add(child);
    child.once('exit', () => children.delete(child));
    const computer = {
        /** Input received so far, one string per primitive event. */
        input: [],
        state: null,
        url: null,
        link: null,
        command: (line) => child.stdin.write(`${line}\n`),
        stop: () => new Promise((resolve) => child.once('exit', resolve).kill()),
        /** Wait for input to match, then forget it. */
        async expect(pattern) {
            const found = await eventually(
                () => computer.input.join('\n').match(pattern),
                `${pattern}, have: ${computer.input.join(', ')}`,
            );
            computer.input.length = 0;
            return found;
        },
    };
    createInterface({ input: child.stdout }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.input !== undefined) computer.input.push(message.input);
        if (message.state) {
            computer.state = message.state;
            // Loopback works the same whatever network the tests run on.
            computer.url = message.state.url?.replace(/\/\/[^:]+/, '//127.0.0.1');
            computer.link = message.link?.replace(message.state.url, computer.url);
        }
    });
    await eventually(() => computer.link, 'the server to start');
    return computer;
}

let browser;

export async function closeBrowser() {
    await browser?.close();
}

async function launched() {
    browser ??= await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH,
    });
    return browser;
}

/**
 * The window on the computer, in a browser instead of Tauri. Its commands reach
 * the real server, through the same `Host` methods the app calls.
 */
export async function openPanel(computer, options = {}) {
    const context = await (await launched()).newContext({
        viewport: { width: 348, height: 640 }, ...options,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const commands = {
        snapshot: () => computer.state,
        autostart: () => false,
        renew_codes: () => computer.command('renew'),
        set_forget_after_days: ({ days }) => computer.command(`forget-after ${days ?? 'never'}`),
        'plugin:event|listen': () => 0,
    };
    await page.exposeFunction('invokeCommand', (name, args) => {
        if (!commands[name]) throw new Error(`no such command: ${name}`);
        return commands[name](args);
    });
    await page.addInitScript(() => {
        window.__TAURI_INTERNALS__ = {
            invoke: (name, args) => window.invokeCommand(name, name.startsWith('plugin:') ? {} : args),
            transformCallback: () => 0,
        };
    });
    await page.goto(new URL('../../dist/desktop/index.html', import.meta.url).href);
    await page.locator('#version').filter({ hasText: 'Version' }).waitFor();
    return { page, errors };
}

/** A fresh phone, with its own storage. */
export async function newPhone(options = {}) {
    await launched();
    const { userAgent, viewport, isMobile, hasTouch } = devices['iPhone 13'];
    const context = await browser.newContext({
        userAgent, viewport, isMobile, hasTouch, deviceScaleFactor: 2, ...options,
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
        // A dropped connection logs a network error, which is not a bug.
        if (m.type() === 'error' && !/WebSocket|ERR_/.test(m.text())) errors.push(m.text());
    });
    const cdp = await context.newCDPSession(page);

    const touch = (type, points) =>
        cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: points.map(([x, y], id) => ({ x, y, id })),
        });

    return {
        page,
        errors,
        touch,
        detail: () => page.locator('#link-detail').textContent(),
        ready: () =>
            eventually(async () => (await page.locator('#link-detail').textContent()) === 'Connected', 'connection'),
        /** Point on the trackpad, from fractions of its size. */
        async at(fx, fy) {
            const box = await page.locator('#pad').boundingBox();
            return [box.x + box.width * fx, box.y + box.height * fy];
        },
        /** Tap with as many fingers as there are points. */
        async tap(...points) {
            await touch('touchStart', points);
            await touch('touchEnd', []);
        },
        /** Slide fingers from one set of points to another. */
        async slide(from, to, { steps = 12, hold = 0 } = {}) {
            await touch('touchStart', from);
            for (let i = 1; i <= steps; i++) {
                await touch('touchMove', from.map(([x, y], n) => [
                    x + ((to[n][0] - x) * i) / steps,
                    y + ((to[n][1] - y) * i) / steps,
                ]));
                await page.waitForTimeout(10);
            }
            if (hold) await page.waitForTimeout(hold);
            await touch('touchEnd', []);
        },
    };
}

/** Total movement recorded as `move x y` or `scroll x y`. */
export function total(input, kind) {
    return input
        .filter((line) => line.startsWith(`${kind} `))
        .map((line) => line.split(' ').slice(1).map(Number))
        .reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]);
}
