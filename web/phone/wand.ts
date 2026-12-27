/**
 * Turns the phone's own movement into pointer movement.
 *
 * Uses the gyroscope, which measures turning directly, and not the compass
 * heading that `deviceorientation` also offers: indoors that wanders and jumps.
 * A gyroscope's flaw is slow drift, which does not matter here, because the
 * pointer only moves while a thumb is held down.
 *
 * Knows nothing about the DOM, so tests can drive it.
 */

type Vector = [number, number, number];

/** Pointer pixels per degree when aiming slowly, and when sweeping across. */
const FINE_GAIN = 17;
const FAST_GAIN = 46;
/** Degrees per second at which each applies. */
const FINE_SPEED = 6;
const FAST_SPEED = 100;
/** Below this many degrees per second, hands tremble and sensors drift. */
const STILL_SPEED = 1.6;

/**
 * Smoothing that lets go as the phone speeds up ("one euro filter"): steady
 * while aiming, immediate while sweeping. In Hz, and Hz per degree per second.
 */
const MIN_CUTOFF = 3;
const CUTOFF_SLOPE = 0.3;

/** Pressing the screen nudges the phone. Ease in over this long. */
const EASE_IN_S = 0.07;
/** So does letting go. Undo this much of the end, if it was a small movement. */
const LET_GO_MS = 80;
const LET_GO_PX = 24;

const RADIANS = Math.PI / 180;
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const smoothstep = (from: number, to: number, value: number) => {
    const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
    return t * t * (3 - 2 * t);
};

export class Wand {
    /** Which way is up, seen from the phone: x right, y to its top edge, z out. */
    private up: Vector = [0, 0, 1];
    private yaw = 0;
    private pitch = 0;
    private held = 0;
    private recent: { t: number; dx: number; dy: number }[] = [];
    private active = false;
    /** Degrees turned since the last press. */
    turned = 0;

    constructor(private readonly move: (dx: number, dy: number) => void) {}

    /** Tilt from `deviceorientation`, in degrees. The heading is not used. */
    tilt(beta: number, gamma: number): void {
        const [b, g] = [beta * RADIANS, gamma * RADIANS];
        this.up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    }

    /** A thumb went down, which may yet be a tap. */
    press(): void {
        this.turned = 0;
    }

    start(): void {
        this.active = true;
        this.yaw = this.pitch = this.held = 0;
        this.recent = [];
    }

    stop(): void {
        if (!this.active) return;
        this.active = false;
        const dx = this.recent.reduce((sum, r) => sum + r.dx, 0);
        const dy = this.recent.reduce((sum, r) => sum + r.dy, 0);
        if ((dx || dy) && Math.hypot(dx, dy) < LET_GO_PX) this.move(-dx, -dy);
    }

    /** Turning, in degrees per second about each axis, over `seconds`. */
    turn(rate: Vector, seconds: number, t: number): void {
        this.turned += Math.hypot(...rate) * seconds;
        if (!this.active) return;

        // Left and right are about the vertical, however the phone is rolled.
        // Up and down are about a level line across the way it points.
        const [ux, , uz] = this.up;
        const level = Math.hypot(ux, uz);
        // Pointing straight up or down there is no such line: use its width.
        const trust = smoothstep(0.2, 0.5, level);
        const across: Vector = [uz * trust + (1 - trust), 0, -ux * trust];
        const length = Math.hypot(...across) || 1;
        const yaw = dot(rate, this.up);
        const pitch = dot(rate, across) / length;

        const cutoff = MIN_CUTOFF + CUTOFF_SLOPE * Math.hypot(yaw, pitch);
        const follow = 1 - Math.exp(-2 * Math.PI * cutoff * seconds);
        this.yaw += (yaw - this.yaw) * follow;
        this.pitch += (pitch - this.pitch) * follow;

        this.held += seconds;
        const speed = Math.hypot(this.yaw, this.pitch);
        const pixels =
            gain(speed) * Math.min(1, speed / STILL_SPEED) * Math.min(1, this.held / EASE_IN_S) * seconds;
        const [dx, dy] = [-this.yaw * pixels, -this.pitch * pixels];
        this.move(dx, dy);

        this.recent.push({ t, dx, dy });
        while (this.recent[0].t < t - LET_GO_MS) this.recent.shift();
    }
}

/** Pixels per degree at a speed in degrees per second. */
export function gain(speed: number): number {
    return FINE_GAIN + (FAST_GAIN - FINE_GAIN) * smoothstep(FINE_SPEED, FAST_SPEED, speed);
}
