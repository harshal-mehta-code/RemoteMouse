/** The trackpad surface, its scroll strip, and the mouse buttons below it. */
import type { Button, Os } from '../../shared/protocol';
import { GestureEngine, pointerGain, type Phase, type SwipeDirection } from '../gestures';
import type { Outbox } from '../outbox';
import { load, save, type Settings } from '../settings';
import { swipeShortcut } from '../shortcuts';
import { Wand } from '../wand';
import { $, $$, buzz } from './dom';

/** Content pixels scrolled per pixel of finger travel, at normal speed. */
const SCROLL_RATE = 2.2;
/** Width of the strip along the right edge that scrolls with one finger. */
const STRIP_PX = 40;
/** Distance between the strip's ridges. Matches the tile height in style.css. */
const RIDGE_PX = 12;
/** The computer's screen, until it says otherwise. */
const USUAL_SCREEN: [number, number] = [1512, 982];

export class Pad {
    private readonly pad = $('#pad');
    private readonly layer = $('#contacts');
    private readonly strip = $('#strip');
    private readonly contacts = new Map<number, HTMLElement>();
    private readonly engine: GestureEngine;
    /** Moves the pointer by how the phone is turned, while pointing. */
    readonly wand = new Wand(
        (dx, dy) => {
            const pixels = (this.screen[0] / this.settings.pointSpan) * this.settings.pointSpeed;
            this.outbox.move(dx * pixels, dy * pixels);
        },
        () => this.engine.press(),
    );
    /** Size of the computer's screen, in the pixels that the pointer moves by. */
    screen = USUAL_SCREEN;
    private lastMove = 0;
    /** How far the ridges have rolled. Kept between strokes, so they never jump. */
    private stripRoll = 0;
    private stripPointer: { id: number; y: number } | null = null;
    private readonly heldButtons = new Map<Button, () => void>();

    constructor(
        private readonly outbox: Outbox,
        private readonly settings: Settings,
        private readonly os: () => Os,
        /** Called when the caret on the computer may have moved. */
        private readonly onClick: () => void,
    ) {
        this.engine = new GestureEngine(
            {
                move: (dx, dy) => this.movePointer(dx, dy),
                button: (button, down) => this.sendButton(button, down),
                scroll: (dx, dy) => this.scroll(dx, dy),
                zoom: (delta) => outbox.zoom(delta),
                zoomEnd: () => outbox.post({ t: 'zoomEnd' }),
                swipe: (direction) => this.swipe(direction),
                phase: (phase) => {
                    this.pad.dataset.phase = phase;
                    if (this.engine.aiming) this.steady(phase);
                    if (phase === 'drag') buzz(this.engine.aiming ? 8 : 25);
                    if (phase === 'move' || phase === 'scroll') this.learned();
                },
                tapped: () => {
                    buzz(8);
                    if (this.engine.aiming) this.learned();
                },
            },
            settings,
        );
        this.listen();
        $$('#deck-pointer [data-button]').forEach((b) => this.listenButton(b));
        this.listenReposition($('#reposition'));
        this.setAiming(false);
    }

    /** Point with the phone itself, or go back to being a trackpad. */
    setAiming(aiming: boolean): void {
        this.cancel();
        this.engine.aiming = aiming;
        this.wand.realign();
        this.pad.classList.toggle('aiming', aiming);
        $('#app').classList.toggle('pointing', aiming);
        const hints = $('#hints');
        hints.classList.remove('done');
        hints.hidden = load(this.hintsKey) === true;
    }

    /** The phone turned, by degrees per second about each of its axes. */
    turn(rate: [number, number, number], seconds: number): void {
        this.wand.turn(rate, seconds);
        // Readings come once per frame already. Waiting for one only adds lag.
        this.outbox.flushIfClear();
    }

    /** Keep the pointer still while fingers are busy. */
    private steady(phase: Phase): void {
        if (phase === 'pending') this.wand.hold(this.contacts.size > 1);
        else if (phase === 'idle') {
            // Lifting the thumb must not nudge what was dragged, either.
            this.wand.hold();
            this.wand.release();
        } else if (phase !== 'drag') this.wand.hold(true);
    }

    private get hintsKey(): string {
        return this.engine.aiming ? 'pointHintsSeen' : 'hintsSeen';
    }

    /** Let go of everything, because the connection is gone. */
    cancel(): void {
        this.engine.cancel();
        this.heldButtons.forEach((release) => release());
        this.contacts.forEach((dot) => dot.remove());
        this.contacts.clear();
        this.endStrip();
        this.outbox.reset();
    }

