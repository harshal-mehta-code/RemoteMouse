/**
 * Lays out the secure twin of the phone page, for GitHub Pages, in `dist/pages`.
 * Run after `build.mjs`. See `web/phone/secure-page.ts` for why it exists.
 *
 * It lives under the protocol version, which the app's link includes.
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const protocol = await readFile('web/shared/protocol.ts', 'utf8');
const version = /PROTOCOL_VERSION = (\d+)/.exec(protocol)[1];
const host = await readFile('crates/core/src/host.rs', 'utf8');
if (!host.includes(`/RemoteMouse/${version}/"`)) throw new Error('POINT_PAGE in host.rs is for another version');

await rm('dist/pages', { recursive: true, force: true });
await mkdir('dist/pages', { recursive: true });
await cp('dist/phone', `dist/pages/${version}`, { recursive: true });

// The app sends this as a header, which Pages cannot. Allowing no connections
// at all does not affect WebRTC, and means the page can only talk to a computer.
const policy =
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "manifest-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'";
const file = `dist/pages/${version}/index.html`;
const page = await readFile(file, 'utf8');
await writeFile(
    file,
    page.replace(
        '<meta charset="utf-8">',
        `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="referrer" content="no-referrer">`,
    ),
);
await writeFile(
    'dist/pages/index.html',
    '<!DOCTYPE html><meta charset="utf-8"><title>RemoteMouse</title>' +
        '<meta http-equiv="refresh" content="0; url=https://github.com/harshal-mehta-code/RemoteMouse">',
);
