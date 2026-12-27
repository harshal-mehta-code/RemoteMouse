/**
 * Batches movement into one message per frame.
 *
 * Phones report touches at up to 240 Hz, far more often than the computer's
 * screen changes. Anything that is not movement goes out immediately, after the
 * movement that came before it, so a click always lands where the pointer is.
 */
import type { InputMessage } from '../shared/protocol';

export class Outbox {
    private moveX = 0;
    private moveY = 0;
    private scrollX = 0;
    private scrollY = 0;
    private zoomBy = 0;
    private scheduled = false;

    constructor(
        private readonly send: (message: InputMessage) => void,
        /** False while earlier data is still queued, to avoid piling up lag. */
        private readonly clear: () => boolean = () => true,
        private readonly nextFrame: (run: () => void) => void = (run) =>
            requestAnimationFrame(run),
    ) {}

    move(dx: number, dy: number): void {
        this.moveX += dx;
        this.moveY += dy;
        this.schedule();
    }

    scroll(dx: number, dy: number): void {
        this.scrollX += dx;
        this.scrollY += dy;
        this.schedule();
    }

    zoom(delta: number): void {
        this.zoomBy += delta;
        this.schedule();
    }

    post(message: InputMessage): void {
        this.flush();
        this.send(message);
    }

    /** Drop pending movement, e.g. after reconnecting. */
    reset(): void {
        this.moveX = this.moveY = this.scrollX = this.scrollY = this.zoomBy = 0;
    }

    flush(): void {
        // The pointer moves in whole pixels. Keep the remainder, or slow
        // movement would vanish.
        const dx = Math.trunc(this.moveX);
        const dy = Math.trunc(this.moveY);
        if (dx || dy) {
            this.moveX -= dx;
            this.moveY -= dy;
            this.send({ t: 'move', dx, dy });
        }
        if (this.scrollX || this.scrollY) {
            this.send({ t: 'scroll', dx: tenths(this.scrollX), dy: tenths(this.scrollY) });
            this.scrollX = this.scrollY = 0;
        }
        if (this.zoomBy) {
            this.send({ t: 'zoom', delta: tenths(this.zoomBy) });
            this.zoomBy = 0;
        }
    }

    /** Send now, unless earlier data is still queued. */
    flushIfClear(): void {
        if (this.clear()) this.flush();
    }

    private schedule(): void {
        if (this.scheduled) return;
        this.scheduled = true;
        this.nextFrame(() => {
            this.scheduled = false;
            if (this.clear()) this.flush();
            else this.schedule();
        });
    }
}

const tenths = (n: number) => Math.round(n * 10) / 10;
