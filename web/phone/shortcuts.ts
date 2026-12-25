/** Keyboard shortcuts, by the computer's operating system. */
import type { Modifier, Os } from '../shared/protocol';
import type { SwipeDirection } from './gestures';

export interface Shortcut {
    key: string;
    mods?: Modifier[];
}

export interface NamedShortcut extends Shortcut {
    label: string;
}

const s = (key: string, ...mods: Modifier[]): Shortcut => ({ key, mods });

/** The shortcuts offered above the phone's keyboard, most used first. */
export function shortcuts(os: Os): NamedShortcut[] {
    const mac = os === 'mac';
    const main: Modifier = mac ? 'meta' : 'ctrl';
    const list: [string, Shortcut][] = [
        ['Copy', s('c', main)],
        ['Paste', s('v', main)],
        ['Cut', s('x', main)],
        ['Undo', s('z', main)],
        ['Redo', mac ? s('z', 'meta', 'shift') : s('y', 'ctrl')],
        ['Select all', s('a', main)],
        ['Switch app', mac ? s('tab', 'meta') : s('tab', 'alt')],
        ['Find', s('f', main)],
        ['Back', mac ? s('[', 'meta') : s('left', 'alt')],
        ['New tab', s('t', main)],
        ['Close tab', s('w', main)],
        ['Save', s('s', main)],
    ];
    return list.map(([label, shortcut]) => ({ label, ...shortcut }));
}

/**
 * Three-finger swipes. Swiping left brings in the desktop on the right, as it
 * does on a laptop.
 */
export function swipeShortcut(os: Os, direction: SwipeDirection): Shortcut {
    const table: Record<Os, Record<SwipeDirection, Shortcut>> = {
        mac: {
            left: s('right', 'ctrl'),
            right: s('left', 'ctrl'),
            up: s('up', 'ctrl'),
            down: s('down', 'ctrl'),
        },
        windows: {
            left: s('right', 'meta', 'ctrl'),
            right: s('left', 'meta', 'ctrl'),
            up: s('tab', 'meta'),
            down: s('d', 'meta'),
        },
        linux: {
            left: s('right', 'ctrl', 'alt'),
            right: s('left', 'ctrl', 'alt'),
            up: s('s', 'meta'),
            down: s('d', 'meta'),
        },
    };
    return table[os][direction];
}

export function swipeHint(os: Os): string {
    return os === 'mac' ? 'Mission Control' : os === 'windows' ? 'Task View' : 'Overview';
}

/** Start or resume a slideshow. */
export function startSlides(os: Os): Shortcut {
    return os === 'mac' ? s('enter', 'meta') : s('f5');
}

export function modifierLabels(os: Os): [Modifier, string][] {
    return os === 'mac'
        ? [
              ['meta', '⌘'],
              ['shift', '⇧'],
              ['alt', '⌥'],
              ['ctrl', '⌃'],
          ]
        : [
              ['ctrl', 'Ctrl'],
              ['shift', 'Shift'],
              ['alt', 'Alt'],
              ['meta', os === 'windows' ? 'Win' : 'Super'],
          ];
}

/** Spoken names. They contain the visible label, so that voice control finds them. */
export function modifierName(os: Os, modifier: Modifier): string {
    const mac = { meta: 'Command', shift: 'Shift', alt: 'Option', ctrl: 'Control' };
    const rest = { meta: os === 'windows' ? 'Win' : 'Super', shift: 'Shift', alt: 'Alt', ctrl: 'Ctrl' };
    return (os === 'mac' ? mac : rest)[modifier];
}
