/** The switchable controls under the trackpad: pointer, media, slides. */
import type { Os } from '../../shared/protocol';
import type { Outbox } from '../outbox';
import { load, save } from '../settings';
import { startSlides } from '../shortcuts';
import { $, $$, onPress } from './dom';

const DECKS = ['pointer', 'media', 'slides'] as const;
type Deck = (typeof DECKS)[number];

export class Decks {
    private readonly timer = new Timer($('#timer'));

    constructor(outbox: Outbox, os: () => Os) {
        const saved = load<Deck>('deck');
        this.show(saved && DECKS.includes(saved) ? saved : 'pointer');

        const tabs = $$('#modes [role=radio]');
        tabs.forEach((tab, i) => {
            tab.addEventListener('click', () => this.show(tab.dataset.deck as Deck));
            tab.addEventListener('keydown', (event) => {
                const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
                if (!step) return;
                const next = tabs[(i + step + tabs.length) % tabs.length];
                next.focus();
                next.click();
            });
        });

        for (const button of $$('.deck [data-key]')) {
            const { key, repeat, slide } = button.dataset;
            onPress(button, () => {
                outbox.post({ t: 'key', key: key! });
                if (slide !== undefined) this.timer.startIfFresh();
            }, { repeat: repeat !== undefined });
        }
        onPress($('#slides-start'), () => {
            outbox.post({ t: 'key', ...startSlides(os()) });
            this.timer.startIfFresh();
        });
    }

    private show(deck: Deck): void {
        $('#app').dataset.deck = deck;
        for (const tab of $$('#modes [role=radio]')) {
            const active = tab.dataset.deck === deck;
            tab.setAttribute('aria-checked', String(active));
            tab.tabIndex = active ? 0 : -1;
        }
        save('deck', deck);
    }
}

/** Talk timer. Starts with the first slide; tapping pauses; holding resets. */
class Timer {
    private elapsed = 0;
    private startedAt: number | null = null;

    constructor(private readonly element: HTMLElement) {
        let holdTimer: ReturnType<typeof setTimeout> | undefined;
        let wasReset = false;
        element.addEventListener('pointerdown', () => {
            wasReset = false;
            holdTimer = setTimeout(() => {
                wasReset = true;
                this.elapsed = 0;
                this.startedAt = null;
                this.render();
            }, 600);
        });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
            element.addEventListener(type, () => clearTimeout(holdTimer));
        }
        element.addEventListener('contextmenu', (event) => event.preventDefault());
        element.addEventListener('click', () => {
            if (!wasReset) this.toggle();
        });
        setInterval(() => this.startedAt !== null && this.render(), 250);
        this.render();
    }

    startIfFresh(): void {
        if (this.startedAt === null && this.elapsed === 0) this.toggle();
    }

    private toggle(): void {
        if (this.startedAt === null) {
            this.startedAt = Date.now();
        } else {
            this.elapsed += Date.now() - this.startedAt;
            this.startedAt = null;
        }
        this.render();
    }

    private render(): void {
        const running = this.startedAt !== null;
        const total = Math.floor((this.elapsed + (running ? Date.now() - this.startedAt! : 0)) / 1000);
        const seconds = String(total % 60).padStart(2, '0');
        const time = `${Math.floor(total / 60)}:${seconds}`;
        this.element.textContent = time;
        this.element.classList.toggle('running', running);
        this.element.setAttribute(
            'aria-label',
            `${time}, timer ${running ? 'running. Tap to pause' : 'stopped. Tap to start'}, hold to reset.`,
        );
    }
}
