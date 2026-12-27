/**
 * Turns finger contacts into trackpad gestures.
 *
 * Knows nothing about the DOM or the network, so it can be driven directly by
 * tests. One finger moves, taps, or drags; two scroll, pinch, or right-click;
 * three swipe or middle-click. What a gesture is gets decided once and then
 * holds until every finger is up, so a scroll never turns into a stray zoom and
 * lifting fingers unevenly never clicks or jerks the pointer.
 */
import type { Button } from '../shared/protocol';

export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

export interface GestureOutput {
    move(dx: number, dy: number): void;
    button(button: Button, down: boolean): void;
    /** Finger travel, already smoothed by momentum; not yet scaled or flipped. */
    scroll(dx: number, dy: number): void;
    zoom(delta: number): void;
    zoomEnd(): void;
    swipe(direction: SwipeDirection): void;
    /** What the surface should show and feel like. */
    phase(phase: Phase): void;
    tapped(fingers: number): void;
}

export interface GestureOptions {
    tapToClick: boolean;
    /** Tap, then touch again and move, to drag. */
    tapToDrag: boolean;
    /** Press, wait, then move, to drag. */
    holdToDrag: boolean;
}

export type Phase = 'idle' | 'pending' | 'move' | 'drag' | 'scroll' | 'zoom' | 'spent';

/** Travel that turns a would-be tap into something else, in CSS pixels. */
const SLOP = 5;
/** Once a touch is too long to be a tap, small movements count at once. */
const SLOW_SLOP = 1;
const TAP_MS = 220;
/** More fingers land and lift less evenly. */
const MULTI_TAP_MS = 320;
/** How long a tapped button stays down, waiting to see if a drag follows. */
const TAP_DRAG_MS = 160;
const HOLD_MS = 420;
/** When aiming, how long until a press is not a tap. */
const AIM_MS = 130;
/** A quick press that moved the pointer less than this was a tap after all. */
const AIM_SLOP = 10;
const SCROLL_START = 5;
const ZOOM_START = 12;
const SWIPE_START = 36;
/** Movement this lopsided when scrolling starts stays on one axis. */
const AXIS_LOCK = 1.8;

const FRAME_MS = 16;
/** Momentum: how fast to be worth starting, how it decays, when it ends. */
const FLING_MIN = 0.25;
const FLING_DECAY_MS = 325;
const FLING_STOP = 0.03;
const VELOCITY_WINDOW_MS = 80;

interface Contact {
    x: number;
    y: number;
    /** Times it has moved since two-finger intent was last weighed up. */
    fresh: number;
}

export class GestureEngine {
    private contacts = new Map<number, Contact>();
    private current: Phase = 'idle';
    private startedAt = 0;
    /**
     * Whether one finger only holds the pointer, which something else moves:
     * the phone itself. Everything with more fingers stays the same.
     */
    aiming = false;
    /** Net distance the pointer has been moved during this press. */
    private aimed = { x: 0, y: 0 };
    private mostFingers = 0;
    private origin = { x: 0, y: 0, spread: 0 };
    private lastSpread = 0;
    private axis: 'x' | 'y' | null = null;
    private samples: { t: number; dx: number; dy: number }[] = [];

    /** A tap's button press that has not been released yet. */
    private tapHeld = false;
    /** This touch began while `tapHeld`, so moving drags. */
    private continuesTap = false;

    private holdTimer?: ReturnType<typeof setTimeout>;
    private tapTimer?: ReturnType<typeof setTimeout>;
    private flingTimer?: ReturnType<typeof setInterval>;

    constructor(
        private readonly out: GestureOutput,
        private readonly options: GestureOptions,
    ) {}

    down(id: number, x: number, y: number, t: number): void {
        this.stopFling();
        clearTimeout(this.holdTimer);
        this.contacts.set(id, { x, y, fresh: 0 });
        const count = this.contacts.size;

        if (count === 1) {
            this.startedAt = t;
            this.mostFingers = 1;
            this.setPhase('pending');
            this.continuesTap = this.tapHeld;
            clearTimeout(this.tapTimer);
            this.aimed = { x: 0, y: 0 };
            if (this.aiming) {
                this.holdTimer = setTimeout(() => this.aim(), AIM_MS);
            } else if (this.options.holdToDrag && !this.continuesTap) {
                this.holdTimer = setTimeout(() => this.beginDrag(), HOLD_MS);
            }
        } else {
            this.mostFingers = Math.max(this.mostFingers, count);
            // A finger joining a drag is a second hand steadying it, or a palm.
            if (this.current === 'drag') return;
            if (this.continuesTap) this.releaseTap();
            this.leaveZoom();
            this.setPhase('pending');
        }
        this.rebase();
    }

