/** The Point button, and everything that can stand between it and pointing. */
import type { Connection } from '../connection';
import { Motion } from '../motion';
import { reachable, secureAddress } from '../secure-page';
import { load, save } from '../settings';
import { $, buzz } from './dom';
import type { Pad } from './pad';

export interface Obstacle {
    title: string;
    text: string;
    action?: [label: string, run: () => void];
}

const BACK = 'Use the trackpad';

export class Pointing {
    private readonly button = $('#point');
    private readonly motion: Motion;
    private on = false;
    private busy = false;
    /** Shown over the trackpad until dealt with. */
    obstacle: Obstacle | null = null;

    constructor(
        private readonly pad: Pad,
        private readonly connection: Connection,
        /** Whether this page may use the motion sensors. */
        private readonly secure: boolean,
        private readonly changed: () => void,
    ) {
        this.motion = new Motion({
            tilt: (beta, gamma) => pad.wand.tilt(beta, gamma),
            turn: (rate, seconds, t) => pad.turn(rate, seconds, t),
        });
        this.button.addEventListener('click', () => {
            buzz(8);
            if (this.on || this.obstacle) this.turnOff();
            else if (secure) void this.turnOn(true);
            else void this.leave();
        });
        if (secure && load('pointing') !== false) void this.turnOn(false);
    }

    /** The computer can be reached from a secure page, or not. */
    refresh(): void {
        const ready = this.connection.status === 'ready';
        this.button.hidden = !this.secure && !(ready && this.connection.point);
    }

    private async turnOn(tapped: boolean): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const result = await this.motion.start(tapped);
        this.busy = false;
        this.on = result === 'on';
        this.obstacle = null;
        if (this.on) {
            save('pointing', true);
        } else if (result === 'needsTap') {
            this.obstacle = {
                title: 'Point at your screen',
                text: 'Your phone will ask to share its motion. That is how it knows where you point.',
                action: ['Start pointing', () => void this.turnOn(true)],
            };
        } else if (result === 'denied') {
            this.obstacle = {
                title: 'Motion access is off',
                text: 'Close this tab, open it again from the trackpad page, and choose Allow when asked.',
                action: [BACK, () => this.turnOff()],
            };
        } else {
            this.obstacle = {
                title: 'No motion sensor',
                text: 'This device or browser doesn’t share the sensor that pointing needs.',
                action: [BACK, () => this.turnOff()],
            };
        }
        this.show();
    }

    private turnOff(): void {
        this.on = false;
        this.obstacle = null;
        this.motion.stop();
        save('pointing', false);
        this.show();
    }

    private show(): void {
        this.button.setAttribute('aria-pressed', String(this.on));
        this.pad.setAiming(this.on);
        this.changed();
    }

    /** Off to the secure page, once sure that it will load. */
    private async leave(): Promise<void> {
        const point = this.connection.point;
        const address = point && secureAddress(point);
        if (!address || this.busy) return;
        this.busy = true;
        this.button.classList.add('held');
        const ok = await reachable(address);
        this.button.classList.remove('held');
        this.busy = false;
        if (ok) {
            location.assign(address);
            return;
        }
        this.obstacle = {
            title: 'Pointing needs the internet to start',
            text: 'Browsers only share a phone’s motion with secure pages, so it opens one from the web. After that, everything goes straight to your computer.',
            action: [BACK, () => this.turnOff()],
        };
        this.changed();
    }
}
