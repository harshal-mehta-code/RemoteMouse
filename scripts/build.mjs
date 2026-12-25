/**
 * Bundles the phone client and the desktop window into `dist/`.
 *
 *     node scripts/build.mjs           # once
 *     node scripts/build.mjs --watch   # rebuild on change
 */
import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { watch } from 'node:fs';

const watching = process.argv.includes('--watch');
const apps = ['phone', 'desktop'];

async function copyStatic(app) {
    await cp(`web/${app}/static`, `dist/${app}`, { recursive: true });
}

for (const app of apps) {
    await rm(`dist/${app}`, { recursive: true, force: true });
    await mkdir(`dist/${app}`, { recursive: true });
    await copyStatic(app);

    const context = await esbuild.context({
        entryPoints: { app: `web/${app}/main.ts`, style: `web/${app}/style.css` },
        outdir: `dist/${app}`,
        bundle: true,
        minify: !watching,
        sourcemap: watching ? 'inline' : false,
        // Safari 15.4 brought <dialog> and dvh; Chrome 108 brought dvh.
        target: ['safari15.4', 'chrome108', 'firefox110'],
        logLevel: 'info',
    });
    await context.rebuild();
    if (watching) {
        await context.watch();
        watch(`web/${app}/static`, { recursive: true }, () => void copyStatic(app));
    } else {
        await context.dispose();
    }
}