    move(id: number, x: number, y: number, t: number): void {
        const contact = this.contacts.get(id);
        if (!contact) return;
        const dx = x - contact.x;
        const dy = y - contact.y;
        contact.x = x;
        contact.y = y;
        contact.fresh++;

        const count = this.contacts.size;
        switch (this.current) {
            case 'pending':
                if (count === 1) this.resolveOne(t);
                else if (count === 2) this.resolveTwo();
                else this.resolveMany();
                break;
            case 'move':
                if (!this.aiming) this.out.move(dx, dy);
                break;
            case 'drag':
                // Only the finger that started it, which stays first in the map.
                if (!this.aiming && this.contacts.keys().next().value === id) this.out.move(dx, dy);
                break;
            case 'scroll':
                this.scrollBy(dx / count, dy / count, t);
                break;
            case 'zoom': {
                const spread = this.measure().spread;
                this.out.zoom(spread - this.lastSpread);
                this.lastSpread = spread;
                break;
            }
        }
    }

    up(id: number, t: number): void {
        if (!this.contacts.delete(id)) return;
        clearTimeout(this.holdTimer);

        if (this.contacts.size > 0) {
            if (this.current === 'drag') return;
            if (this.current === 'scroll') this.startFling(t);
            this.leaveZoom();
            // Wait for the rest: only a clean tap may still become something.
            if (this.current !== 'pending') this.setPhase('spent');
            return;
        }

        const limit = this.mostFingers > 1 ? MULTI_TAP_MS : TAP_MS;
        const phase = this.current;
        const nudge = Math.hypot(this.aimed.x, this.aimed.y);
        this.setPhase('idle');
        if (phase === 'drag') {
            this.tapHeld = false;
            this.out.button('left', false);
        } else if (
            (phase === 'pending' || (this.aiming && phase === 'move' && nudge < AIM_SLOP)) &&
            t - this.startedAt <= limit
        ) {
            this.tap(this.mostFingers);
        } else if (this.continuesTap) {
            this.releaseTap();
        }
        this.continuesTap = false;
    }

    /** Stop waiting to see if this is a tap: the phone is moving. */
    aim(): void {
        if (!this.aiming || this.current !== 'pending' || this.mostFingers !== 1) return;
        clearTimeout(this.holdTimer);
        if (this.continuesTap) this.beginDrag();
        else this.setPhase('move');
    }

    /** The phone moved the pointer. */
    aimedBy(dx: number, dy: number): void {
        this.aimed.x += dx;
        this.aimed.y += dy;
    }

    /** Abandon everything: the system took the touch, or the connection dropped. */
    cancel(): void {
        clearTimeout(this.holdTimer);
        this.stopFling();
        this.leaveZoom();
        if (this.current === 'drag') {
            this.tapHeld = false;
            this.out.button('left', false);
        }
        this.releaseTap();
        this.continuesTap = false;
        this.contacts.clear();
        this.setPhase('idle');
    }

    // --- Deciding what a gesture is ---------------------------------------

    private resolveOne(t: number): void {
        if (this.aiming) return; // `aim` decides, not the thumb.
        if (this.mostFingers > 1) return; // What is left of a multi-finger tap.
        const { x, y } = this.measure();
        const travel = Math.hypot(x - this.origin.x, y - this.origin.y);
        const slow = t - this.startedAt > TAP_MS;
        if (travel < (slow ? SLOW_SLOP : SLOP)) return;
        if (this.continuesTap) {
            this.beginDrag();
        } else {
            // Do not let a slow press-and-hold wobble cancel the drag.
            if (this.options.holdToDrag && slow && travel < SLOP) return;
            clearTimeout(this.holdTimer);
            this.setPhase('move');
        }
    }

    private resolveTwo(): void {
        // Fingers report one at a time. Judging after only one has moved would
        // see every scroll as the fingers changing distance.
        const contacts = [...this.contacts.values()];
        if (!contacts.every((c) => c.fresh > 0) && !contacts.some((c) => c.fresh > 3)) return;
        contacts.forEach((c) => (c.fresh = 0));

        const { x, y, spread } = this.measure();
        const dx = x - this.origin.x;
        const dy = y - this.origin.y;
        const travel = Math.hypot(dx, dy);
        const stretch = Math.abs(spread - this.origin.spread);

        if (stretch > ZOOM_START && stretch > travel * 1.5) {
            this.lastSpread = spread;
            this.setPhase('zoom');
        } else if (travel > SCROLL_START && travel > stretch * 0.75) {
            const [ax, ay] = [Math.abs(dx), Math.abs(dy)];
            this.axis = ay > ax * AXIS_LOCK ? 'y' : ax > ay * AXIS_LOCK ? 'x' : null;
            this.samples = [];
            this.setPhase('scroll');
        }
    }

