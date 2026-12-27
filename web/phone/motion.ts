/** Access to the phone's motion sensors. */

interface Listener {
    tilt(beta: number, gamma: number): void;
    turn(rate: [number, number, number], seconds: number): void;
}

export type MotionResult = 'on' | 'needsTap' | 'denied' | 'missing';

type Asks = { requestPermission?: () => Promise<PermissionState> };

/** How long to wait for a first reading before deciding there is no sensor. */
const FIRST_READING_MS = 1500;

export class Motion {
    private last: number | null = null;
    private listening = false;
    private seen: (() => void) | null = null;

    constructor(private readonly listener: Listener) {}

    /**
     * Start reading. Browsers may ask the user first, and only in response to a
     * tap, so call it once hopefully and again from one.
     */
    async start(tapped: boolean): Promise<MotionResult> {
        if (typeof DeviceMotionEvent === 'undefined') return 'missing';
        const asks = DeviceMotionEvent as unknown as Asks;
        if (asks.requestPermission) {
            try {
                // One question covers both sensors.
                const answer = await asks.requestPermission();
                // Without a tap, Chrome says it would have to ask; Safari throws.
                if (answer === 'prompt') return 'needsTap';
                if (answer !== 'granted') return 'denied';
            } catch {
                return tapped ? 'denied' : 'needsTap';
            }
        }
        if (!this.listening) {
            this.listening = true;
            window.addEventListener('deviceorientation', this.onOrientation);
            window.addEventListener('devicemotion', this.onMotion);
        }
        this.last = null;
        const found = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), FIRST_READING_MS);
            this.seen = () => {
                clearTimeout(timer);
                resolve(true);
            };
        });
        this.seen = null;
        if (!found) this.stop();
        return found ? 'on' : 'missing';
    }

    stop(): void {
        this.listening = false;
        window.removeEventListener('deviceorientation', this.onOrientation);
        window.removeEventListener('devicemotion', this.onMotion);
    }

    private readonly onOrientation = (event: DeviceOrientationEvent) => {
        if (event.beta !== null && event.gamma !== null) this.listener.tilt(event.beta, event.gamma);
    };

    private readonly onMotion = (event: DeviceMotionEvent) => {
        const rate = event.rotationRate;
        // Phones without a gyroscope still send events, with nothing in them.
        if (!rate || rate.alpha === null || rate.beta === null || rate.gamma === null) return;
        this.seen?.();
        const t = event.timeStamp;
        const seconds = this.last === null ? 0 : (t - this.last) / 1000;
        this.last = t;
        // Browsers stutter, but after a longer gap the page was asleep. Do not
        // guess what happened.
        if (seconds <= 0 || seconds > 0.25) return;
        // Despite the names shared with `deviceorientation`, these are the
        // turning rates about the phone's x, y and z axes, in that order.
        this.listener.turn([rate.alpha, rate.beta, rate.gamma], seconds);
    };
}
