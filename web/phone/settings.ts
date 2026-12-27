/** Preferences and pairing credentials, saved in this browser. */

export interface Settings {
    pointerSpeed: number;
    /** The same, for pointing with the phone. */
    pointSpeed: number;
    /** How far to turn from one side of the screen to the other, in degrees. */
    pointSpan: number;
    scrollSpeed: number;
    /** Content follows the fingers, as on a phone. */
    naturalScroll: boolean;
    tapToClick: boolean;
    tapToDrag: boolean;
    /** Off by default: resting a finger before moving would grab things. */
    holdToDrag: boolean;
    scrollStrip: boolean;
    mouseButtons: boolean;
    autocorrect: boolean;
    vibrate: boolean;
}

const DEFAULTS: Settings = {
    pointerSpeed: 1,
    pointSpeed: 1,
    // A laptop on a desk and a television across the room both look about this wide.
    pointSpan: 28,
    scrollSpeed: 1,
    naturalScroll: true,
    tapToClick: true,
    tapToDrag: true,
    holdToDrag: false,
    scrollStrip: true,
    mouseButtons: true,
    autocorrect: true,
    vibrate: true,
};

export interface Credentials {
    id: string;
    key: string;
}

/**
 * `localStorage` throws in some private modes. Settings then last until the
 * page closes, which is better than not starting at all.
 */
const memory = new Map<string, string>();

export function load<T>(name: string): T | null {
    let raw: string | null = memory.get(name) ?? null;
    try {
        raw = localStorage.getItem(name) ?? raw;
    } catch {
        /* use the in-memory copy */
    }
    try {
        return raw === null ? null : (JSON.parse(raw) as T);
    } catch {
        return null;
    }
}

export function save(name: string, value: unknown): void {
    memory.set(name, JSON.stringify(value));
    try {
        localStorage.setItem(name, JSON.stringify(value));
    } catch {
        /* kept in memory */
    }
}

export function clear(name: string): void {
    memory.delete(name);
    try {
        localStorage.removeItem(name);
    } catch {
        /* was only in memory */
    }
}

/** Merge what was saved over the defaults, ignoring anything of the wrong type. */
export function loadSettings(): Settings {
    const saved = load<Record<string, unknown>>('settings') ?? {};
    const settings: Record<string, unknown> = { ...DEFAULTS };
    for (const [name, fallback] of Object.entries(DEFAULTS)) {
        if (typeof saved[name] === typeof fallback) settings[name] = saved[name];
    }
    return settings as unknown as Settings;
}