    private listen(): void {
        // On iOS, `touch-action` alone leaves text loupes, edge swipes, and
        // three-finger editing gestures active.
        this.pad.addEventListener('touchstart', (event) => {
            // When zoomed in, the browser needs these to zoom back out.
            if (this.pad.closest('.zoomed')) return;
            if (!(event.target as Element).closest('button')) event.preventDefault();
        }, { passive: false });
        this.pad.addEventListener('contextmenu', (event) => event.preventDefault());

        this.pad.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || (event.target as Element).closest('#notice')) return;
            this.pad.setPointerCapture(event.pointerId);
            const { x, y, width } = this.locate(event);
            if (this.settings.scrollStrip && this.contacts.size === 0 && x > width - STRIP_PX) {
                this.engine.stopFling();
                this.stripPointer = { id: event.pointerId, y };
                this.strip.classList.add('active');
                this.wand.hold(true);
                return;
            }
            this.show(event.pointerId, x, y);
            this.engine.down(event.pointerId, x, y, event.timeStamp);
            // The phase does not change again for a second finger.
            if (this.engine.aiming && this.pad.dataset.phase === 'pending') this.steady('pending');
        });

        this.pad.addEventListener('pointermove', (event) => {
            const { x, y } = this.locate(event);
            if (this.stripPointer?.id === event.pointerId) {
                const dy = y - this.stripPointer.y;
                this.stripPointer.y = y;
                this.stripRoll = (this.stripRoll + dy) % RIDGE_PX;
                this.strip.style.backgroundPositionY = `${this.stripRoll}px`;
                // Longer strokes than two fingers would make, so go further.
                this.scroll(0, dy * 1.5);
                return;
            }
            const dot = this.contacts.get(event.pointerId);
            if (!dot) return;
            dot.style.translate = `${x}px ${y}px`;
            this.moveTime = event.timeStamp;
            this.engine.move(event.pointerId, x, y, event.timeStamp);
        });

        this.pad.addEventListener('pointerup', (event) => {
            if (this.stripPointer?.id === event.pointerId) return this.endStrip();
            this.hide(event.pointerId, this.pad.dataset.phase === 'pending');
            this.engine.up(event.pointerId, event.timeStamp);
        });

        this.pad.addEventListener('pointercancel', (event) => {
            if (this.stripPointer?.id === event.pointerId) return this.endStrip();
            // The system took over, so no finger here is coming back.
            this.contacts.forEach((_, id) => this.hide(id, false));
            this.engine.cancel();
        });
    }

    private moveTime = 0;

    private movePointer(dx: number, dy: number): void {
        const elapsed = Math.min(50, Math.max(4, this.moveTime - this.lastMove));
        this.lastMove = this.moveTime;
        const gain = pointerGain(Math.hypot(dx, dy) / elapsed) * this.settings.pointerSpeed;
        this.outbox.move(dx * gain, dy * gain);
    }

    private scroll(dx: number, dy: number): void {
        const rate = SCROLL_RATE * this.settings.scrollSpeed * (this.settings.naturalScroll ? 1 : -1);
        this.outbox.scroll(dx * rate, dy * rate);
    }

    private swipe(direction: SwipeDirection): void {
        buzz(15);
        this.outbox.post({ t: 'key', ...swipeShortcut(this.os(), direction) });
    }

    private sendButton(button: Button, down: boolean): void {
        this.outbox.post({ t: 'button', button, down });
        if (down) this.onClick();
    }

    /** A physical-style button: down when touched, up when let go. */
    private listenButton(element: HTMLElement): void {
        const button = element.dataset.button as Button;
        const release = () => {
            if (!this.heldButtons.delete(button)) return;
            element.classList.remove('held');
            this.sendButton(button, false);
            this.wand.release();
        };
        element.addEventListener('mousedown', (event) => event.preventDefault());
        element.addEventListener('contextmenu', (event) => event.preventDefault());
        element.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            element.setPointerCapture(event.pointerId);
            element.classList.add('held');
            this.heldButtons.set(button, release);
            this.engine.stopFling();
            buzz(8);
            this.wand.hold();
            this.sendButton(button, true);
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            element.addEventListener(type, release);
        }
        element.addEventListener('click', (event) => {
            if (event.detail !== 0) return;
            this.sendButton(button, true);
            this.sendButton(button, false);
        });
    }

    /** Lets go of the pointer while held, to shift one's grip. */
    private listenReposition(element: HTMLElement): void {
        element.addEventListener('contextmenu', (event) => event.preventDefault());
        element.addEventListener('pointerdown', (event) => {
            element.setPointerCapture(event.pointerId);
            element.classList.add('held');
            buzz(8);
            this.wand.hold(true);
        });
        element.addEventListener('lostpointercapture', () => {
            element.classList.remove('held');
            this.wand.realign();
        });
    }

    private locate(event: PointerEvent): { x: number; y: number; width: number } {
        const box = this.pad.getBoundingClientRect();
        return { x: event.clientX - box.left, y: event.clientY - box.top, width: box.width };
    }

    private show(id: number, x: number, y: number): void {
        const dot = document.createElement('div');
        dot.className = 'contact';
        dot.style.translate = `${x}px ${y}px`;
        this.layer.append(dot);
        this.contacts.set(id, dot);
    }

    private hide(id: number, tapped: boolean): void {
        const dot = this.contacts.get(id);
        if (!dot) return;
        this.contacts.delete(id);
        if (tapped) {
            dot.classList.add('tapped');
            dot.addEventListener('animationend', () => dot.remove());
        } else {
            dot.remove();
        }
    }

    private endStrip(): void {
        if (this.stripPointer) this.wand.release();
        this.stripPointer = null;
        this.strip.classList.remove('active');
    }

    /** Hide the hints for good once someone is getting on without them. */
    private learned(): void {
        const hints = $('#hints');
        if (hints.hidden || hints.classList.contains('done')) return;
        hints.classList.add('done');
        save(this.hintsKey, true);
    }
}
