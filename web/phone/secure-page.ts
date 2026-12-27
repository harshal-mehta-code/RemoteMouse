/**
 * Moving between the computer's own page and its twin on the web.
 *
 * Both are this same program. The twin exists because browsers only share motion
 * sensors with pages served over HTTPS, which a computer on a home network
 * cannot offer without a warning. Everything it needs is handed over after the
 * `#` in its address, which browsers do not send to the server.
 */
import type { Os, PointInfo } from '../shared/protocol';
import { load, save, type Credentials } from './settings';

interface Handover {
    point: PointInfo;
    credentials: Credentials;
    host: { name: string; os: Os };
    /** The page to go back to. */
    from: string;
}

const PREFIX = '#point=';
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The address that opens the secure page, already connected. */
export function secureAddress(point: PointInfo): string | null {
    const credentials = load<Credentials>('credentials');
    const host = load<Handover['host']>('host');
    if (!credentials || !host) return null;
    // The address that works for this phone beats the computer's best guess.
    const ip = IPV4.test(location.hostname) ? location.hostname : point.ip;
    const handover: Handover = {
        point: { ...point, ip },
        credentials,
        host,
        from: location.origin + location.pathname,
    };
    return `${point.page}${PREFIX}${encodeURIComponent(JSON.stringify(handover))}`;
}

/** On the secure page: how to reach the computer. `null` on the computer's own. */
export function arrive(): { point: PointInfo | null; from: string | null } | null {
    if (location.hash.startsWith(PREFIX)) {
        try {
            const handover = JSON.parse(decodeURIComponent(location.hash.slice(PREFIX.length))) as Handover;
            save('credentials', handover.credentials);
            save('host', handover.host);
            save('point', { point: handover.point, from: handover.from });
            // Whoever tapped Point wants to point, whatever they did last time.
            save('pointing', true);
        } catch {
            /* a mangled link; use what was saved, if anything */
        }
    } else if (location.protocol !== 'https:') {
        return null;
    }
    return load<{ point: PointInfo; from: string }>('point') ?? { point: null, from: null };
}

/** Whether the secure page can be loaded right now. It is on the internet. */
export async function reachable(address: string): Promise<boolean> {
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), 5000);
    try {
        await fetch(address.split('#')[0], { mode: 'no-cors', cache: 'no-store', signal: giveUp.signal });
        return true;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}
