/**
 * Turns the phone's own movement into pointer movement, like a laser pointer:
 * the same angle always covers the same distance, however fast it was turned.
 *
 * Uses the gyroscope, which measures turning directly, and not the compass
 * heading that `deviceorientation` also offers: indoors that wanders and jumps.
 *
 * Where the phone points is followed all the time. Whenever the pointer should
 * stay put, only the pointer waits, and it catches up afterwards. So clicking,
 * scrolling or putting the phone down never costs any alignment.
 *
 * Knows nothing about the DOM, so tests can drive it.
 */

type Vector = [number, number, number];
/** Degrees to the right, and down. */
export interface Angle {
    x: number;
    y: number;
}

/**
 * Smoothing that lets go as the phone speeds up ("one euro filter"): steady
 * while aiming, immediate while sweeping. In Hz, and Hz per degree per second.
 */
const MIN_CUTOFF = 2.2;
const CUTOFF_SLOPE = 0.6;
/** For the speed itself, so that a trembling hand does not count as moving. */
const SPEED_CUTOFF = 5;

/** While pressed, turning this far is a drag. Less is the press itself. */
const BREAK_DEGREES = 1.5;
/** Stay put this long after a press, so that a second lands on the same spot. */
const LINGER_S = 0.25;
/** A thumb nudges the phone just before it lands. Undo that, if it was small. */
const REWIND_S = 0.06;
const REWIND_DEGREES = 0.6;

/** Steadier than any hand for this long means that it is lying somewhere. */
const REST_S = 1.5;
const REST_SPEED = 0.15;
/** More than this is turning steadily, not a sensor's error. */
const MAX_BIAS = 2;
/** Being picked up, rather than bumped. */
const WAKE_DEGREES = 2;

/** How far the tip points down when an arm is lowered, and raised again. */
const LOWERED = -0.75;
const RAISED = -0.6;

const RADIANS = Math.PI / 180;
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const apart = (a: Angle, b: Angle) => Math.hypot(a.x - b.x, a.y - b.y);
const share = (cutoff: number, seconds: number) => 1 - Math.exp(-2 * Math.PI * cutoff * seconds);
const smoothstep = (from: number, to: number, value: number) => {
    const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
    return t * t * (3 - 2 * t);
};

export class Wand {
    /** Which way is up, seen from the phone: x right, y to its top edge, z out. */
    private up: Vector = [0, 0, 1];
    /** Where the phone points, and how much of that the pointer has followed. */
    private aim: Angle = { x: 0, y: 0 };
    private shown: Angle = { x: 0, y: 0 };
    private speed: Angle = { x: 0, y: 0 };
    /** Seconds of readings so far. */
    private clock = 0;
    private trail: { at: number; aim: Angle; shown: Angle }[] = [];

    private lock: { firm: boolean; from: Angle; until: number } | null = null;
    private bias: Vector = [0, 0, 0];
    private calm: { since: number; sum: Vector; count: number } | null = null;
    private restedAt: Angle | null = null;
    private lowered = false;
    /** Something else needs the phone, such as typing. */
    suspended = false;

    constructor(
        private readonly move: (dx: number, dy: number) => void,
        /** Turned too far for a press. The pointer is about to follow. */
        private readonly broke: () => void = () => {},
    ) {}

    /** Tilt from `deviceorientation`, in degrees. The heading is not used. */
    tilt(beta: number, gamma: number): void {
        const [b, g] = [beta * RADIANS, gamma * RADIANS];
        this.up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    }

    /** Keep the pointer where it is. Unless `firm`, a clear movement ends that. */
    hold(firm = false): void {
        if (!this.lock && !this.frozen) {
            const { shown } = this.before();
            if (apart(shown, this.shown) < REWIND_DEGREES) this.show(shown);
        }
        this.lock = { firm, from: { ...this.aim }, until: Infinity };
    }

    release(): void {
        if (this.lock) Object.assign(this.lock, { firm: false, until: this.clock + LINGER_S });
    }

    /** Carry on from wherever the phone points now, instead of catching up. */
    realign(): void {
        this.lock = null;
        this.shown = { ...this.aim };
        this.trail = [];
    }

    /** Where the phone pointed just before a thumb disturbed it. */
    get aimed(): Angle {
        return this.before().aim;
    }

    /** Turning, in degrees per second about each axis, over `seconds`. */
    turn(measured: Vector, seconds: number): void {
        this.clock += seconds;
        this.rest(measured);
        const rate = measured.map((r, i) => r - this.bias[i]) as Vector;

        // Left and right are about the vertical, however the phone is rolled.
        // Up and down are about a level line across the way it points.
        const [ux, uy, uz] = this.up;
        // Pointing straight up or down there is no such line: use its width.
        const trust = smoothstep(0.2, 0.5, Math.hypot(ux, uz));
        const across: Vector = [uz * trust + (1 - trust), 0, -ux * trust];
        const x = -dot(rate, this.up);
        const y = -dot(rate, across) / (Math.hypot(...across) || 1);
        this.aim.x += x * seconds;
        this.aim.y += y * seconds;
        const settle = share(SPEED_CUTOFF, seconds);
        this.speed.x += (x - this.speed.x) * settle;
        this.speed.y += (y - this.speed.y) * settle;
        this.lowered = uy < (this.lowered ? RAISED : LOWERED);

        const { lock } = this;
        if (lock && !lock.firm) {
            if (apart(this.aim, lock.from) > BREAK_DEGREES) {
                this.lock = null;
                this.broke();
            } else if (this.clock > lock.until) {
                this.lock = null;
            }
        }
        if (!this.lock && !this.frozen) {
            const cutoff = MIN_CUTOFF + CUTOFF_SLOPE * Math.hypot(this.speed.x, this.speed.y);
            const follow = share(cutoff, seconds);
            this.show({
                x: this.shown.x + (this.aim.x - this.shown.x) * follow,
                y: this.shown.y + (this.aim.y - this.shown.y) * follow,
            });
        }
        this.trail.push({ at: this.clock, aim: { ...this.aim }, shown: this.shown });
        while (this.trail[0].at < this.clock - REWIND_S) this.trail.shift();
    }

    private get frozen(): boolean {
        return this.suspended || this.lowered || this.restedAt !== null;
    }

    private before(): { aim: Angle; shown: Angle } {
        return this.trail[0] ?? { aim: { ...this.aim }, shown: this.shown };
    }

    private show(to: Angle): void {
        const [dx, dy] = [to.x - this.shown.x, to.y - this.shown.y];
        this.shown = to;
        if (dx || dy) this.move(dx, dy);
    }

    /** Notice lying still, which also reveals what the sensor adds by itself. */
    private rest(rate: Vector): void {
        if (this.restedAt && apart(this.aim, this.restedAt) > WAKE_DEGREES) this.restedAt = null;
        const calm = (this.calm ??= { since: this.clock, sum: [0, 0, 0], count: 0 });
        calm.sum = calm.sum.map((s, i) => s + rate[i]) as Vector;
        calm.count++;
        const mean = calm.sum.map((s) => s / calm.count) as Vector;
        if (Math.hypot(...rate.map((r, i) => r - mean[i])) > REST_SPEED || Math.hypot(...mean) > MAX_BIAS) {
            this.calm = null;
        } else if (this.clock - calm.since > REST_S) {
            this.bias = mean;
            this.restedAt ??= { ...this.aim };
            this.calm = null;
        }
    }
}