    private resolveMany(): void {
        const { x, y } = this.measure();
        const dx = x - this.origin.x;
        const dy = y - this.origin.y;
        if (Math.hypot(dx, dy) < SWIPE_START) return;
        const horizontal = Math.abs(dx) > Math.abs(dy);
        this.out.swipe(horizontal ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up');
        this.setPhase('spent');
    }

    // --- Taps and drags ----------------------------------------------------

    private tap(fingers: number): void {
        if (!this.options.tapToClick) return this.releaseTap();
        this.out.tapped(fingers);

        if (fingers > 1) {
            this.releaseTap();
            const button = fingers === 2 ? 'right' : 'middle';
            this.out.button(button, true);
            this.out.button(button, false);
            return;
        }
        // Finish the previous click first, so two taps are a double click.
        this.releaseTap();
        this.out.button('left', true);
        this.tapHeld = true;
        // Holding the press briefly lets a following touch turn it into a drag
        // of what was tapped, rather than a double click plus a drag.
        if (this.options.tapToDrag) {
            this.tapTimer = setTimeout(() => this.releaseTap(), TAP_DRAG_MS);
        } else {
            this.releaseTap();
        }
    }

    private releaseTap(): void {
        clearTimeout(this.tapTimer);
        if (!this.tapHeld) return;
        this.tapHeld = false;
        this.out.button('left', false);
    }

    private beginDrag(): void {
        clearTimeout(this.holdTimer);
        if (!this.tapHeld) this.out.button('left', true);
        this.tapHeld = true;
        this.setPhase('drag');
    }

    // --- Scrolling ---------------------------------------------------------

    private scrollBy(dx: number, dy: number, t: number): void {
        if (this.axis === 'y') dx = 0;
        if (this.axis === 'x') dy = 0;
        this.samples.push({ t, dx, dy });
        while (this.samples[0].t < t - VELOCITY_WINDOW_MS) this.samples.shift();
        this.out.scroll(dx, dy);
    }

    private startFling(t: number): void {
        const recent = this.samples.filter((s) => s.t >= t - VELOCITY_WINDOW_MS);
        this.samples = [];
        if (recent.length < 3) return;
        const span = Math.max(t - recent[0].t, FRAME_MS);
        let vx = recent.reduce((sum, s) => sum + s.dx, 0) / span;
        let vy = recent.reduce((sum, s) => sum + s.dy, 0) / span;
        if (Math.hypot(vx, vy) < FLING_MIN) return;

        const decay = Math.exp(-FRAME_MS / FLING_DECAY_MS);
        this.flingTimer = setInterval(() => {
            vx *= decay;
            vy *= decay;
            if (Math.hypot(vx, vy) < FLING_STOP) return this.stopFling();
            this.out.scroll(vx * FRAME_MS, vy * FRAME_MS);
        }, FRAME_MS);
    }

    /** Stop coasting. Touching the pad does this, as does clicking a button. */
    stopFling(): void {
        clearInterval(this.flingTimer);
        this.flingTimer = undefined;
    }

    // --- Bookkeeping -------------------------------------------------------

    private leaveZoom(): void {
        if (this.current === 'zoom') this.out.zoomEnd();
    }

    private setPhase(phase: Phase): void {
        if (this.current === phase) return;
        this.current = phase;
        this.out.phase(phase);
    }

    /** Measure movement from here on. */
    private rebase(): void {
        this.origin = this.measure();
        for (const contact of this.contacts.values()) contact.fresh = 0;
    }

    /** Centre of the fingers, and the distance between the first two. */
    private measure(): { x: number; y: number; spread: number } {
        const points = [...this.contacts.values()];
        const [a, b] = points;
        return {
            x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
            y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
            spread: a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
        };
    }
}

/**
 * Pointer gain for a finger speed in CSS pixels per millisecond.
 *
 * Slow movement is close to one-to-one so small targets are easy to hit; a
 * flick covers a large screen in one stroke.
 */
export function pointerGain(speed: number): number {
    const t = Math.min(1, Math.max(0, (speed - 0.08) / 1.4));
    return 0.9 + 2.6 * t * t * (3 - 2 * t);
}
