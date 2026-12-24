/**
 * Draws every icon from the shapes below. Run after changing them:
 *
 *     npm run icons
 *
 * Needs a Chromium for Playwright (`npx playwright install chromium`).
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

/** An arrow pointer whose tail is a finger's touch: phone in, pointer out. */
const POINTER = 'M31 22 L31 69 Q31 73 34 70 L44.5 59.8 L68 59.8 Q72 59.8 69 57 L35 20.6 Q31 17 31 22 Z';
const mark = (fill) => `
  <path d="${POINTER}" fill="${fill}" stroke="${fill}" stroke-width="5" stroke-linejoin="round"/>
  <circle cx="67" cy="77" r="8" fill="${fill}"/>`;

const app = ({ inset = 0, radius = 23, scale = 1 }) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect x="${inset}" y="${inset}" width="${100 - 2 * inset}" height="${100 - 2 * inset}" rx="${radius}" fill="#18223a"/>
  <g transform="translate(50 50) scale(${scale}) translate(-51 -52)">${mark('#ffcb47')}</g>
</svg>`;

// Black on clear: macOS recolours it for light and dark menu bars.
const tray = (fill) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <g transform="translate(50 50) scale(1.3) translate(-51 -52)">${mark(fill)}</g>
</svg>`;

const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
const page = await browser.newPage();

async function draw(svg, size, file) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    await writeFile(file, await page.screenshot({ omitBackground: true }));
}

await mkdir('dist/icons', { recursive: true });
const phone = 'web/phone/static';
await draw(app({}), 192, `${phone}/icon-192.png`);
await draw(app({}), 512, `${phone}/icon-512.png`);
// These two are cropped by the phone, so they bleed to the edges.
await draw(app({ radius: 0, scale: 0.8 }), 512, `${phone}/icon-maskable.png`);
await draw(app({ radius: 0, scale: 0.9 }), 180, `${phone}/apple-touch-icon.png`);

await draw(tray('#000'), 44, 'src-tauri/icons/tray-template.png');
await draw(app({ inset: 2 }), 64, 'src-tauri/icons/tray.png');

// macOS expects app icons to leave a margin inside their canvas.
await draw(app({ inset: 9, radius: 19, scale: 0.82 }), 1024, 'dist/icons/app.png');
await browser.close();
execFileSync('npx', ['tauri', 'icon', 'dist/icons/app.png', '-o', 'dist/icons/out'], { stdio: 'inherit' });

// Tauri also draws phone app icons, in folders. There is no phone app to use them.
for (const entry of await readdir('dist/icons/out', { withFileTypes: true })) {
    if (entry.isFile()) await copyFile(`dist/icons/out/${entry.name}`, `src-tauri/icons/${entry.name}`);
}
