/**
 * Turns the phone's own movement into pointer movement.
 *
 * This gets the pointer near something, and a thumb on the pad does the rest,
 * because no hand in mid-air can hold a phone still enough to hit a small
 * button. So the pointer follows turns directly, but parks as soon as the phone
 * stops, and then ignores it until it is clearly turned again.
 *
 * Uses the gyroscope, which measures turning directly, and not the compass
 * heading that `deviceorientation` also offers: indoors that wanders and jumps.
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
 * Smoothing that lets go as the phone speeds up ("one euro filter"). Light,
 * because it adds lag. In Hz, and Hz per degree per second.
 */
const MIN_CUTOFF = 5;
const CUTOFF_SLOPE = 1;
/** For the speed itself, so that a trembling hand does not count as moving. */
const SPEED_CUTOFF = 5;

/** Slower than this for a moment is stopping, in degrees per second. */
const PARK_SPEED = 3;
const PARK_S = 0.12;
/** A turn this far, in degrees, moves a parked pointer again... */
const LEAVE_DEGREES = 1.2;
/** ...unless it took much longer than this, as a swaying hand does. */
const SWAY_S = 0.6;
/** Time over which the pointer makes up for the start of that turn. */
const CATCH_UP_S = 0.1;

/** A thumb nudges the phone just before it lands. Undo that, if it was small. */
const REWIND_S = 0.06;
const REWIND_DEGREES = 0.6;

/** Steadier than any hand for this long means that it is lying somewhere. */
const REST_S = 1.5;
const REST_SPEED = 0.15;
/** More than this is turning steadily, not a sensor's error. */
const MAX_BIAS = 2;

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
    /** Seconds of readings so far, and since when the phone has been slow. */
    private clock = 0;
    private slowSince: number | null = null;
    private trail: { at: number; aim: Angle; shown: Angle }[] = [];

    /** Where the phone pointed when the pointer parked, if it is parked. */
    private parked: Angle | null = { x: 0, y: 0 };
    /** Distance still to be made up since it left. */
    private owed: Angle = { x: 0, y: 0 };
    private touched = false;
    private bias: Vector = [0, 0, 0];
    private calm: { since: number; sum: Vector; count: number } | null = null;
    private lowered = false;
    /** Something else needs the phone, such as typing. */
    suspended = false;

    constructor(private readonly move: (dx: number, dy: number) => void) {}

    /** Tilt from `deviceorientation`, in degrees. The heading is not used. */
    tilt(beta: number, gamma: number): void {
        const [b, g] = [beta * RADIANS, gamma * RADIANS];
        this.up = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    }

    /** A thumb is on the pad, and moves the pointer instead until `lift`. */
    touch(): void {
        this.steady();
        this.touched = true;
    }

    lift(): void {
        this.touched = false;
        this.park();
    }

    /** A button is about to be pressed: park where the pointer was aimed. */
    steady(): void {
        if (!this.parked && !this.touched) {
            const { shown } = this.before();
            if (apart(shown, this.shown) < REWIND_DEGREES) this.show(shown);
        }
        this.park();
    }

    /** Stay here. Turning the phone moves the pointer on from this spot. */
    park(): void {
        this.parked = { ...this.aim };
        this.shown = { ...this.aim };
        this.owed = { x: 0, y: 0 };
        this.slowSince = null;
    }

    /** Where the phone pointed just before a thumb disturbed it. */
    get aimed(): Angle {
        return this.before().aim;
    }

    /** Turning, in degrees per second about each axis, over `seconds`. */
    turn(measured: Vector, seconds: number): void {
        this.clock += seconds;
        this.learnBias(measured);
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

        if (this.touched || this.suspended) this.park();
        else if (!this.lowered) this.follow(seconds);
        this.trail.push({ at: this.clock, aim: { ...this.aim }, shown: this.shown });
        while (this.trail[0].at < this.clock - REWIND_S) this.trail.shift();
    }

    private follow(seconds: number): void {
        const { aim, parked, owed } = this;
        const speed = Math.hypot(this.speed.x, this.speed.y);
        if (parked) {
            const sway = 1 - Math.exp(-seconds / SWAY_S);
            parked.x += (aim.x - parked.x) * sway;
            parked.y += (aim.y - parked.y) * sway;
            this.shown = { ...parked };
            if (apart(aim, parked) < LEAVE_DEGREES) return;
            this.parked = null;
            this.owed = { x: aim.x - parked.x, y: aim.y - parked.y };
            return;
        }

        const left = Math.exp(-seconds / CATCH_UP_S);
        owed.x *= left;
        owed.y *= left;
        const part = share(MIN_CUTOFF + CUTOFF_SLOPE * speed, seconds);
        this.show({
            x: this.shown.x + (aim.x - owed.x - this.shown.x) * part,
            y: this.shown.y + (aim.y - owed.y - this.shown.y) * part,
        });

        if (speed > PARK_SPEED) {
            this.slowSince = null;
        } else if (this.clock - (this.slowSince ??= this.clock) >= PARK_S) {
            this.show({ ...aim });
            this.park();
        }
    }

    private before(): { aim: Angle; shown: Angle } {
        return this.trail[0] ?? { aim: { ...this.aim }, shown: this.shown };
    }

    private show(to: Angle): void {
        const [dx, dy] = [to.x - this.shown.x, to.y - this.shown.y];
        this.shown = to;
        if (dx || dy) this.move(dx, dy);
    }

    /** Lying still reveals what the sensor adds by itself. */
    private learnBias(rate: Vector): void {
        const calm = (this.calm ??= { since: this.clock, sum: [0, 0, 0], count: 0 });
        calm.sum = calm.sum.map((s, i) => s + rate[i]) as Vector;
        calm.count++;
        const mean = calm.sum.map((s) => s / calm.count) as Vector;
        if (Math.hypot(...rate.map((r, i) => r - mean[i])) > REST_SPEED || Math.hypot(...mean) > MAX_BIAS) {
            this.calm = null;
        } else if (this.clock - calm.since > REST_S) {
            this.bias = mean;
            this.calm = null;
        }
    }
}
