/** The keyboard panel: text entry, special keys, and shortcuts. */
import type { Modifier, Os } from '../../shared/protocol';
import type { Outbox } from '../outbox';
import type { Settings } from '../settings';
import { modifierLabels, modifierName, shortcuts, type Shortcut } from '../shortcuts';
import { SENTINEL, TextMirror, chunk } from '../typing';
import { $, onPress } from './dom';

/** Two taps this close together lock a modifier. */
const LOCK_MS = 350;

const KEYS: { key: string; label: string; icon?: string; repeat?: boolean }[] = [
    { key: 'escape', label: 'Esc' },
    { key: 'tab', label: 'Tab', repeat: true },
    { key: 'left', label: 'Left', icon: 'left', repeat: true },
    { key: 'right', label: 'Right', icon: 'right', repeat: true },
    { key: 'up', label: 'Up', icon: 'up', repeat: true },
    { key: 'down', label: 'Down', icon: 'down', repeat: true },
    { key: 'delete', label: 'Del', repeat: true },
    { key: 'home', label: 'Home' },
    { key: 'end', label: 'End' },
    { key: 'pageup', label: 'PgUp', repeat: true },
    { key: 'pagedown', label: 'PgDn', repeat: true },
    ...Array.from({ length: 12 }, (_, i) => ({ key: `f${i + 1}`, label: `F${i + 1}` })),
];

type Hold = 'once' | 'locked';

export class TypingPanel {
    private readonly app = $('#app');
    private readonly panel = $('#typing');
    private readonly input = $<HTMLTextAreaElement>('#text');
    private readonly hint = $('#text-hint');
    private readonly mirror = new TextMirror();
    private readonly modifiers = new Map<Modifier, Hold>();
    private readonly modifierButtons = new Map<Modifier, HTMLElement>();
    private os: Os = 'mac';

    constructor(
        private readonly outbox: Outbox,
        private readonly settings: Settings,
    ) {
        this.input.addEventListener('input', () => this.changed());
        // Typing always happens at the end, where the computer's caret is.
        this.input.addEventListener('focus', () => this.caretToEnd());
        $('#open-typing').addEventListener('click', () => this.open());
        $('#close-typing').addEventListener('click', () => this.close());
        this.setOs(this.os);
        this.clear();
    }

    get isOpen(): boolean {
        return !this.panel.hidden;
    }

    /** Must run inside a tap: iOS only shows its keyboard in response to one. */
    open(): void {
        this.applySettings();
        this.panel.hidden = false;
        this.app.classList.add('typing');
        this.clear();
        this.input.focus({ preventScroll: true });
    }

    close(): void {
        this.input.blur();
        this.panel.hidden = true;
        this.app.classList.remove('typing');
        this.clear();
        this.modifiers.clear();
        this.renderModifiers();
    }

    /** Leave text typed so far alone; the computer's caret has moved. */
    clear(): void {
        this.mirror.reset();
        this.write('');
    }

    setHost(name: string): void {
        this.hint.textContent = `Type on ${name}`;
    }

    setOs(os: Os): void {
        this.os = os;
        const divider = () => {
            const element = document.createElement('span');
            element.className = 'divider';
            return element;
        };

        this.modifierButtons.clear();
        const modifiers = modifierLabels(os).map(([modifier, label]) => {
            const button = this.button(label, modifierName(os, modifier));
            button.setAttribute('aria-pressed', 'false');
            this.modifierButtons.set(modifier, button);
            let last = -Infinity;
            onPress(button, () => {
                const now = performance.now();
                this.toggle(modifier, now - last < LOCK_MS);
                last = now;
            }, { onTap: true });
            return button;
        });
        const keys = KEYS.map(({ key, label, icon, repeat }) => {
            const button = this.button(label, label, icon);
            onPress(button, () => this.press({ key }), { onTap: true, repeat });
            return button;
        });
        $('#keys').replaceChildren(...modifiers, divider(), ...keys);

        $('#shortcuts').replaceChildren(
            ...shortcuts(os).map((shortcut) => {
                const button = this.button(shortcut.label, shortcut.label);
                onPress(button, () => this.press(shortcut), { onTap: true });
                return button;
            }),
        );
        this.renderModifiers();
    }

    applySettings(): void {
        const on = this.settings.autocorrect;
        this.input.setAttribute('autocorrect', on ? 'on' : 'off');
        this.input.setAttribute('autocapitalize', on ? 'sentences' : 'off');
        this.input.spellcheck = on;
    }

    private button(label: string, name: string, icon?: string): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', name);
        if (icon) {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
            use.setAttribute('href', `#i-${icon}`);
            svg.append(use);
            button.append(svg);
        } else {
            button.textContent = label;
        }
        return button;
    }

    /** Send a key along with whatever modifiers are armed. */
    private press({ key, mods = [] }: Shortcut): void {
        const all = [...new Set([...this.modifiers.keys(), ...mods])];
        this.outbox.post({ t: 'key', key, mods: all });
        this.releaseOnce();
        this.clear();
    }

    private toggle(modifier: Modifier, lock: boolean): void {
        if (lock) this.modifiers.set(modifier, 'locked');
        else if (!this.modifiers.delete(modifier)) this.modifiers.set(modifier, 'once');
        this.renderModifiers();
    }

    private releaseOnce(): void {
        for (const [modifier, hold] of this.modifiers) {
            if (hold === 'once') this.modifiers.delete(modifier);
        }
        this.renderModifiers();
    }

    private renderModifiers(): void {
        for (const [modifier, button] of this.modifierButtons) {
            const hold = this.modifiers.get(modifier);
            button.setAttribute('aria-pressed', String(hold !== undefined));
            button.classList.toggle('locked', hold === 'locked');
        }
    }

    private changed(): void {
        const before = this.mirror.text;
        const edit = this.mirror.update(this.input.value);

        if (this.modifiers.size > 0) {
            // With a modifier armed, a typed character is a shortcut, not text.
            // iOS may have capitalised it, which must not add Shift.
            const key = edit.text === '' && edit.del > 0 ? 'backspace' : edit.text.trim().toLowerCase();
            if (key.length === 1 || key === 'backspace') {
                this.press({ key });
                return;
            }
            if (edit.text === '\n') return this.press({ key: 'enter' });
            if (edit.text === ' ') return this.press({ key: 'space' });
            this.mirror.restore(before);
            this.write(before);
            return;
        }

        for (const part of chunk(edit)) this.outbox.post({ t: 'text', ...part });

        if (this.mirror.text.includes('\n')) {
            // The line is finished, and in many apps already sent.
            this.clear();
        } else if (!this.input.value.startsWith(SENTINEL)) {
            this.write(this.mirror.text);
        }
        this.hint.hidden = this.mirror.text !== '';
    }

    private write(text: string): void {
        this.input.value = SENTINEL + text;
        this.hint.hidden = text !== '';
        this.caretToEnd();
    }

    private caretToEnd(): void {
        if (document.activeElement !== this.input) return;
        const end = this.input.value.length;
        this.input.setSelectionRange(end, end);
    }
}
